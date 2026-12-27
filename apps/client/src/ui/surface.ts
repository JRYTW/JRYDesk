import { t } from '@jrydesk/i18n';
import type { MouseButton } from '@jrydesk/protocol';
import { DeskKeyboard, type KeyStep } from '../desktop/keys.ts';
import type { PasteKeys } from '../desktop/paste.ts';
import type { Pen } from '../input/pen.ts';
import { GestureRecognizer, type GestureAction } from '../input/gestures.ts';
import { KeyboardBuffer, SENTINEL, StickyModifiers, comboForChar, isPhysicalKey, mapHardwareCode, type KeyOp } from '../input/keyboard.ts';
import { buttonSteps, wheelSteps } from '../input/mouse.ts';
import { PointerController, type PointerMode } from '../input/pointer.ts';
import { ViewTransform } from '../input/view.ts';
import { keyboardInset, onViewportChange, safeInsets } from '../lib/viewport.ts';
import type { SessionController } from '../session/controller.ts';

export interface SurfaceElements {
  stage: HTMLElement;
  video: HTMLVideoElement;
  /** Takes text from the on-screen keyboard. Without it this is a Windows window: every key is a real key. */
  field: HTMLTextAreaElement | null;
}

export interface SurfaceEvents {
  keyboard?(open: boolean): void;
  tapped?(x: number, y: number, button: MouseButton): void;
  /** Extra height covered above the on-screen keyboard. */
  keyRowHeight?(): number;
  /** A panel is open: the hardware keyboard belongs to it. */
  blocked(): boolean;
  /** A key combination that stays on this side. True when it was one. */
  shortcut?(e: KeyboardEvent): boolean;
  /** Windows: a key or button that is on its way to the other PC. True when it was taken and must not be sent. */
  before?(e: KeyboardEvent | PointerEvent): boolean;
}

/** A second finger this soon means that the first one was not going to draw. */
const JOIN_MS = 150;

/** Real pixels larger than the window move along when the pointer is this close to its edge. */
const EDGE_PX = 28;
const EDGE_SPEED = 14;

/** Connects the DOM of the remote screen to the pure input modules. Lives outside React for latency. */
export class RemoteSurface {
  readonly view = new ViewTransform();
  readonly pointer: PointerController;
  readonly sticky: StickyModifiers;
  private readonly gestures = new GestureRecognizer();
  private readonly buffer = new KeyboardBuffer();
  private readonly keys = new DeskKeyboard();
  private readonly abort = new AbortController();
  private readonly el: SurfaceElements;
  private readonly session: SessionController;
  private readonly ev: SurfaceEvents;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private swallowTap = false;
  private keyboardWanted = false;
  private buttons = 0;
  private edge = 0;
  private mouse = { x: 0, y: 0 };
  private actualSize = false;
  private cleanup: (() => void)[] = [];
  private pen: Pen | null = null;
  /** The finger that draws. */
  private drawing: { id: number; at: number } | null = null;

  constructor(el: SurfaceElements, session: SessionController, sticky: StickyModifiers, ev: SurfaceEvents) {
    this.el = el;
    this.session = session;
    this.sticky = sticky;
    this.ev = ev;
    this.pointer = new PointerController({
      sender: session.input,
      view: this.view,
      displaySize: () => this.displaySize(),
      takeModifiers: () => sticky.take(),
      ...(ev.tapped ? { onTap: ev.tapped } : {}),
    });
    this.view.onChange = () => this.paint();
    session.onCursor = (x, y, inside) => this.pointer.onHostCursor(x, y, inside);
    this.listenTouch();
    this.listenMouse();
    if (el.field) this.listenKeyboard(el.field);
    else this.listenDeskKeyboard();
    this.listenLayout();
  }

  setMode(mode: PointerMode, speed: number): void {
    this.pointer.mode = mode;
    this.pointer.speed = speed;
  }

