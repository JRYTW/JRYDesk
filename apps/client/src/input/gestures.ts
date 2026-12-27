/**
 * Touch gesture recogniser. Pure: contacts and timestamps in, actions out.
 * The caller must run tick() at nextDeadline() so that a motionless finger can become a long press.
 */

export interface GesturePoint {
  id: number;
  x: number;
  y: number;
}

export type GestureAction =
  /** Sent on touch-up without waiting; a double tap is two taps, the second with count 2 at the first one's position. */
  | { t: 'tap'; x: number; y: number; count: number }
  | { t: 'longpress'; x: number; y: number }
  /** Middle of the three fingers. */
  | { t: 'three-tap'; x: number; y: number }
  | { t: 'move'; x: number; y: number; dx: number; dy: number; dt: number }
  | { t: 'move-end' }
  /** dx/dy is the travel that triggered the drag; 0,0 when it was triggered by holding still. */
  | { t: 'drag-start'; x: number; y: number; dx: number; dy: number }
  | { t: 'drag-move'; x: number; y: number; dx: number; dy: number; dt: number }
  | { t: 'drag-end'; x: number; y: number; cancelled: boolean }
  /** Three fingers. */
  | { t: 'scroll-start'; x: number; y: number }
  | { t: 'scroll'; dx: number; dy: number }
  /** Velocity in px/ms. */
  | { t: 'scroll-end'; vx: number; vy: number }
  /** Two fingers, zooming and panning at once. */
  | { t: 'pinch-start' }
  | { t: 'pinch'; x: number; y: number; scale: number; dx: number; dy: number }
  /** cancelled: a third finger arrived, so this was the beginning of something else and must be undone. */
  | { t: 'pinch-end'; cancelled: boolean };

export interface GestureConfig {
  slop: number;
  doubleTapMs: number;
  doubleTapSlop: number;
  longPressMs: number;
  multiTapMs: number;
  scrollSlop: number;
  /** Change of distance from which two fingers zoom and not only pan. */
  pinchSlop: number;
  /** Two fingers do nothing for this long, because a third one may be about to land. */
  settleMs: number;
  /** Until this long after the second finger, a third one still turns the gesture into a three-finger one. */
  joinMs: number;
}

export const DEFAULT_GESTURES: GestureConfig = {
  slop: 10,
  doubleTapMs: 300,
  doubleTapSlop: 40,
  longPressMs: 500,
  multiTapMs: 400,
  scrollSlop: 10,
  pinchSlop: 18,
  settleMs: 70,
  joinMs: 260,
};

type State =
  | 'idle'
  | 'one' // one finger, undecided
  | 'second' // finger back down right after a tap, undecided
  | 'moving'
  | 'dragging'
  | 'multi' // several fingers, undecided
  | 'scroll'
  | 'pinch'
  | 'drain'; // finished; ignore everything until all fingers are up

interface Contact {
  x: number;
  y: number;
  sx: number;
  sy: number;
  t: number;
}

const VELOCITY_WINDOW_MS = 80;

export class GestureRecognizer {
  private readonly cfg: GestureConfig;
  private state: State = 'idle';
  private contacts = new Map<number, Contact>();
  private primary = -1;
  private startedAt = 0;
  private lastTap: { x: number; y: number; t: number; count: number } | null = null;

  private maxFingers = 0;
  private lifted = false;
  private spoiled = false;
  /** When the last finger joined. */
  private joinedAt = 0;
  private startCentre = { x: 0, y: 0 };
  private startDist = 0;
  private zooming = false;
  private centre = { x: 0, y: 0 };
  private dist = 0;
  private samples: { t: number; x: number; y: number }[] = [];

  constructor(cfg: Partial<GestureConfig> = {}) {
    this.cfg = { ...DEFAULT_GESTURES, ...cfg };
  }

  get active(): boolean {
    return this.contacts.size > 0;
  }

  nextDeadline(): number | null {
    return this.state === 'one' || this.state === 'second' ? this.startedAt + this.cfg.longPressMs : null;
  }

  tick(t: number): GestureAction[] {
    const deadline = this.nextDeadline();
    if (deadline === null || t < deadline) return [];
    const c = this.contacts.get(this.primary)!;
    this.lastTap = null;
    if (this.state === 'one') {
      this.state = 'drain';
      return [{ t: 'longpress', x: c.sx, y: c.sy }];
    }
    this.state = 'dragging';
    return [{ t: 'drag-start', x: c.sx, y: c.sy, dx: 0, dy: 0 }];
  }

