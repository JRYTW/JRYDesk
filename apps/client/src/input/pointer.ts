import type { MouseButton } from '@jrydesk/protocol';
import { DEFAULT_GESTURES, type GestureAction } from './gestures.ts';
import type { InputSender } from './sender.ts';
import type { ViewState, ViewTransform } from './view.ts';

export type PointerMode = 'touch' | 'trackpad';

export interface PointerOptions {
  sender: InputSender;
  view: ViewTransform;
  /** Physical pixels of the active display. */
  displaySize(): { width: number; height: number };
  /** Modifier codes to hold during one click or drag. */
  takeModifiers(): string[];
  /** Local feedback, in stage pixels. */
  onTap?(x: number, y: number, button: MouseButton): void;
  raf?(cb: (t: number) => void): number;
  cancelRaf?(id: number): void;
}

/** Taps further than this outside the picture are ignored instead of clicking its edge. */
const EDGE_MARGIN = 24;
/**
 * A drag starts with a press right after a click. Within Windows' double-click distance that press would
 * count as a double click (maximising the window being dragged), so it is moved out of that distance.
 */
const DOUBLE_CLICK_ESCAPE_PX = 6;
const DOUBLE_CLICK_MS = 600;
/** Further than this from where it should be, the cursor is on another display or was moved by someone else. */
const CURSOR_JUMP = 0.3;

/** A finger goes this far before it counts as moving. The cursor must not make up for it in one leap. */
const SLOP = DEFAULT_GESTURES.slop;
/** The speed of a finger is measured unevenly, and the cursor must not feel that. */
const PACE_MS = 28;
/** px/ms: slower than this somebody aims. */
const AIMING = 0.12;

/** Host pixels moved per CSS pixel of finger travel: fine while aiming, and growing with speed (px/ms). */
export function pointerGain(speed: number, base: number): number {
  return base * (speed < AIMING ? 0.5 + (0.4 * speed) / AIMING : 0.9 + Math.min(4, 2.4 * (speed - AIMING)));
}

/** Turns recognised gestures into remote input and view changes. */
export class PointerController {
  mode: PointerMode = 'trackpad';
  speed = 1;
  private readonly o: PointerOptions;
  private lastClick: { x: number; y: number; t: number } | null = null;
  private heldMods: string[] = [];
  private fling = 0;
  private axis: 'x' | 'y' | null = null;
  private scrolled = { x: 0, y: 0 };
  private viewBefore: ViewState | null = null;
  /** Where the cursor of the host is, 0..1: the last thing it said, and what the present movement makes of it. */
  private reported: { x: number; y: number } | null = null;
  private cursor: { x: number; y: number } | null = null;
  private moving = false;
  /** The next movement still has the way in it that made it one. */
  private slack = false;
  private pace: number | null = null;
  /** Where the cursor will be once the host has caught up, 0..1; null while nothing moves it from here. */
  onAim: ((p: { x: number; y: number } | null) => void) | null = null;

  constructor(o: PointerOptions) {
    this.o = o;
  }

  get flinging(): boolean {
    return this.fling !== 0;
  }

  stopFling(): void {
    if (this.fling) (this.o.cancelRaf ?? cancelAnimationFrame)(this.fling);
    this.fling = 0;
  }

  handle(a: GestureAction, now: number): void {
    const { sender, view } = this.o;
    switch (a.t) {
      case 'tap':
        this.click('left', a.x, a.y, now);
        break;
      case 'longpress':
        this.click('right', a.x, a.y, now);
        break;
      case 'three-tap':
        this.click('middle', a.x, a.y, now);
        break;
      case 'move':
        if (!this.moving) this.slack = true;
        this.track(a);
        break;
      case 'drag-start':
        this.slack = a.dx !== 0 || a.dy !== 0;
        this.press(a, now);
        break;
      case 'drag-move':
        this.track(a);
        break;
      case 'drag-end':
        this.rest();
        sender.button('left', false, this.mode === 'touch' && !a.cancelled ? view.toNorm(a.x, a.y) : undefined);
        this.releaseModifiers();
        break;
      case 'scroll-start':
        this.axis = null;
        this.scrolled = { x: 0, y: 0 };
        if (this.mode === 'touch') {
          const p = view.toNorm(a.x, a.y);
          sender.move(p.x, p.y);
        }
        break;
      case 'scroll':
        this.scroll(a.dx, a.dy);
        break;
      case 'scroll-end':
        this.startFling(a.vx, a.vy, now);
        break;
      case 'pinch-start':
        this.viewBefore = view.state;
        break;
      case 'pinch':
        view.panBy(a.dx, a.dy);
        view.zoomAt(a.x, a.y, a.scale);
        break;
      case 'pinch-end':
        if (a.cancelled && this.viewBefore) view.restore(this.viewBefore);
        this.viewBefore = null;
        break;
      case 'move-end':
        this.rest();
        break;
    }
  }

  /** Lets go of everything; use on cancel, blur and disconnect. */
  reset(): void {
    this.stopFling();
    this.heldMods = [];
    this.lastClick = null;
    this.rest();
    this.o.sender.releaseAll();
  }

  private rest(): void {
    this.moving = false;
    this.slack = false;
    this.pace = null;
    this.onAim?.(null);
  }