  /** One pixel of the PC on one pixel of this screen, instead of fitting the picture to the window. */
  setActualSize(on: boolean): void {
    this.actualSize = on;
    this.layout();
  }

  /** Fingers and the mouse draw instead of pointing. Two fingers still zoom. */
  setPen(pen: Pen | null): void {
    this.releaseAll();
    this.pen = pen;
    this.el.stage.classList.toggle('drawing', pen !== null);
  }

  dispose(): void {
    this.releaseAll();
    cancelAnimationFrame(this.edge);
    this.abort.abort();
    for (const fn of this.cleanup) fn();
    this.session.onCursor = null;
    this.view.onChange = null;
  }

  /** Ends every gesture and lets go of every key and button. */
  releaseAll(): void {
    clearTimeout(this.timer);
    this.gestures.cancel();
    this.pen?.up();
    this.drawing = null;
    this.keys.clear();
    this.buttons = 0;
    this.pointer.reset();
  }

  private displaySize(): { width: number; height: number } {
    const s = this.session.state();
    return s.displays.find((d) => d.id === s.activeDisplayId) ?? { width: this.view.videoWidth || 1920, height: this.view.videoHeight || 1080 };
  }

  // --------------------------------------------------------------- keyboard

  /** Must run inside a user gesture, or iOS will not show its keyboard. */
  openKeyboard(): void {
    if (!this.el.field) return;
    if (!this.session.state().permissions.input) {
      this.session.toast(t('電腦沒有開放鍵盤與滑鼠'));
      return;
    }
    this.writeField(this.buffer.clear());
    this.el.field.focus({ preventScroll: true });
  }
  closeKeyboard(): void {
    this.el.field?.blur();
  }

  /** The paste that before() held back. The user may have let go of the first key meanwhile. */
  paste([held, code]: PasteKeys): void {
    const { input } = this.session;
    if (!this.keys.holds(held)) return input.combo([`${held}Left`, code]);
    input.key(code, true);
    input.key(code, false);
  }

  // ---------------------------------------------- buttons in place of gestures

  click(b: MouseButton, times = 1): void {
    for (let i = 0; i < times; i++) this.session.input.click(b);
  }
  /** Keeps the left button down while the cursor is moved. */
  hold(on: boolean): void {
    this.session.input.button('left', on);
  }
  scrollBy(dy: number): void {
    this.session.input.wheel(0, dy);
  }
  zoomBy(factor: number): void {
    this.view.zoomAt(this.view.width / 2, this.view.height / 2, factor);
  }

  /** One key from the key row or the shortcut menu, together with the sticky modifiers. */
  press(code: string): void {
    this.session.input.combo([...this.sticky.take(), code]);
  }

  private apply(ops: KeyOp[]): void {
    const { input } = this.session;
    for (const op of ops) {
      if (op.t === 'press') this.press(op.code);
      else if ([...op.s].length > 1) input.text(op.s);
      else {
        const combo = comboForChar(this.sticky.take(), op.s);
        if (combo) input.combo(combo);
        else input.text(op.s);
      }
    }
  }

  private writeField(value: string): void {
    const { field } = this.el;
    if (!field) return;
    field.value = value;
    field.setSelectionRange(value.length, value.length);
  }

