import fs from 'node:fs';
import path from 'node:path';
import { t } from '@jrydesk/i18n';
import { isRelativePath, randomToken, type OfferItem } from '@jrydesk/protocol';
import { numberedName } from './filenames.ts';
import { walk } from './tree.ts';

/** The clipboard of this PC, so that tests never touch the real one. Everything rejects while another program holds it. */
export interface PcClipboard {
  /** Changes every time anything writes to it. */
  sequence(): number;
  /** Marked by a password manager: must not leave the PC. */
  isPrivate(): boolean;
  read(): Promise<string>;
  write(text: string): Promise<void>;
  /** Paths of files that were copied in Explorer; null when there is something else. */
  files(): Promise<string[] | null>;
  writeFiles(paths: readonly string[]): Promise<void>;
  /** A PNG. */
  image(): Promise<Uint8Array | null>;
  writeImage(png: Uint8Array): Promise<void>;
}

export interface CopiedItem extends OfferItem {
  path: string;
  modified: number;
}
export type Copied =
  | { kind: 'text'; text: string }
  | { kind: 'image' | 'files'; id: string; name: string; size: number; items: CopiedItem[] }
  /** More than can be offered. */
  | { kind: 'too-many' };

const imageName = () => `${t('圖片')}.png`;
/** Three screens of 8K. A small file can claim to be far larger, and would fill the memory when it is drawn. */
const MAX_PIXELS = 100_000_000;

/** Whether this is a PNG of a size that can be handled. The rest is up to the decoder. */
export function isPng(data: Uint8Array): boolean {
  if (data.byteLength < 33) return false;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (v.getUint32(0) !== 0x89504e47 || v.getUint32(4) !== 0x0d0a1a0a || v.getUint32(12) !== 0x49484452) return false;
  const [width, height] = [v.getUint32(16), v.getUint32(20)];
  return width > 0 && height > 0 && width * height <= MAX_PIXELS;
}

/**
 * What was copied last. Files win over text and text over a picture: a cell of a table comes with a picture of itself.
 * `folder` makes a place for a picture, which is kept as a file until something else is copied.
 */
export async function readCopied(io: PcClipboard, maxItems: number, folder: () => Promise<string>): Promise<Copied | null> {
  const files = await io.files();
  if (files) return copiedFiles(files, maxItems);
  const text = await io.read();
  if (text !== '') return { kind: 'text', text };
  const png = await io.image();
  if (!png || !isPng(png)) return null;
  const name = imageName();
  const file = path.join(await folder(), name);
  await fs.promises.writeFile(file, png);
  const { mtimeMs } = await fs.promises.stat(file);
  return { kind: 'image', id: randomToken(12), name, size: png.byteLength, items: [{ rel: name, size: png.byteLength, dir: false, path: file, modified: mtimeMs }] };
}

async function copiedFiles(paths: readonly string[], maxItems: number): Promise<Copied | null> {
  const items: CopiedItem[] = [];
  const taken = new Set<string>();
  for (const file of paths) {
    const s = await fs.promises.stat(file).catch(() => null);
    if (!s || !(s.isFile() || s.isDirectory())) continue;
    // Search results can hold files of the same name from different folders. A drive has only a letter.
    const name = path.basename(file) || t('磁碟 {letter}', { letter: file.slice(0, 1) });
    let rel = name;
    for (let n = 1; taken.has(rel.toLowerCase()); n++) rel = numberedName(name, n);
    if (!isRelativePath(rel)) continue;
    taken.add(rel.toLowerCase());
    items.push({ rel, size: s.isFile() ? s.size : 0, dir: s.isDirectory(), path: file, modified: s.mtimeMs });
    if (s.isDirectory()) {
      const inside = walk(file, { skipped: 0 }, maxItems + 1);
      try {
        for await (const e of inside) {
          if (items.length > maxItems) break;
          items.push({ rel: `${rel}/${e.rel}`, size: e.size, dir: e.dir, path: e.path, modified: e.modified });
        }
      } catch {
        // Not readable for this user, and so an empty folder for the other side.
      }
    }
    if (items.length > maxItems) return { kind: 'too-many' };
  }
  const top = items.filter((i) => !i.rel.includes('/'));
  if (top.length === 0) return null;
  return {
    kind: 'files', id: randomToken(12), name: top.length === 1 ? top[0]!.rel : t('{n} 個項目', { n: top.length }),
    size: items.reduce((n, i) => n + i.size, 0), items,
  };
}
