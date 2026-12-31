import { net } from 'electron';
import { MAX_NEWS_IMAGE_BYTES, NEWS_PATH, imageType, readNews, type News } from '@jrydesk/protocol';

const EVERY_MS = 30 * 60_000;
/** Opening the window looks again, but not more often than this. */
const PAUSE_MS = 60_000;
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 256 * 1024;

/** The news of the server that this computer uses. What was read last stays while the server cannot be reached. */
export class NewsReader {
  items: News[] = [];
  private readonly pictures = new Map<string, Promise<string | null>>();
  private from: string | null = null;
  private lookedAt = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly d: { origin(): string | null; changed(): void }) {}

  start(): void {
    void this.look();
    this.timer = setInterval(() => void this.look(), EVERY_MS);
    this.timer.unref();
  }

  async look(): Promise<void> {
    const origin = this.d.origin();
    if (origin !== this.from) {
      this.from = origin;
      this.lookedAt = 0;
      this.show([]);
    }
    if (!origin || Date.now() - this.lookedAt < PAUSE_MS) return;
    this.lookedAt = Date.now();
    try {
      const res = await net.fetch(origin + NEWS_PATH, { signal: AbortSignal.timeout(TIMEOUT_MS), credentials: 'omit', redirect: 'error', cache: 'no-store' });
      if (!res.ok || Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) return;
      const items = readNews(await res.json());
      if (this.d.origin() === origin) this.show(items);
    } catch {
      // Next time. Nobody waits for it.
    }
  }

  link(id: string): string | null {
    return this.items.find((n) => n.id === id)?.link || null;
  }

  /** Only of news that are shown; their name is a hash, so they never change. */
  picture(image: string): Promise<string | null> {
    if (!image || !this.from || !this.items.some((n) => n.image === image)) return Promise.resolve(null);
    let coming = this.pictures.get(image);
    if (!coming) {
      this.pictures.set(image, (coming = this.load(`${this.from}${NEWS_PATH}/${image}`)));
      void coming.then((got) => got || this.pictures.delete(image));
    }
    return coming;
  }

  private async load(url: string): Promise<string | null> {
    try {
      const res = await net.fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), credentials: 'omit', redirect: 'error' });
      if (!res.ok || Number(res.headers.get('content-length') ?? 0) > MAX_NEWS_IMAGE_BYTES) return null;
      const data = Buffer.from(await res.arrayBuffer());
      const type = data.length <= MAX_NEWS_IMAGE_BYTES ? imageType(data) : null;
      return type && `data:${type};base64,${data.toString('base64')}`;
    } catch {
      return null;
    }
  }

  private show(items: News[]): void {
    if (JSON.stringify(items) === JSON.stringify(this.items)) return;
    this.items = items;
    for (const name of this.pictures.keys()) if (!items.some((n) => n.image === name)) this.pictures.delete(name);
    this.d.changed();
  }
}