  private listenKeyboard(field: HTMLTextAreaElement): void {
    const { signal } = this.abort;
    const { input } = this.session;
    field.value = SENTINEL;

    field.addEventListener('compositionstart', () => this.buffer.compositionStart(), { signal });
    field.addEventListener('compositionend', () => {
      this.apply(this.buffer.compositionEnd(field.value));
      setTimeout(() => {
        const reset = this.buffer.trim();
        if (reset !== null) this.writeField(reset);
      });
    }, { signal });
    field.addEventListener('input', () => {
      const r = this.buffer.input(field.value);
      this.apply(r.ops);
      if (r.reset !== null) this.writeField(r.reset);
    }, { signal });
    field.addEventListener('focus', () => {
      this.keyboardWanted = true;
      this.ev.keyboard?.(true);
      this.layout();
    }, { signal });
    field.addEventListener('blur', () => {
      this.keyboardWanted = false;
      this.writeField(this.buffer.clear());
      this.sticky.clear();
      input.releaseAll();
      this.ev.keyboard?.(false);
      this.layout();
    }, { signal });

    window.addEventListener('keydown', (e) => {
      const active = document.activeElement;
      // Tab brings the focus from the picture to a button only after the shortcut has.
      if (this.ev.blocked() || (active !== field && active !== this.el.stage && active !== document.body)) return;
      if (this.ev.shortcut?.(e)) return e.preventDefault();
      if (!input.enabled || !isPhysicalKey(e, active === field)) return;
      e.preventDefault();
      const code = mapHardwareCode(e.code);
      input.key(code, true);
      // Apple devices send no keyup for other keys while Command is held.
      if (e.metaKey && !e.code.startsWith('Meta')) input.key(code, false);
    }, { signal });
    window.addEventListener('keyup', (e) => input.key(mapHardwareCode(e.code), false), { signal });
    window.addEventListener('blur', () => this.releaseAll(), { signal });
  }

  /** The stage is no text field, so the input method of this PC stays out of it and every key arrives as itself. */
  private listenDeskKeyboard(): void {
    const { stage } = this.el;
    const { signal } = this.abort;
    const { input } = this.session;
    const mine = () => !this.ev.blocked() && (document.activeElement === stage || document.activeElement === document.body);
    window.addEventListener('keydown', (e) => {
      if (!mine()) return;
      if (this.ev.shortcut?.(e)) {
        e.preventDefault();
        this.releaseAll();
        return;
      }
      if (this.pen && e.code === 'KeyZ' && e.ctrlKey) {
        e.preventDefault();
        if (!e.repeat) this.pen.undo();
        return;
      }
      if (!input.enabled) return;
      e.preventDefault();
      if (this.ev.before?.(e)) return;
      this.send(this.keys.down(e));
    }, { signal });
    window.addEventListener('keyup', (e) => {
      if (mine()) e.preventDefault(); // a lone Alt would open the window menu
      this.send(this.keys.up(e));
    }, { signal });
    window.addEventListener('blur', () => this.releaseAll(), { signal });
    stage.addEventListener('blur', () => this.releaseAll(), { signal });
  }

  private send(steps: KeyStep[]): void {
    const { input } = this.session;
    for (const s of steps) {
      if ('text' in s) input.text(s.text);
      else input.key(s.code, s.down);
    }
  }

  // ------------------------------------------------------------------ touch

  private listenTouch(): void {
    const { stage } = this.el;
    const opts = { passive: false, signal: this.abort.signal };
    const at = (t: Touch) => {
      const r = stage.getBoundingClientRect();
      return { id: t.identifier, x: t.clientX - r.left, y: t.clientY - r.top };
    };
    stage.addEventListener('touchstart', (e) => {
      e.preventDefault();
      // Every contact is new, yet one is still registered: its end was lost.
      if (this.gestures.active && e.touches.length === e.changedTouches.length) this.run(this.gestures.cancel(), e.timeStamp);
      if (!this.gestures.active) this.swallowTap = this.pointer.flinging;
      this.pointer.stopFling();
      if (this.pen) this.penDown(e, at);
      for (const t of e.changedTouches) {
        const p = at(t);
        this.run(this.gestures.down(p.id, p.x, p.y, e.timeStamp), e.timeStamp);
      }
    }, opts);
    stage.addEventListener('touchmove', (e) => {
      e.preventDefault();
      const points = [...e.changedTouches].map(at);
      const p = points.find((q) => q.id === this.drawing?.id);
      if (p) this.draw(p);
      this.run(this.gestures.move(points, e.timeStamp), e.timeStamp);
    }, opts);
    stage.addEventListener('touchend', (e) => {
      e.preventDefault();
      this.resumeVideo();
      if ([...e.changedTouches].some((t) => t.identifier === this.drawing?.id)) {
        this.pen?.up();
        this.drawing = null;
      }
      for (const t of e.changedTouches) this.run(this.gestures.up(t.identifier, e.timeStamp), e.timeStamp);
    }, opts);
    stage.addEventListener('touchcancel', (e) => {
      this.pen?.up();
      this.drawing = null;
      this.run(this.gestures.cancel(), e.timeStamp);
      this.session.input.releaseAll();
    }, opts);
  }

