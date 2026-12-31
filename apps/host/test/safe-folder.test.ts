import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isRelativePath } from '@jrydesk/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { safeParts } from '../src/main/filenames.ts';
import { SafeFolder } from '../src/main/safe-folder.ts';

let dir: string;
let root: string;
let outside: string;
let safe: SafeFolder;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jrydesk-safe-'));
  root = path.join(dir, 'root');
  outside = path.join(dir, 'root-of-others');
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  safe = await SafeFolder.at(root);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Every file and folder below, without following links. */
const all = (d: string): string[] => fs.readdirSync(d, { recursive: true, withFileTypes: true }).map((e) => path.relative(d, path.join(e.parentPath, e.name))).sort();
const put = async (rel: string, text = 'x') => {
  const parts = safeParts(rel);
  const name = parts.pop()!;
  const part = await safe.part(parts, name);
  await part.handle.write(text);
  return path.relative(root, await safe.settle(part.handle, part.path, name));
};
const canLink = (() => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'jrydesk-link-'));
  try {
    fs.symlinkSync('nowhere', path.join(d, 'l'), 'file');
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
})();

describe('names from the other side', () => {
  it('that lead out of the folder never pass the protocol', () => {
    for (const bad of ['../x', 'a/../../x', 'a/..', '..', '.', './x', '/x', 'a//b', 'a/', 'C:/x', 'C:x', 'a\\b', '..\\x', 'a/b:stream', 'x::$DATA', 'a\0b', 'a\nb', '', '//server/share/x', '\\\\?\\C:\\x']) {
      expect(isRelativePath(bad), bad).toBe(false);
    }
  });

  it('stay inside even when the protocol is not asked', async () => {
    const hostile = [
      '../../x', '..\\..\\x', 'a/../../../x', 'C:\\x', 'C:/x', '/x', '//server/share/x', '\\\\server\\share\\x', '\\\\?\\C:\\x', '\\\\.\\pipe\\x', 'x:stream', 'x::$DATA', 'x:stream:$DATA',
      'CON', 'con.txt', 'NUL', 'nul .txt', 'COM1', 'com¹.log', 'LPT9.a.b', 'CONIN$', 'PRN/AUX/x', '...', '. .', ' ', 'x.', 'x. . .', 'dir./x', 'dir /x', 'a\u202egpj.exe', '%TEMP%/x', '~/x', 'x\0y', `${'長'.repeat(400)}/x`,
    ];
    for (const rel of hostile) await put(rel);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.readdirSync(dir).sort()).toEqual(['root', 'root-of-others']);
    // Nothing went to a device or a stream, so all of them are there as files.
    expect(fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())).toHaveLength(hostile.length);
    expect(all(root).some((n) => /[. ]$/.test(n) || /(^|\\)(con|nul|prn|aux|com[1¹]|lpt9)(\.|\\|$)/i.test(n))).toBe(false);
  });

  it('that differ only in case or in what was cleaned meet in one folder, and no file replaces another', async () => {
    expect([await put('Fotos/a.txt', '1'), await put('fotos/A.TXT', '2'), await put('FOTOS./a?.txt', '3'), await put('fotos/a*.txt', '4')])
      .toEqual(['Fotos\\a.txt', 'fotos\\A (1).TXT', 'FOTOS\\a_.txt', 'fotos\\a_ (1).txt']);
    expect(fs.readdirSync(root)).toEqual(['Fotos']);
    expect(['a.txt', 'A (1).TXT', 'a_.txt', 'a_ (1).txt'].map((n) => fs.readFileSync(path.join(root, 'Fotos', n), 'utf8'))).toEqual(['1', '2', '3', '4']);
  });

  it('may not use a file as a folder', async () => {
    await put('a', 'file');
    await expect(put('A/b')).rejects.toMatchObject({ code: 'EEXIST' });
    expect(fs.readFileSync(path.join(root, 'a'), 'utf8')).toBe('file');
  });
});

