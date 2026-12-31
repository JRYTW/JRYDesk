/** Not in TypeScript's DOM library. Works in a hidden window, unlike canvas.captureStream(). */
declare class MediaStreamTrackGenerator extends MediaStreamTrack {
  constructor(o: { kind: 'video' });
  readonly writable: WritableStream<VideoFrame>;
}

/**
 * A still screen sends nothing, but a viewer who lost a packet needs a picture to start again, and a blurred one has to
 * become sharp.
 */
const REPEAT_MS = 500;

/** A video track that is fed by hand. */
export class FrameTrack {
  readonly track: MediaStreamTrack;
  private readonly writer: WritableStreamDefaultWriter<VideoFrame>;
  private last: VideoFrame | null = null;
  private at = 0;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor() {
    const generator = new MediaStreamTrackGenerator({ kind: 'video' });
    this.track = generator;
    this.writer = generator.writable.getWriter();
    this.timer = setInterval(() => {
      if (this.ended) this.close();
      else if (performance.now() - this.at >= REPEAT_MS) this.write();
    }, REPEAT_MS / 2);
  }

  get ended(): boolean {
    return this.track.readyState === 'ended';
  }

  /** The frame stays with the caller. */
  push(frame: VideoFrame): void {
    this.last?.close();
    this.last = frame.clone();
    this.write();
  }

  private write(): void {
    // A frame that nobody has taken yet would only add delay.
    if (!this.last || this.ended || (this.writer.desiredSize ?? 0) <= 0) return;
    this.at = performance.now();
    void this.writer.write(new VideoFrame(this.last, { timestamp: Math.round(this.at * 1000) })).catch(() => {});
  }

  close(): void {
    clearInterval(this.timer);
    this.last?.close();
    this.last = null;
    this.track.stop();
  }
}
