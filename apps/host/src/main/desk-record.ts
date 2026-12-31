import fs from 'node:fs';
import path from 'node:path';

const two = (n: number) => String(n).padStart(2, '0');
const stamp = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}`;

/** Appended to while it runs, so that what was recorded so far can be played whatever happens. */
export class RecordingFile {
  private queue: Promise<void> = Promise.resolve();
  private bytes = 0;

  private constructor(readonly path: string, private readonly file: fs.promises.FileHandle, private readonly failed: () => void) {}

  static async create(dir: string, extension: 'mp4' | 'webm', failed: () => void): Promise<RecordingFile> {
    await fs.promises.mkdir(dir, { recursive: true });
    const name = `JRYDesk ${stamp(new Date())}`;
    for (let n = 1; ; n++) {
      const file = path.join(dir, `${name}${n > 1 ? ` (${n})` : ''}.${extension}`);
      try {
        return new RecordingFile(file, await fs.promises.open(file, 'wx'), failed);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
  }

  write(data: Uint8Array): void {
    this.queue = this.queue.then(async () => {
      await this.file.appendFile(data);
      this.bytes += data.length;
    }).catch(() => this.failed());
  }

  /** Resolves to the file name, or null when nothing was recorded. */
  async finish(): Promise<string | null> {
    await this.queue;
    await this.file.close().catch(() => {});
    if (this.bytes > 0) return path.basename(this.path);
    await fs.promises.rm(this.path, { force: true });
    return null;
  }
}

/** Recordings that controller windows make of other computers. A window that closes leaves files that can be played. */
export class DeskRecordings {
  private readonly files = new Map<number, { owner: string; file: RecordingFile; failed: boolean }>();
  private next = 1;

  constructor(readonly dir: () => string) {}

  async begin(owner: string, extension: unknown): Promise<number> {
    const r = { owner, failed: false, file: await RecordingFile.create(this.dir(), extension === 'mp4' ? 'mp4' : 'webm', () => (r.failed = true)) };
    this.files.set(this.next, r);
    return this.next++;
  }

  private get(owner: string, id: unknown) {
    const r = this.files.get(id as number);
    if (r?.owner !== owner) throw new Error('no such recording');
    return r;
  }

  async write(owner: string, id: unknown, data: unknown): Promise<void> {
    const r = this.get(owner, id);
    if (r.failed || !(data instanceof Uint8Array)) throw new Error('not written');
    r.file.write(data);
  }

  async finish(owner: string, id: unknown): Promise<string> {
    const r = this.get(owner, id);
    this.files.delete(id as number);
    const name = await r.file.finish();
    if (name === null) throw new Error('nothing was recorded');
    return name;
  }

  async leave(owner: string): Promise<void> {
    for (const [id, r] of [...this.files]) if (r.owner === owner) await this.finish(owner, id).catch(() => {});
  }
}