describe('links inside the folder', () => {
  it('are not followed, whether they lead out or to another place inside', async () => {
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'theirs');
    fs.mkdirSync(path.join(root, 'real'));
    fs.symlinkSync(outside, path.join(root, 'out'), 'junction');
    fs.symlinkSync(path.join(root, 'real'), path.join(root, 'in'), 'junction');
    fs.symlinkSync(path.join(dir, 'missing'), path.join(root, 'broken'), 'junction');
    for (const rel of ['out/x', 'OUT/x', 'out/deep/er/x', 'in/x', 'broken/x']) await expect(put(rel), rel).rejects.toMatchObject({ code: 'EACCES' });
    await expect(safe.folder(['out', 'new'])).rejects.toMatchObject({ code: 'EACCES' });
    expect(fs.readdirSync(outside)).toEqual(['secret.txt']);
    expect(fs.readdirSync(path.join(root, 'real'))).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'missing'))).toBe(false);
    // A link that has the name of the file is left alone too.
    expect(await put('out')).toBe('out (1)');
  });

  it('do not matter above the folder: the user chose the way to it', async () => {
    fs.symlinkSync(root, path.join(dir, 'shortcut'), 'junction');
    safe = await SafeFolder.at(path.join(dir, 'shortcut'));
    const part = await safe.part(['a'], 'b');
    await safe.settle(part.handle, part.path, 'b');
    expect(all(root)).toEqual(['a', 'a\\b']);
  });

  it.skipIf(!canLink)('are not written through when they stand for a file', async () => {
    fs.writeFileSync(path.join(outside, 'theirs'), 'theirs');
    fs.symlinkSync(path.join(outside, 'theirs'), path.join(root, 'a'), 'file');
    fs.symlinkSync(path.join(outside, 'created'), path.join(root, 'b'), 'file');
    expect([await put('a'), await put('b')]).toEqual(['a (1)', 'b (1)']);
    await expect(safe.again(path.join(root, 'a'))).rejects.toMatchObject({ code: 'EACCES' });
    expect(fs.readdirSync(outside)).toEqual(['theirs']);
    expect(fs.readFileSync(path.join(outside, 'theirs'), 'utf8')).toBe('theirs');
  });
});

describe('races', () => {
  /** Runs `swap` in the gap between looking at the folder and opening the file in it. */
  const inTheGap = async (swap: () => void) => {
    const real = fs.promises.open.bind(fs.promises);
    vi.spyOn(fs.promises, 'open').mockImplementationOnce(async (...a: Parameters<typeof real>) => {
      swap();
      return real(...a);
    });
    // The module takes its functions from fs.promises when it loads; loaded again, it takes the one above.
    vi.resetModules();
    return (await import('../src/main/safe-folder.ts')).SafeFolder.at(root);
  };

  it('a folder swapped for a junction before the file is opened gets nothing', async () => {
    fs.mkdirSync(path.join(root, 'a'));
    const folder = await inTheGap(() => {
      fs.rmdirSync(path.join(root, 'a'));
      fs.symlinkSync(outside, path.join(root, 'a'), 'junction');
    });
    await expect(folder.part(['a'], 'x')).rejects.toMatchObject({ code: 'EACCES' });
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('nor when the folder above it is swapped', async () => {
    fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
    fs.mkdirSync(path.join(outside, 'b'));
    const folder = await inTheGap(() => {
      fs.renameSync(path.join(root, 'a'), path.join(root, 'old'));
      fs.symlinkSync(outside, path.join(root, 'a'), 'junction');
    });
    await expect(folder.part(['a', 'b'], 'x')).rejects.toMatchObject({ code: 'EACCES' });
    expect(all(outside)).toEqual(['b']);
  });

  it('while a part is open, Windows lets nobody swap a folder above it', async () => {
    const part = await safe.part(['a', 'b'], 'x');
    for (const p of [['a'], ['a', 'b']]) expect(() => fs.renameSync(path.join(root, ...p), path.join(root, 'moved'))).toThrow(/EPERM|EBUSY|EACCES/);
    expect(() => fs.rmdirSync(path.join(root, 'a', 'b'))).toThrow(/ENOTEMPTY|EPERM/);
    expect(await safe.settle(part.handle, part.path, 'x')).toBe(path.join(root, 'a', 'b', 'x'));
  });

  it('a part that was replaced by another name of a file elsewhere is not written to', async () => {
    const part = await safe.part([], 'x');
    await part.handle.close();
    fs.writeFileSync(path.join(outside, 'theirs'), 'theirs');
    fs.rmSync(part.path);
    fs.linkSync(path.join(outside, 'theirs'), part.path);
    await expect(safe.again(part.path)).rejects.toMatchObject({ code: 'EACCES' });
    fs.rmSync(part.path);
    await expect(safe.again(part.path)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
