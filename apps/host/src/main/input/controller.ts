import type { InputMessage, MouseButton } from '@jrydesk/protocol';
import { clampTo, toPhysical, type Point, type Rect } from './coords.ts';
import { lookupKey } from './keymap.ts';

/** What a backend must do. Coordinates are physical pixels on the virtual desktop. */
export type InputAction =
  | { t: 'move'; px: number; py: number }
  /** What a mouse would report. */
  | { t: 'push'; dx: number; dy: number }
  | { t: 'btn'; b: MouseButton; down: boolean }
  /** Win32 sign convention: positive is up / right. */
  | { t: 'wheel'; axis: 'x' | 'y'; delta: number }
  | { t: 'key'; code: string; down: boolean; scan: number; ext: boolean; vk?: number }
  | { t: 'text'; s: string };

export interface InputBackend {
  /** Returns false when Windows refused the events (UAC prompt, lock screen). */
  inject(actions: readonly InputAction[], auto?: boolean): boolean;
  cursor(): Point | null;
  /** Whether the window at this pixel belongs to JRYDesk. */
  overOwnWindow(p: Point): boolean;
  /** Whether typing would go to JRYDesk. */
  ownWindowFocused(): boolean;
}

/** `own-window`: dropped, or a guest could grant itself permissions, set a password or accept requests. */
export type InputResult = 'ok' | 'refused' | 'own-window';

const RETRY_MS = 500;
const releaseId = (a: InputAction) => (a.t === 'key' ? a.code : a.t === 'btn' ? `btn:${a.b}` : '');

/** Within this window our own last target is fresher than what GetCursorPos reports. */
const PREDICT_MS = 60;

/** Somebody who holds a button and does nothing for so long has gone away; the others get the mouse back. */
const ABANDONED_MS = 3000;

/** The one mouse and keyboard that everyone shares. */
export class InputDevice {
  private readonly users = new Set<InputController>();
  private last: { p: Point; at: number } | null = null;
  /** Releases Windows refused. They must get through sooner or later, or the key stays down. */
  private readonly stuck = new Map<string, InputAction>();
  private retry: NodeJS.Timeout | null = null;

  constructor(readonly backend: InputBackend, readonly now: () => number = Date.now) {}

  /** One per session. `activeBounds` is the display that this session looks at. */
  controller(activeBounds: () => Rect | null): InputController {
    const c = new InputController(this, activeBounds);
    this.users.add(c);
    return c;
  }

  leave(c: InputController): void {
    this.users.delete(c);
  }

  heldByOther(me: InputController, code: string): boolean {
    return [...this.users].some((c) => c !== me && c.held.keys.includes(code));
  }

  /** Someone else is dragging; a second hand on the mouse would tear it away. */
  mouseTaken(me: InputController): boolean {
    const holder = [...this.users].find((c) => c !== me && c.held.buttons.length > 0);
    if (!holder) return false;
    if (this.now() - holder.activeAt < ABANDONED_MS) return true;
    holder.releaseAll();
    return false;
  }

  inject(actions: readonly InputAction[]): InputResult {
    for (const a of actions) if ((a.t === 'key' || a.t === 'btn') && a.down) this.stuck.delete(releaseId(a));
    return actions.length === 0 || this.backend.inject(actions) ? 'ok' : 'refused';
  }

  release(actions: readonly InputAction[], auto = false): InputResult {
    if (actions.length === 0) return 'ok';
    if (this.backend.inject(actions, auto)) {
      for (const a of actions) this.stuck.delete(releaseId(a));
      return 'ok';
    }
    this.keep(actions);
    return 'refused';
  }

  keep(actions: readonly InputAction[]): void {
    for (const a of actions) this.stuck.set(releaseId(a), a);
    this.retry ??= setTimeout(() => {
      this.retry = null;
      this.release([...this.stuck.values()], true);
    }, RETRY_MS);
  }

  /** Only Windows knows where the cursor goes now. */
  lost(): void {
    this.last = null;
  }

  position(): Point | null {
    const fresh = this.last && this.now() - this.last.at < PREDICT_MS ? this.last.p : null;
    return fresh ?? this.backend.cursor() ?? this.last?.p ?? null;
  }

  target(p: Point): InputAction {
    this.last = { p, at: this.now() };
    return { t: 'move', px: p.x, py: p.y };
  }
}

/** Turns the messages of one session into input and remembers everything that this session holds down. */
export class InputController {
  private readonly keys = new Set<string>();
  private readonly buttons = new Set<MouseButton>();
  private wheel = { x: 0, y: 0 };
  private frac = { x: 0, y: 0 };
  private readonly backend: InputBackend;
  /** When this session last used the mouse or the keyboard. */
  activeAt = 0;

  constructor(private readonly device: InputDevice, private readonly activeBounds: () => Rect | null) {
    this.backend = device.backend;
  }

  get held(): { keys: string[]; buttons: MouseButton[] } {
    return { keys: [...this.keys], buttons: [...this.buttons] };
  }

