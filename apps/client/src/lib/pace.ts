const BYTES_PER_MS = 32_000;
const BURST = 128 * 1024;

/**
 * Keeps bulk data at 256 Mbit/s. A data channel starts by sending ever larger bursts until packets are lost. Without a slow
 * line to stop it early, that is several megabytes at once, and it then stands still for two or three seconds.
 */
export class Pace {
  private room = BURST;
  private at = performance.now();

  /** 0: these bytes may go now. Otherwise ask again after so many milliseconds. */
  take(bytes: number): number {
    const now = performance.now();
    this.room = Math.min(BURST, this.room + (now - this.at) * BYTES_PER_MS);
    this.at = now;
    if (this.room <= 0) return Math.ceil(-this.room / BYTES_PER_MS) || 1;
    this.room -= bytes;
    return 0;
  }
}
