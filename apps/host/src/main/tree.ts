import fs from 'node:fs';
import path from 'node:path';
import { isRelativePath, MAX_TREE_ENTRIES, type TreeEntry } from '@jrydesk/protocol';

const AT_ONCE = 32;
const MAX_PATH = 4096;

export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

export interface Found extends TreeEntry { modified: number }

/**
 * Everything below a folder, every folder before what is in it. Links are not followed. `count.skipped` counts what is
 * missing: links, what cannot be read, and what was met beyond the limit; folders beyond it are not looked into.
 */
export async function* walk(root: string, count: { skipped: number }, limit = MAX_TREE_ENTRIES): AsyncGenerator<Found> {
  let left = limit;
  // The folder itself was asked for, so it may be a link, and failing to read it is an error.
  const waiting: { rel: string; path: string }[] = [{ rel: '', path: root }];
  for (let dir = waiting.pop(); dir; dir = waiting.pop()) {
    let names: string[];
    try {
      names = await fs.promises.readdir(dir.path);
    } catch (e) {
      if (dir.rel === '') throw e;
      count.skipped++;
      continue;
    }
    count.skipped += Math.max(0, names.length - left);
    const { rel, path: at } = dir;
    const entries = await mapLimit(names.slice(0, left), AT_ONCE, async (name): Promise<Found | null> => {
      const e = { rel: rel ? `${rel}/${name}` : name, path: path.join(at, name) };
      if (!isRelativePath(e.rel) || e.path.length > MAX_PATH) return null;
      const s = await fs.promises.lstat(e.path).catch(() => null);
      return s && (s.isFile() || s.isDirectory()) ? { ...e, size: s.isFile() ? s.size : 0, dir: s.isDirectory(), modified: s.mtimeMs } : null;
    });
    const below: typeof waiting = [];
    for (const e of entries) {
      if (!e) count.skipped++;
      else {
        left--;
        if (e.dir) below.push({ rel: e.rel, path: e.path });
        yield e;
      }
    }
    waiting.push(...below.reverse());
  }
}