  private penDown(e: TouchEvent, at: (t: Touch) => { id: number; x: number; y: number }): void {
    if (e.touches.length === 1) {
      const p = at(e.changedTouches[0]!);
      this.drawing = { id: p.id, at: e.timeStamp };
      const n = this.view.toNorm(p.x, p.y);
      this.pen!.down(n.x, n.y);
    } else if (this.drawing) {
      // A line that has been going on for a while is meant; what a pinch began with is not.
      if (e.timeStamp - this.drawing.at < JOIN_MS) this.pen!.cancel();
      else this.pen!.up();
      this.drawing = null;
    }
  }
  private draw(p: { x: number; y: number }): void {
    const n = this.view.toNorm(p.x, p.y);
    this.pen?.move(n.x, n.y);
  }

  private run(actions: GestureAction[], now: number): void {
    for (const a of actions) {
      if (this.pen && !a.t.startsWith('pinch')) continue;
      if (a.t === 'tap' && this.swallowTap) continue; // that touch only stopped the gliding
      this.pointer.handle(a, now);
    }
    clearTimeout(this.timer);
    const deadline = this.gestures.nextDeadline();
    if (deadline === null) return;
    this.timer = setTimeout(() => {
      const t = Math.max(deadline, performance.now());
      this.run(this.gestures.tick(t), t);
    }, Math.max(0, deadline - performance.now()));
  }

  private resumeVideo(): void {
    const { video } = this.el;
    if (video.paused && video.srcObject) void video.play().catch(() => {});
  }

  // ------------------------------------------------------------------ mouse