  down(id: number, x: number, y: number, t: number): GestureAction[] {
    // The same id again means its touch-up was lost.
    const out = this.contacts.has(id) ? this.cancel() : this.tick(t);
    this.contacts.set(id, { x, y, sx: x, sy: y, t });

    switch (this.state) {
      case 'idle': {
        const last = this.lastTap;
        const again =
          last !== null &&
          t - last.t <= this.cfg.doubleTapMs &&
          Math.hypot(x - last.x, y - last.y) <= this.cfg.doubleTapSlop;
        if (!again) this.lastTap = null;
        this.state = again ? 'second' : 'one';
        this.primary = id;
        this.startedAt = t;
        break;
      }
      case 'one':
      case 'second':
        this.enterMulti(t, false);
        break;
      case 'moving':
        out.push({ t: 'move-end' });
        this.enterMulti(t, true);
        break;
      case 'multi':
        if (this.lifted) this.state = 'drain';
        else this.enterMulti(t, this.spoiled);
        break;
      case 'pinch':
        // Three fingers rarely land together; two of them may already have looked like a zoom.
        if (this.contacts.size !== 3 || t - this.joinedAt > this.cfg.joinMs) break;
        out.push({ t: 'pinch-end', cancelled: true });
        this.enterMulti(t, true);
        break;
      default:
        // An extra finger never disturbs a drag, scroll or zoom that is under way.
        break;
    }
    return out;
  }

  /** All contacts that moved in one event go in one call, or the geometry of several fingers would be judged half-updated. */
  move(points: GesturePoint[], t: number): GestureAction[] {
    const out = this.tick(t);
    const primary = this.contacts.get(this.primary);
    const before = primary && { x: primary.x, y: primary.y, t: primary.t };
    let primaryMoved = false;
    for (const p of points) {
      const c = this.contacts.get(p.id);
      if (!c) continue;
      if (p.id === this.primary) primaryMoved = c.x !== p.x || c.y !== p.y;
      c.x = p.x;
      c.y = p.y;
      c.t = t;
    }

    switch (this.state) {
      case 'one':
      case 'second': {
        const c = primary!;
        const dx = c.x - c.sx;
        const dy = c.y - c.sy;
        if (Math.hypot(dx, dy) <= this.cfg.slop) break;
        const dt = Math.max(1, t - this.startedAt);
        this.lastTap = null;
        if (this.state === 'second') {
          this.state = 'dragging';
          out.push({ t: 'drag-start', x: c.sx, y: c.sy, dx, dy }, { t: 'drag-move', x: c.x, y: c.y, dx, dy, dt });
        } else {
          this.state = 'moving';
          out.push({ t: 'move', x: c.x, y: c.y, dx, dy, dt });
        }
        break;
      }
      case 'moving':
      case 'dragging': {
        if (!primaryMoved || !primary || !before) break;
        out.push({
          t: this.state === 'moving' ? 'move' : 'drag-move',
          x: primary.x,
          y: primary.y,
          dx: primary.x - before.x,
          dy: primary.y - before.y,
          dt: Math.max(1, t - before.t),
        });
        break;
      }
      case 'multi':
        for (const c of this.contacts.values()) {
          if (Math.hypot(c.x - c.sx, c.y - c.sy) > this.cfg.slop * 1.5) this.spoiled = true;
        }
        if (!this.lifted) this.decide(out, t);
        break;
      case 'scroll':
        this.updateScroll(out, t);
        break;
      case 'pinch':
        this.updatePinch(out);
        break;
      default:
        break;
    }
    return out;
  }

  up(id: number, t: number): GestureAction[] {
    const out = this.tick(t);
    const c = this.contacts.get(id);
    if (!c) return out;
    const index = [...this.contacts.keys()].indexOf(id);
    this.contacts.delete(id);

    switch (this.state) {
      case 'one':
        this.lastTap = { x: c.sx, y: c.sy, t, count: 1 };
        out.push({ t: 'tap', x: c.sx, y: c.sy, count: 1 });
        break;
      case 'second': {
        const last = this.lastTap!;
        this.lastTap = { ...last, t, count: last.count + 1 };
        out.push({ t: 'tap', x: last.x, y: last.y, count: last.count + 1 });
        break;
      }
      case 'moving':
        out.push({ t: 'move-end' });
        break;
      case 'dragging':
        if (id !== this.primary) return out;
        out.push({ t: 'drag-end', x: c.x, y: c.y, cancelled: false });
        break;
      case 'multi':
        this.lifted = true;
        if (this.contacts.size > 0) return out;
        if (this.maxFingers === 3 && !this.spoiled && t - this.joinedAt <= this.cfg.multiTapMs) out.push({ t: 'three-tap', ...this.startCentre });
        break;
      case 'scroll':
        if (index > 2) return out;
        out.push({ t: 'scroll-end', ...this.velocity(t) });
        break;
      case 'pinch':
        // Extra fingers do not count; it ends with one of the two that zoom.
        if (index > 1) return out;
        out.push({ t: 'pinch-end', cancelled: false });
        break;
      default:
        break;
    }
    this.state = this.contacts.size > 0 ? 'drain' : 'idle';
    return out;
  }

