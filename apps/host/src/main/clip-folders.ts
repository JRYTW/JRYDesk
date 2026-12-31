import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const remove = (dir: string) => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});

/** Folders for what passes through a clipboard. They start empty with every start of the app; links in them are not followed. */
export class ClipFolders {
  private readonly ready: Promise<void>;

  constructor(private readonly root: string) {
    this.ready = remove(root);
  }

  async make(): Promise<string> {
    await this.ready;
    const dir = path.join(this.root, randomBytes(12).toString('hex'));
    await fs.promises.mkdir(dir, { recursive: true });
    return dir;
  }

  remove(dir: string): Promise<void> {
    return dir && path.dirname(dir) === this.root ? remove(dir) : Promise.resolve();
  }
}