  private listenMouse(): void {
    const { stage } = this.el;
    const { signal } = this.abort;
    const { input } = this.session;
    const desk = !this.el.field;
    const at = (e: MouseEvent) => {
      const r = stage.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    // A pen on an iPad also arrives as touches; on Windows it does not.
    const mine = (e: PointerEvent) => e.pointerType === 'mouse' || (desk && e.pointerType === 'pen');
    const press = (e: PointerEvent) => {
      const p = at(e);
      let buttons = e.buttons;
      // Pressing on the empty border would click the edge of the picture. Letting go counts anywhere.
      if (!this.view.contains(p.x, p.y, 4)) buttons &= this.buttons;
      const steps = buttonSteps(this.buttons, buttons);
      if (!steps.length) return;
      this.buttons = buttons;
      if (desk) this.send(this.keys.sync(e));
      const n = this.view.toNorm(p.x, p.y);
      for (const s of steps) {
        if ('b' in s) input.button(s.b, s.down, n);
        else input.key(s.code, s.down);
      }
    };
    stage.addEventListener('pointermove', (e) => {
      if (!mine(e)) return;
      const p = (this.mouse = at(e));
      if (this.pen) {
        if (this.pen.drawing) for (const c of e.getCoalescedEvents?.() ?? [e]) this.draw(at(c));
        return;
      }
      press(e);
      const n = this.view.toNorm(p.x, p.y);
      input.move(n.x, n.y);
      if (!desk) return;
      stage.classList.toggle('over', this.buttons !== 0 || this.view.contains(p.x, p.y));
      this.followEdge();
    }, { signal });
    stage.addEventListener('pointerdown', (e) => {
      if (!mine(e)) return;
      e.preventDefault();
      if (desk) stage.focus({ preventScroll: true });
      this.resumeVideo();
      stage.setPointerCapture(e.pointerId);
      if (this.pen) {
        const p = at(e);
        const n = this.view.toNorm(p.x, p.y);
        if (e.button === 0 && this.view.contains(p.x, p.y)) this.pen.down(n.x, n.y);
        return;
      }
      this.ev.before?.(e);
      press(e);
    }, { signal });
    stage.addEventListener('pointerup', (e) => mine(e) && !this.pen && press(e), { signal });
    stage.addEventListener('lostpointercapture', (e) => {
      if (!mine(e)) return;
      this.pen?.up();
      for (const s of buttonSteps(this.buttons, 0)) {
        if ('b' in s) input.button(s.b, false);
        else input.key(s.code, false);
      }
      this.buttons = 0;
    }, { signal });
    stage.addEventListener('pointerleave', () => {
      stage.classList.remove('over');
      this.mouse = { x: NaN, y: NaN };
    }, { signal });
    // Prevents the focus change, so that a click does not close the on-screen keyboard, and going back in history.
    for (const type of ['mousedown', 'mouseup', 'auxclick', 'contextmenu']) stage.addEventListener(type, (e) => e.preventDefault(), { signal });
    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      const p = at(e);
      if (e.ctrlKey && !desk) return this.view.zoomAt(p.x, p.y, Math.exp(-e.deltaY / 200));
      const { dx, dy } = wheelSteps(e, desk);
      // Pinching a touchpad arrives as a wheel with a Ctrl that nobody pressed.
      const pinch = desk && e.ctrlKey && !this.keys.holds('Control');
      if (pinch) input.key('ControlLeft', true);
      input.wheel(dx, dy);
      if (pinch) input.key('ControlLeft', false);
    }, { passive: false, signal });
  }

  private followEdge(): void {
    if (this.edge || !this.actualSize || !this.view.pannable) return;
    const step = () => {
      this.edge = 0;
      const { x, y } = this.mouse;
      const pull = (v: number, size: number) => (v < EDGE_PX ? 1 - v / EDGE_PX : v > size - EDGE_PX ? -(1 - (size - v) / EDGE_PX) : 0);
      const { left, top, width, height } = this.view;
      const [px, py] = [Math.max(-1, Math.min(1, pull(x, width))), Math.max(-1, Math.min(1, pull(y, height)))];
      if (!px && !py) return;
      this.view.panBy(px * EDGE_SPEED, py * EDGE_SPEED);
      if (this.view.left === left && this.view.top === top) return;
      const n = this.view.toNorm(x, y);
      this.session.input.move(n.x, n.y);
      this.edge = requestAnimationFrame(step);
    };
    this.edge = requestAnimationFrame(step);
  }

  // ----------------------------------------------------------------- layout

  private listenLayout(): void {
    const { stage, video } = this.el;
    const { signal } = this.abort;
    const size = () => {
      if (!video.videoWidth) return;
      this.view.setVideo(video.videoWidth, video.videoHeight);
      this.layout();
    };
    video.addEventListener('loadedmetadata', size, { signal });
    video.addEventListener('resize', size, { signal });
    const observer = new ResizeObserver(() => this.layout());
    observer.observe(stage);
    this.cleanup.push(() => observer.disconnect(), onViewportChange(() => this.layout()));
    this.layout();
    size();
  }

  layout(): void {
    const { stage } = this.el;
    const covered = this.keyboardWanted ? keyboardInset() + (this.ev.keyRowHeight?.() ?? 0) : 0;
    this.view.setActual(this.actualSize ? this.displaySize().width / devicePixelRatio : null);
    this.view.setStage(stage.clientWidth, stage.clientHeight, safeInsets(), covered);
  }

  private paint(): void {
    const { view } = this;
    const s = this.el.video.style;
    s.width = `${view.videoWidth * view.fit}px`;
    s.height = `${view.videoHeight * view.fit}px`;
    s.transform = `translate3d(${view.left}px, ${view.top}px, 0) scale(${view.zoom})`;
  }
}