  /** touchcancel, blur, disconnect: end whatever is running and forget every contact. */
  cancel(): GestureAction[] {
    const out: GestureAction[] = [];
    const c = this.contacts.get(this.primary);
    if (this.state === 'moving') out.push({ t: 'move-end' });
    if (this.state === 'dragging') out.push({ t: 'drag-end', x: c?.x ?? 0, y: c?.y ?? 0, cancelled: true });
    if (this.state === 'scroll') out.push({ t: 'scroll-end', vx: 0, vy: 0 });
    if (this.state === 'pinch') out.push({ t: 'pinch-end', cancelled: false });
    this.contacts.clear();
    this.lastTap = null;
    this.state = 'idle';
    return out;
  }

  /** Also called for every further finger, which starts the measuring over. */
  private enterMulti(t: number, spoiled: boolean): void {
    this.state = 'multi';
    this.lastTap = null;
    this.maxFingers = this.contacts.size;
    this.lifted = false;
    this.spoiled = spoiled;
    this.joinedAt = t;
    const g = this.geometry();
    this.startCentre = { x: g.x, y: g.y };
    this.startDist = g.dist;
  }

  /** Middle of the first two or three contacts, and the distance between the first two. Later ones are ignored. */
  private geometry(): { x: number; y: number; dist: number } {
    const used = [...this.contacts.values()].slice(0, this.maxFingers === 2 ? 2 : 3);
    const [a, b] = used;
    if (!a || !b) return { ...this.centre, dist: this.dist };
    const mean = (k: 'x' | 'y') => used.reduce((sum, c) => sum + c[k], 0) / used.length;
    return { x: mean('x'), y: mean('y'), dist: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)) };
  }

  private decide(out: GestureAction[], t: number): void {
    const g = this.geometry();
    const travel = Math.hypot(g.x - this.startCentre.x, g.y - this.startCentre.y);
    if (this.maxFingers === 3) {
      if (travel <= this.cfg.scrollSlop) return;
      this.state = 'scroll';
      this.samples = [];
      this.centre = this.startCentre;
      out.push({ t: 'scroll-start', ...this.startCentre });
      this.updateScroll(out, t);
    } else if (this.maxFingers === 2 && t - this.joinedAt >= this.cfg.settleMs) {
      const spread = Math.abs(g.dist - this.startDist);
      if (travel <= this.cfg.scrollSlop && spread <= this.cfg.pinchSlop) return;
      this.state = 'pinch';
      this.zooming = false;
      this.centre = this.startCentre;
      out.push({ t: 'pinch-start' });
      this.updatePinch(out);
    }
  }

  private updateScroll(out: GestureAction[], t: number): void {
    const g = this.geometry();
    const dx = g.x - this.centre.x;
    const dy = g.y - this.centre.y;
    this.samples.push({ t, x: g.x, y: g.y });
    while (this.samples.length > 2 && t - this.samples[0]!.t > VELOCITY_WINDOW_MS) this.samples.shift();
    if (dx || dy) out.push({ t: 'scroll', dx, dy });
    this.centre = { x: g.x, y: g.y };
  }

  private updatePinch(out: GestureAction[]): void {
    const g = this.geometry();
    const dx = g.x - this.centre.x;
    const dy = g.y - this.centre.y;
    // Fingers that only pan never keep their distance exactly; the picture must not breathe with them.
    if (!this.zooming && Math.abs(g.dist - this.startDist) > this.cfg.pinchSlop) {
      this.zooming = true;
      this.dist = g.dist;
    }
    const scale = this.zooming ? g.dist / this.dist : 1;
    if (dx || dy || scale !== 1) out.push({ t: 'pinch', x: g.x, y: g.y, scale, dx, dy });
    this.centre = { x: g.x, y: g.y };
    this.dist = g.dist;
  }

  private velocity(t: number): { vx: number; vy: number } {
    const first = this.samples[0];
    const last = this.samples.at(-1);
    // Fingers that rested before lifting do not fling.
    if (!first || !last || last.t <= first.t || t - last.t > 50) return { vx: 0, vy: 0 };
    const dt = last.t - first.t;
    return { vx: (last.x - first.x) / dt, vy: (last.y - first.y) / dt };
  }
}