  /** The picture follows the cursor. While the finger moves it, what the host says is late, so only a jump counts. */
  onHostCursor(x: number, y: number, inside: boolean): void {
    if (!inside) return;
    this.reported = { x, y };
    const c = this.cursor;
    if (this.moving && c && Math.max(Math.abs(c.x - x), Math.abs(c.y - y)) < CURSOR_JUMP) return;
    this.cursor = { x, y };
    if (this.mode === 'trackpad') this.o.view.reveal(x, y);
  }

  /** Pans ahead of the answer of the host, so that the cursor never gets out of sight. */
  private follow(dx: number, dy: number): void {
    if (!this.moving) this.cursor = this.reported;
    this.moving = true;
    const { width, height } = this.o.displaySize();
    if (!this.cursor || !width || !height) return;
    const x = Math.min(1, Math.max(0, this.cursor.x + dx / width));
    const y = Math.min(1, Math.max(0, this.cursor.y + dy / height));
    this.cursor = { x, y };
    this.o.view.reveal(x, y);
    this.onAim?.(this.cursor);
  }

  private track(a: { x: number; y: number; dx: number; dy: number; dt: number }): void {
    if (this.mode === 'touch') {
      const p = this.o.view.toNorm(a.x, a.y);
      this.o.sender.move(p.x, p.y);
      return;
    }
    const base = Math.min(2.2, Math.max(0.7, this.hostPxPerCssPx() / 2)) * this.speed;
    const way = Math.hypot(a.dx, a.dy);
    const speed = way / a.dt;
    this.pace = this.pace === null ? speed : this.pace + (speed - this.pace) * (1 - Math.exp(-a.dt / PACE_MS));
    const rest = this.slack ? Math.max(0, 1 - SLOP / way) : 1;
    this.slack = false;
    const g = pointerGain(this.pace, base) * rest;
    this.o.sender.moveBy(a.dx * g, a.dy * g);
    this.follow(a.dx * g, a.dy * g);
  }

  private click(b: MouseButton, x: number, y: number, now: number): void {
    const { sender, view } = this.o;
    if (this.mode === 'touch' && !view.contains(x, y, EDGE_MARGIN)) return;
    const at = this.mode === 'touch' ? view.toNorm(x, y) : undefined;
    this.pressModifiers();
    sender.click(b, at);
    this.releaseModifiers();
    this.lastClick = b === 'left' ? { x: at?.x ?? 0, y: at?.y ?? 0, t: now } : null;
    this.o.onTap?.(x, y, b);
  }

  private press(a: { x: number; y: number; dx: number; dy: number }, now: number): void {
    const { sender, view } = this.o;
    const travel = Math.hypot(a.dx, a.dy);
    const last = this.lastClick && travel > 0 && now - this.lastClick.t < DOUBLE_CLICK_MS ? this.lastClick : null;
    const ux = travel ? (a.dx / travel) * DOUBLE_CLICK_ESCAPE_PX : 0;
    const uy = travel ? (a.dy / travel) * DOUBLE_CLICK_ESCAPE_PX : 0;
    this.pressModifiers();
    if (this.mode === 'trackpad') {
      if (last) sender.moveBy(ux, uy);
      sender.button('left', true);
      return;
    }
    const size = this.o.displaySize();
    const at = view.toNorm(a.x, a.y);
    if (last && Math.hypot((at.x - last.x) * size.width, (at.y - last.y) * size.height) < DOUBLE_CLICK_ESCAPE_PX) {
      at.x = Math.min(1, Math.max(0, last.x + ux / size.width));
      at.y = Math.min(1, Math.max(0, last.y + uy / size.height));
    }
    sender.button('left', true, at);
  }

  private pressModifiers(): void {
    this.heldMods = this.o.takeModifiers();
    for (const m of this.heldMods) this.o.sender.key(m, true);
  }

  private releaseModifiers(): void {
    for (const m of [...this.heldMods].reverse()) this.o.sender.key(m, false);
    this.heldMods = [];
  }

  private hostPxPerCssPx(): number {
    const w = this.o.view.contentWidth;
    return w ? this.o.displaySize().width / w : 1;
  }

  private scroll(dx: number, dy: number): void {
    this.scrolled.x += Math.abs(dx);
    this.scrolled.y += Math.abs(dy);
    if (!this.axis && this.scrolled.x + this.scrolled.y > 20) {
      if (this.scrolled.y > this.scrolled.x * 2) this.axis = 'y';
      else if (this.scrolled.x > this.scrolled.y * 2) this.axis = 'x';
    }
    const k = Math.min(4, Math.max(1.5, this.hostPxPerCssPx()));
    // The content follows the fingers, so dragging up scrolls down.
    this.o.sender.wheel(this.axis === 'y' ? 0 : -dx * k, this.axis === 'x' ? 0 : -dy * k);
  }

  private startFling(vx: number, vy: number, now: number): void {
    this.stopFling();
    if (Math.hypot(vx, vy) < 0.25) return;
    const raf = this.o.raf ?? ((cb) => requestAnimationFrame(cb));
    let last = now;
    const step = (t: number) => {
      const dt = Math.min(50, Math.max(1, t - last));
      last = t;
      const decay = Math.exp(-dt / 325);
      vx *= decay;
      vy *= decay;
      if (Math.hypot(vx, vy) < 0.03) {
        this.fling = 0;
        return;
      }
      this.scroll(vx * dt, vy * dt);
      this.fling = raf(step);
    };
    this.fling = raf(step);
  }
}
