import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 128 * 1024;

/** How connections went: codec, size, route, and whether there was a picture. For support; no names, addresses or contents. */
export class LinkLog {
  private readonly file: string;

  constructor(dir: string) {
    this.file = path.join(dir, 'connections.log');
  }

  add(session: string, text: string): void {
    const line = `${new Date().toISOString()} ${session.slice(0, 5)} ${text}\n`;
    void (async () => {
      const size = await fs.promises.stat(this.file).then((s) => s.size, () => 0);
      if (size > MAX_BYTES) await fs.promises.rename(this.file, `${this.file}.old`);
      await fs.promises.appendFile(this.file, line);
    })().catch(() => {});
  }
}
