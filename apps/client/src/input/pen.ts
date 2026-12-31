import { MAX_DRAW_NUMBERS, type ControlFromClient } from '@jrydesk/protocol';

export type DrawMessage = Extract<ControlFromClient, { t: 'draw' | 'draw-undo' | 'draw-clear' }>;
export interface PenStyle {
  /** #rrggbb */
  color: string;
  /** Fraction of the display height. */
  width: number;
}
/** From this width on, a stroke is a highlighter: the PC draws it translucent. */
export const HIGHLIGHTER_WIDTH = 0.02;

const BATCH_MS = 40;
/** Points closer than this say nothing new. */
const MIN_STEP = 0.0004;

interface Stroke extends PenStyle {
  id: number;
  points: { x: number; y: number; t: number }[];
}

const unit = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1e5) / 1e5;

/**
 * Strokes on the shared screen: collects points, sends them in batches, and remembers them for a moment, so that the
 * page can show them until the PC's own picture of them arrives.
 */
export class Pen {
  style: PenStyle;
  private stroke: Stroke | null = null;
  private recent: Stroke[] = [];
  private unsent: number[] = [];
  private sentAny = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private nextId = crypto.getRandomValues(new Uint32Array(1))[0]!;
  private readonly send: (msg: DrawMessage) => void;
  private readonly now: () => number;
  /** There is something to show. */
  onInk: (() => void) | null = null;

  constructor(style: PenStyle, send: (msg: DrawMessage) => void, now: () => number = () => performance.now()) {
    this.style = style;
    this.send = send;
    this.now = now;
  }

  get drawing(): boolean {
    return this.stroke !== null;
  }

  down(x: number, y: number): void {
    this.up();
    this.nextId = (this.nextId + 1) >>> 0;
    this.stroke = { id: this.nextId, ...this.style, points: [] };
    this.sentAny = false;
    this.recent.push(this.stroke);
    this.add(x, y);
  }

  move(x: number, y: number): void {
    const last = this.stroke?.points.at(-1);
    if (last && Math.hypot(x - last.x, y - last.y) >= MIN_STEP) this.add(x, y);
  }

  up(): void {
    if (!this.stroke) return;
    this.flush(true);
    this.stroke = null;
  }

  /** It was the beginning of something else, such as two fingers. */
  cancel(): void {
    const { stroke } = this;
    if (!stroke) return;
    const sent = this.sentAny;
    if (sent) this.flush(true);
    clearTimeout(this.timer);
    this.timer = undefined;
    this.unsent = [];
    this.stroke = null;
    this.recent = this.recent.filter((s) => s !== stroke);
    if (sent) this.send({ t: 'draw-undo' });
    this.onInk?.();
  }

  undo(): void {
    this.up();
    this.recent = [];
    this.send({ t: 'draw-undo' });
    this.onInk?.();
  }

  clear(): void {
    this.up();
    this.recent = [];
    this.send({ t: 'draw-clear' });
    this.onInk?.();
  }

  /** What the video cannot show yet: everything drawn within the last `ms`. */
  echo(ms: number): (PenStyle & { points: { x: number; y: number }[] })[] {
    const from = this.now() - ms;
    this.recent = this.recent.filter((s) => s === this.stroke || s.points.at(-1)!.t > from);
    return this.recent.flatMap((s) => {
      const first = s.points.findIndex((p) => p.t > from);
      // One point more, so that the line joins what is in the video already.
      return first < 0 ? [] : [{ color: s.color, width: s.width, points: s.points.slice(Math.max(0, first - 1)) }];
    });
  }

  private add(x: number, y: number): void {
    const p = { x: unit(x), y: unit(y), t: this.now() };
    this.stroke!.points.push(p);
    this.unsent.push(p.x, p.y);
    if (this.unsent.length >= MAX_DRAW_NUMBERS) this.flush(false);
    else this.timer ??= setTimeout(() => this.flush(false), BATCH_MS);
    this.onInk?.();
  }

  private flush(end: boolean): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.stroke || (!end && this.unsent.length === 0)) return;
    const { id, color, width } = this.stroke;
    this.send({ t: 'draw', id, color, width, points: this.unsent, end });
    this.unsent = [];
    this.sentAny = true;
  }
}
