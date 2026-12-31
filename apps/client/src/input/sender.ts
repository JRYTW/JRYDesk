import { MAX_TEXT_CHARS, type InputMessage, type MouseButton, type TouchPhase } from '@jrydesk/protocol';

export interface InputTransport {
  /** False when the message could not be sent. */
  send(msg: InputMessage): boolean;
  /** True while the channel has a backlog; pointer movement is then held back and merged. */
  congested(): boolean;
}

type Raf = (cb: () => void) => void;

const clamp = (v: number, max: number) => Math.min(max, Math.max(-max, v));

/** Orders and coalesces input, and remembers what is held down so that it can always be let go. */
export class InputSender {
  private abs: { x: number; y: number } | null = null;
  private rel = { x: 0, y: 0 };
  private raw = false;
  private wheelAcc = { x: 0, y: 0 };
  private fingers = new Map<number, { x: number; y: number }>();
  private touched = new Set<number>();
  private scheduled = false;
  private buttons = new Set<MouseButton>();
  private keys = new Set<string>();
  private readonly transport: InputTransport;
  private readonly raf: Raf;
  enabled = true;

  constructor(transport: InputTransport, raf: Raf = (cb) => void requestAnimationFrame(cb)) {
    this.transport = transport;
    this.raf = raf;
  }

  get holding(): boolean {
    return this.buttons.size > 0 || this.keys.size > 0;
  }

  move(x: number, y: number): void {
    this.abs = { x, y };
    this.schedule();
  }

  /** `raw`: for games, see InputMessage. */
  moveBy(dx: number, dy: number, raw = false): void {
    this.raw = raw;
    this.rel.x += dx;
    this.rel.y += dy;
    this.schedule();
  }

  /** One finger on the screen of a phone. */
  touch(id: number, p: TouchPhase, x: number, y: number): void {
    if (p === 'down' ? !this.enabled : !this.touched.has(id)) return;
    if (p === 'move') {
      this.fingers.set(id, { x, y });
      return this.schedule();
    }
    this.flush(true);
    if (p === 'down') this.touched.add(id);
    else this.touched.delete(id);
    this.fingers.delete(id);
    this.transport.send({ t: 'touch', id, p, x, y });
  }

  wheel(dx: number, dy: number): void {
    this.wheelAcc.x += dx;
    this.wheelAcc.y += dy;
    this.schedule();
  }

  button(b: MouseButton, down: boolean, at?: { x: number; y: number }): void {
    if (down && !this.enabled) return;
    if (!down && !this.buttons.has(b)) return;
    // The button carries its own position, so a pending absolute move is redundant.
    if (at) this.abs = null;
    // Movement made before the button must arrive before it, even through a backlog.
    this.flush(true);
    if (down) this.buttons.add(b);
    else this.buttons.delete(b);
    this.transport.send(at ? { t: 'btn', b, down, x: at.x, y: at.y } : { t: 'btn', b, down });
  }

  click(b: MouseButton, at?: { x: number; y: number }): void {
    this.button(b, true, at);
    this.button(b, false, at);
  }

  key(code: string, down: boolean): void {
    if (down && !this.enabled) return;
    if (!down && !this.keys.has(code)) return;
    this.flush(true);
    if (down) this.keys.add(code);
    else this.keys.delete(code);
    this.transport.send({ t: 'key', code, down });
  }

  combo(codes: string[]): void {
    if (!this.enabled || codes.length === 0) return;
    this.flush(true);
    this.transport.send({ t: 'combo', codes });
  }

  text(s: string): void {
    if (!this.enabled) return;
    this.flush(true);
    let part = '';
    for (const ch of s) {
      if (part.length + ch.length > MAX_TEXT_CHARS) {
        this.transport.send({ t: 'text', s: part });
        part = '';
      }
      part += ch;
    }
    if (part) this.transport.send({ t: 'text', s: part });
  }

  releaseAll(): void {
    this.dropPending();
    for (const b of [...this.buttons]) this.button(b, false);
    for (const k of [...this.keys].reverse()) this.key(k, false);
    this.touched.clear();
    this.transport.send({ t: 'release' });
  }

  /** The channel is gone; the host lets go of everything by itself. */
  forget(): void {
    this.dropPending();
    this.buttons.clear();
    this.keys.clear();
    this.touched.clear();
  }

  private dropPending(): void {
    this.abs = null;
    this.fingers.clear();
    this.rel = { x: 0, y: 0 };
    this.wheelAcc = { x: 0, y: 0 };
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    this.raf(() => {
      this.scheduled = false;
      this.flush(false);
      if (this.pending()) this.schedule();
    });
  }

  private pending(): boolean {
    return [this.rel.x, this.rel.y, this.wheelAcc.x, this.wheelAcc.y].some((v) => Math.abs(v) >= 1) || this.abs !== null || this.fingers.size > 0;
  }

  private flush(force: boolean): void {
    if (!this.enabled) return this.dropPending();
    if (!force && this.transport.congested()) return;
    for (const [id, at] of this.fingers) this.transport.send({ t: 'touch', id, p: 'move', ...at });
    this.fingers.clear();
    if (this.abs) {
      this.transport.send({ t: 'move', ...this.abs });
      this.abs = null;
    }
    // Whole numbers only, keeping the remainder, so that slow movement is not lost to rounding.
    const dx = Math.trunc(clamp(this.rel.x, 10_000));
    const dy = Math.trunc(clamp(this.rel.y, 10_000));
    if (dx || dy) {
      this.transport.send({ t: 'rel', dx, dy, ...(this.raw ? { raw: true } : {}) });
      this.rel.x -= dx;
      this.rel.y -= dy;
    }
    const wx = Math.trunc(clamp(this.wheelAcc.x, 12_000));
    const wy = Math.trunc(clamp(this.wheelAcc.y, 12_000));
    if (wx || wy) {
      this.transport.send({ t: 'wheel', dx: wx, dy: wy });
      this.wheelAcc.x -= wx;
      this.wheelAcc.y -= wy;
    }
  }
}
