import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { numberedFolder, numberedName } from './filenames.ts';

type Handle = fs.promises.FileHandle;
const { lstat, mkdir, open, rename, rm, rmdir, stat } = fs.promises;

const MAX_COPIES = 1000;
const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code;

/** Asks Windows where a path really ends. RAM disks without a volume name cannot tell; there every link is read instead. */
async function realpath(p: string): Promise<string> {
  try {
    return await fs.promises.realpath(p);
  } catch (e) {
    if (codeOf(e) === 'ENOENT') throw e;
    return new Promise((resolve, reject) => fs.realpath(p, (err, real) => (err ? reject(err) : resolve(real))));
  }
}

/**
 * A folder that files from the other side go into, and never out of. No junction or symbolic link below it is followed.
 * Looking first and opening later leaves a gap in which a folder can be swapped for a link, so a file counts only after
 * Windows has said where the opened file really is. From then on nothing above it can be swapped: Windows neither renames
 * a folder with an open file in it, nor turns one that is not empty into a junction.
 *
 * Names given to these methods have been made safe with `safeParts` before.
 */
export class SafeFolder {
  private constructor(readonly path: string, private readonly inside: string) {}

  /** The folder itself was chosen by the user, and may well be reached through a link. */
  static async at(dir: string): Promise<SafeFolder> {
    if (!(await stat(dir)).isDirectory()) throw fail('ENOTDIR', 'not a folder');
    const real = await realpath(dir);
    return new SafeFolder(dir, `${real.replace(/\\+$/, '')}\\`.toLowerCase());
  }

  /** The folder below this one, made where it is missing. */
  async folder(parts: readonly string[]): Promise<string> {
    let dir = this.path;
    let made = false;
    for (const p of parts) {
      dir = path.join(dir, p);
      try {
        await mkdir(dir);
        made = true;
      } catch (e) {
        if (codeOf(e) !== 'EEXIST') throw e;
        // Links are recognised before anything is made behind them.
        const s = await lstat(dir);
        if (s.isSymbolicLink()) throw fail('EACCES', 'a link');
        if (!s.isDirectory()) throw e;
        made = false;
      }
    }
    try {
      if (parts.length > 0) await this.check(dir);
      return dir;
    } catch (e) {
      if (made) await rmdir(dir).catch(() => {});
      throw e;
    }
  }

  /** A folder that was not there before; resolves to its name. */
  async newFolder(name: string): Promise<string> {
    for (let n = 0; n < MAX_COPIES; n++) {
      const free = numberedFolder(name, n);
      try {
        await mkdir(path.join(this.path, free));
        return free;
      } catch (e) {
        if (codeOf(e) !== 'EEXIST') throw e;
      }
    }
    throw fail('EEXIST', 'no free name');
  }

  /** An empty file for data on its way, beside the place where it will be. */
  async part(parts: readonly string[], name: string): Promise<{ handle: Handle; path: string }> {
    const file = path.join(await this.folder(parts), `${name}.${randomBytes(4).toString('hex')}.part`);
    const handle = await open(file, 'wx');
    try {
      await this.check(file, handle);
      return { handle, path: file };
    } catch (e) {
      await rm(file, { force: true }).catch(() => {});
      await handle.close();
      throw e;
    }
  }

  /** The same part again, after it was closed. */
  async again(file: string): Promise<Handle> {
    if ((await lstat(file)).isSymbolicLink()) throw fail('EACCES', 'a link');
    const handle = await open(file, 'r+');
    try {
      await this.check(file, handle);
      return handle;
    } catch (e) {
      await handle.close();
      throw e;
    }
  }

  /** Gives a finished part its name, or a free one like it. The part is still open, which holds its folder in place. */
  async settle(handle: Handle, part: string, name: string): Promise<string> {
    try {
      for (let n = 0; n < MAX_COPIES; n++) {
        const target = path.join(path.dirname(part), numberedName(name, n));
        // Also there: a link that leads nowhere, through which open() would create its target.
        if (await lstat(target).then(() => true, (e) => codeOf(e) !== 'ENOENT')) continue;
        try {
          // rename() replaces what is there, so the name is taken first.
          await (await open(target, 'wx')).close();
        } catch (e) {
          if (codeOf(e) === 'EEXIST') continue;
          throw e;
        }
        try {
          await rename(part, target);
        } catch (e) {
          await rm(target, { force: true });
          throw e;
        }
        return target;
      }
      throw fail('EEXIST', 'no free name');
    } finally {
      await handle.close();
    }
  }

  private async check(file: string, handle?: Handle): Promise<void> {
    const real = await realpath(file);
    if (!`${real}\\`.toLowerCase().startsWith(this.inside)) throw fail('EACCES', 'outside of the folder');
    if (!handle) return;
    const [a, b] = await Promise.all([handle.stat({ bigint: true }), lstat(real, { bigint: true })]);
    // A second name of the same file would lead out of the folder as well.
    if (a.ino !== b.ino || a.dev !== b.dev || a.nlink !== 1n) throw fail('EACCES', 'swapped');
  }
}
