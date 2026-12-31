/** One second of the encoder. */
export interface EncoderLook {
  /** Pictures that arrived from the screen, and that came out. */
  captured: number;
  encoded: number;
  /** Mean time for one picture; it counts only when some came out. */
  encodeMs: number;
  /** Pictures per second that are allowed. */
  allowed: number;
  hardware: boolean;
  /** The line is the reason for fewer pictures, or nobody answers at the other end. */
  jammed: boolean;
}

/** For so many seconds in a row. The very first picture may take a moment. */
const DEAD_S = 3;
const DEAD_FIRST_S = 6;
/** So many pictures went in. On a still screen an encoder may leave out the few that look the same as the last. */
const DEAD_PICTURES = 30;
const SLOW_S = 5;
/** The processor makes a picture of this size in about 10 ms. */
const SLOW_MS = 60;
const MIN_FPS = 20;

/** Notices an encoder that takes pictures and gives none, or that is slower than doing without it. */
export class EncoderWatch {
  private dead = 0;
  private swallowed = 0;
  private slow = 0;
  private worked = false;

  /** True: this encoder is no good. Starts again afterwards, for the next one. */
  add(s: EncoderLook): boolean {
    this.worked ||= s.encoded > 0;
    const nothing = s.encoded === 0 && !s.jammed;
    this.dead = nothing && s.captured > 0 ? this.dead + 1 : nothing ? this.dead : 0;
    this.swallowed = nothing ? this.swallowed + s.captured : 0;
    const wanted = Math.min(s.captured, s.allowed);
    this.slow = s.hardware && !s.jammed && wanted >= MIN_FPS && s.encoded > 0 && s.encoded < wanted / 2 && s.encodeMs > SLOW_MS ? this.slow + 1 : 0;
    const dead = this.dead >= (this.worked || s.hardware ? DEAD_S : DEAD_FIRST_S) && (!this.worked || this.swallowed >= DEAD_PICTURES);
    if (!dead && this.slow < SLOW_S) return false;
    this.dead = this.slow = this.swallowed = 0;
    this.worked = false;
    return true;
  }
}