  handle(m: InputMessage): InputResult {
    this.activeAt = this.device.now();
    if ((m.t === 'move' || m.t === 'rel' || m.t === 'btn' || m.t === 'wheel') && this.device.mouseTaken(this)) return 'ok';
    switch (m.t) {
      case 'move': {
        const a = this.moveTo(m.x, m.y);
        return this.device.inject(a ? [a] : []);
      }
      case 'rel':
        if (m.raw) {
          this.device.lost();
          return this.device.inject([{ t: 'push', dx: Math.round(m.dx), dy: Math.round(m.dy) }]);
        }
        return this.relative(m.dx, m.dy);
      case 'btn':
        return this.button(m.b, m.down, m.x !== undefined && m.y !== undefined ? this.moveTo(m.x, m.y) : null);
      case 'wheel': {
        const at = this.device.position();
        if (at && this.backend.overOwnWindow(at)) return 'own-window';
        const actions: InputAction[] = [];
        for (const axis of ['x', 'y'] as const) {
          this.wheel[axis] += axis === 'x' ? m.dx : -m.dy;
          const delta = Math.trunc(this.wheel[axis]);
          this.wheel[axis] -= delta;
          if (delta !== 0) actions.push({ t: 'wheel', axis, delta });
        }
        return this.device.inject(actions);
      }
      case 'key': {
        const a = this.key(m.code, m.down);
        if (!a) return 'ok';
        if (!m.down) return this.keys.delete(m.code) && !this.device.heldByOther(this, m.code) ? this.device.release([a]) : 'ok';
        if (this.backend.ownWindowFocused()) return 'own-window';
        // Repeats of a held key are passed on: that is how auto-repeat works.
        this.keys.add(m.code);
        return this.device.inject([a]);
      }
      case 'text':
        return this.backend.ownWindowFocused() ? 'own-window' : this.device.inject([{ t: 'text', s: m.s }]);
      case 'combo': {
        if (this.backend.ownWindowFocused()) return 'own-window';
        const own = [...new Set(m.codes)].filter((c) => lookupKey(c) && !this.keys.has(c) && !this.device.heldByOther(this, c));
        const ups = [...own].reverse().map((c) => this.key(c, false)!);
        const r = this.device.inject([...own.map((c) => this.key(c, true)!), ...ups]);
        // Windows may have taken the first half only.
        if (r === 'refused') this.device.keep(ups);
        return r;
      }
      case 'touch':
        return 'ok';
      case 'release':
        this.releaseAll();
        return 'ok';
    }
  }

  releaseAll(): void {
    const actions: InputAction[] = [
      ...[...this.buttons].map((b): InputAction => ({ t: 'btn', b, down: false })),
      ...[...this.keys].reverse().filter((c) => !this.device.heldByOther(this, c)).map((c) => this.key(c, false)!),
    ];
    this.buttons.clear();
    this.keys.clear();
    this.wheel = { x: 0, y: 0 };
    this.frac = { x: 0, y: 0 };
    this.device.release(actions, true);
  }

  /** The session is over. */
  close(): void {
    this.releaseAll();
    this.device.leave(this);
  }

  /** The cursor may always move, and letting go always passes; only new presses are checked. */
  private button(b: MouseButton, down: boolean, move: InputAction | null): InputResult {
    const actions = move ? [move] : [];
    if (down === this.buttons.has(b)) return this.device.inject(actions);
    if (!down) {
      this.buttons.delete(b);
      const moved = this.device.inject(actions);
      const released = this.device.release([{ t: 'btn', b, down }]);
      return moved === 'ok' ? released : moved;
    }
    const at = this.device.position();
    if (at && this.backend.overOwnWindow(at)) {
      this.device.inject(actions);
      return 'own-window';
    }
    this.buttons.add(b);
    return this.device.inject([...actions, { t: 'btn', b, down }]);
  }

  private key(code: string, down: boolean): InputAction | null {
    const k = lookupKey(code);
    return k ? { t: 'key', code, down, scan: k.scan, ext: k.extended, ...(k.vk ? { vk: k.vk } : {}) } : null;
  }

  private moveTo(x: number, y: number): InputAction | null {
    const b = this.activeBounds();
    return b ? this.device.target(toPhysical(x, y, b)) : null;
  }

  /**
   * Sent as an absolute move: relative SendInput events go through the user's pointer
   * acceleration, but the contract is physical pixels. Kept on the display the phone is showing.
   */
  private relative(dx: number, dy: number): InputResult {
    const b = this.activeBounds();
    const from = this.device.position();
    if (!b || !from) return 'ok';
    this.frac.x += dx;
    this.frac.y += dy;
    const step = { x: Math.trunc(this.frac.x), y: Math.trunc(this.frac.y) };
    if (step.x === 0 && step.y === 0) return 'ok';
    this.frac.x -= step.x;
    this.frac.y -= step.y;
    return this.device.inject([this.device.target(clampTo({ x: from.x + step.x, y: from.y + step.y }, b))]);
  }
}
