import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { t } from '@jrydesk/i18n';
import type { Offer } from '@jrydesk/protocol';

const POLL_MS = 1000;
export const KEEP_MS = 10 * 60_000;
const two = (n: number) => String(n).padStart(2, '0');

interface Job {
  offer: Offer;
  file: string;
  until: number;
  /** The devices that were there. When there was none, it waits for the first that comes. */
  devices: Set<string>;
}

/** Documents from the printer of JRYDesk. Each arrives as the same file, and is kept for a few minutes. */
export class PrintJobs {
  private readonly jobs = new Map<string, Job>();
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    /** What the printer writes; other names in its folder are ours. */
    private readonly output: string,
    private readonly d: { /** Tells who got it. */ offer(o: Offer, file: string): string[]; gone(id: string): void },
    private readonly now: () => number = Date.now,
  ) {}

  start(): void {
    this.sweep();
    this.timer ??= setInterval(() => void this.poll(), POLL_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.sweep();
  }

  /** For a device that has just come, maybe back. What was printed for others is none of its business. */
  each(device: string, tell: (o: Offer, file: string) => boolean): void {
    for (const { offer, file, devices } of this.jobs.values()) {
      if ((devices.size === 0 || devices.has(device)) && tell(offer, file)) devices.add(device);
    }
  }

  async poll(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const [id, job] of this.jobs) if (job.until <= this.now()) this.remove(id, job);
      await this.take();
    } finally {
      this.busy = false;
    }
  }

  private async take(): Promise<void> {
    const id = randomBytes(16).toString('base64url');
    const file = path.join(path.dirname(this.output), `${id}.pdf`);
    try {
      // Windows refuses this until the document is complete.
      await fs.promises.rename(this.output, file);
    } catch {
      return;
    }
    const size = await pdfSize(file);
    if (size === 0) return void (await fs.promises.rm(file, { force: true }));
    const d = new Date(this.now());
    const name = `${t('列印')} ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}.pdf`;
    const offer: Offer = { id, kind: 'print', name, size, items: [{ rel: name, size, dir: false }] };
    this.jobs.set(id, { offer, file, until: this.now() + KEEP_MS, devices: new Set(this.d.offer(offer, file)) });
  }

  private remove(id: string, job: Job): void {
    this.jobs.delete(id);
    void fs.promises.rm(job.file, { force: true }).catch(() => {});
    this.d.gone(id);
  }

  /** What an earlier run left behind. */
  private sweep(): void {
    const dir = path.dirname(this.output);
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) if (/^[A-Za-z0-9_-]{22}\.pdf$/.test(n)) fs.rmSync(path.join(dir, n), { force: true });
  }
}

/** 0 when it is not a PDF. */
async function pdfSize(file: string): Promise<number> {
  const h = await fs.promises.open(file, 'r').catch(() => null);
  if (!h) return 0;
  try {
    const { buffer, bytesRead } = await h.read(Buffer.alloc(5), 0, 5, 0);
    return bytesRead === 5 && buffer.toString('latin1') === '%PDF-' ? (await h.stat()).size : 0;
  } finally {
    await h.close();
  }
}
