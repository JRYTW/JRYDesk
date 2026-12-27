import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeChunk, encodeChunk, FILE_CHUNK_BYTES, parseFileFromHost, type FileFromHost } from '@jrydesk/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeHostPath, numberedName, sanitizeFileName } from '../src/main/filenames.ts';
import { FileService, fitListing, MAX_LISTING_BYTES, MAX_TRANSFERS } from '../src/main/files.ts';
import { UploadStore } from '../src/main/upload-store.ts';

describe('file names', () => {
  it.each([
    ['photo.jpg', 'photo.jpg'], ['../../evil.exe', 'evil.exe'], ['C:\\Windows\\x.dll', 'x.dll'], ['a:b?.txt', 'a_b_.txt'],
    ['CON', '_CON'], ['nul.txt', '_nul.txt'], ['com1.tar.gz', '_com1.tar.gz'], ['console.log', 'console.log'],
    ['name. . ', 'name'], ['..', '未命名'], ['', '未命名'], ['a/', '未命名'], ['照片 1.png', '照片 1.png'],
    ['line\nbreak\0.txt', 'line_break_.txt'], ['photo\u202egpj.exe', 'photogpj.exe'],
  ])('%j → %j', (input, expected) => expect(sanitizeFileName(input)).toBe(expected));

  it('shortens long names but keeps the extension', () => {
    const n = sanitizeFileName(`${'長'.repeat(500)}.jpeg`);
    expect(n.length).toBeLessThanOrEqual(200);
    expect(n.endsWith('.jpeg')).toBe(true);
  });

  it('numbers duplicates before the extension', () => {
    expect([numberedName('a.txt', 0), numberedName('a.txt', 2), numberedName('noext', 1)]).toEqual(['a.txt', 'a (2).txt', 'noext (1)']);
  });

  it('accepts only plain drive paths', () => {
    expect(normalizeHostPath('C:/Users/../Windows')).toBe('C:\\Windows');
    for (const p of ['\\\\server\\share', '\\\\.\\C:', '\\\\?\\C:\\x', 'relative', 'C:', 'C:x', '/etc', 'C:\\a.txt:stream', 'C:\\dir\\CON', 'C:\\a\0b']) {
      expect(normalizeHostPath(p), p).toBeNull();
    }
  });
});

describe('transfers', () => {
  let dir: string;
  let sent: FileFromHost[];
  let chunks: Map<number, Buffer[]>;
  let svc: FileService;
  let gate: Promise<void> | null;
  let concurrent = 0;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jrydesk-files-'));
    sent = [];
    chunks = new Map();
    gate = null;
    svc = new FileService({
      send: async (d) => {
        if (typeof d === 'string') {
          const m = parseFileFromHost(d);
          if (!m) throw new Error(`invalid message ${d.slice(0, 80)}`);
          sent.push(m);
          return;
        }
        concurrent++;
        const c = decodeChunk(d)!;
        chunks.set(c.id, [...(chunks.get(c.id) ?? []), Buffer.from(c.data)]);
        await gate;
      },
      roots: async () => [{ name: 'C:', path: 'C:\\', kind: 'drive', size: 1, modified: 0 }],
      uploadDir: () => path.join(dir, 'JRYDesk'),
      store: new UploadStore(null), deviceId: 'phone', resume: false, clipFolder: async () => dir, offered: () => null,
    });
  });
  afterEach(async () => {
    await svc.abortAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const last = () => sent.at(-1)!;
  const until = (ok: () => boolean) => vi.waitFor(() => expect(ok()).toBe(true), { timeout: 5000, interval: 5 });
  const upload = async (id: number, name: string, body: Buffer, size = body.length, to?: string) => {
    await svc.handle({ t: 'upload', id, name, size, ...(to ? { dir: to } : {}) });
    if (last().t !== 'upload-ready') return;
    for (let i = 0; i < body.length; i += FILE_CHUNK_BYTES) svc.chunk(encodeChunk(id, body.subarray(i, i + FILE_CHUNK_BYTES)));
    await svc.handle({ t: 'upload-end', id });
  };

  it('uploads, never overwrites, and downloads the same bytes', async () => {
    const body = Buffer.alloc(FILE_CHUNK_BYTES * 5 + 123, 0).map((_, i) => (i * 31) & 255) as Buffer;
    await upload(1, '../a.bin', body);
    await upload(2, 'a.bin', body);
    expect(sent.filter((m) => m.t === 'upload-done').map((m) => m.t === 'upload-done' && path.basename(m.path))).toEqual(['a.bin', 'a (1).bin']);
    expect(fs.readdirSync(path.join(dir, 'JRYDesk')).sort()).toEqual(['a (1).bin', 'a.bin']);
    await svc.handle({ t: 'download', id: 3, path: path.join(dir, 'JRYDesk', 'a (1).bin') });
    expect(sent.at(-2)).toEqual({ t: 'file-start', id: 3, name: 'a (1).bin', size: body.length });
    expect(last()).toEqual({ t: 'file-end', id: 3 });
    expect(Buffer.concat(chunks.get(3)!).equals(body)).toBe(true);
    expect(svc.active).toBe(0);
  });

  it('handles empty files', async () => {
    await upload(1, 'empty.txt', Buffer.alloc(0));
    expect(last()).toMatchObject({ t: 'upload-done' });
    await svc.handle({ t: 'download', id: 2, path: path.join(dir, 'JRYDesk', 'empty.txt') });
    expect(last()).toEqual({ t: 'file-end', id: 2 });
  });

  it('rejects wrong sizes and leaves nothing behind', async () => {
    await upload(1, 'short.bin', Buffer.alloc(10), 11);
    expect(last()).toEqual({ t: 'file-error', id: 1, code: 'io' });
    await upload(2, 'long.bin', Buffer.alloc(12), 11);
    await until(() => svc.active === 0);
    expect(last()).toEqual({ t: 'file-error', id: 2, code: 'io' });
    await upload(3, 'huge.bin', Buffer.alloc(0), Number.MAX_SAFE_INTEGER);
    expect(last()).toEqual({ t: 'file-error', id: 3, code: 'too-large' });
    expect(fs.readdirSync(path.join(dir, 'JRYDesk'))).toEqual([]);
  });

  it('removes .part files on cancel and on disconnect', async () => {
    for (const id of [1, 2]) {
      await svc.handle({ t: 'upload', id, name: `f${id}`, size: 100 });
      svc.chunk(encodeChunk(id, Buffer.alloc(50)));
    }
    const up = path.join(dir, 'JRYDesk');
    expect(fs.readdirSync(up).filter((n) => n.endsWith('.part')).length).toBe(2);
    await svc.handle({ t: 'file-cancel', id: 1 });
    expect(fs.readdirSync(up).length).toBe(1);
    await svc.abortAll('denied');
    expect(fs.readdirSync(up)).toEqual([]);
    expect(last()).toEqual({ t: 'file-error', id: 2, code: 'denied' });
  });

  it('waits for the receiver instead of reading ahead, and stops when cancelled', async () => {
    const file = path.join(dir, 'big.bin');
    fs.writeFileSync(file, Buffer.alloc(FILE_CHUNK_BYTES * 50));
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    concurrent = 0;
    const job = svc.handle({ t: 'download', id: 9, path: file });
    await until(() => concurrent === 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(concurrent).toBe(1);
    await svc.handle({ t: 'file-cancel', id: 9 });
    open();
    await job;
    expect(chunks.get(9)!.length).toBe(1);
    expect(last().t).toBe('file-start');
  });

  it('holds no more than 64 MiB that the disk has not taken, however many files they belong to', async () => {
    const size = 20 * 1024 * 1024;
    const piece = new Uint8Array(FILE_CHUNK_BYTES);
    for (const id of [1, 2, 3, 4]) await svc.handle({ t: 'upload', id, name: 'x', size });
    for (const id of [1, 2, 3, 4]) for (let at = 0; at < size; at += piece.length) svc.chunk(encodeChunk(id, piece));
    for (const id of [1, 2, 3]) await svc.handle({ t: 'upload-end', id });
    const ends = () => sent.filter((m) => m.t === 'upload-done' || m.t === 'file-error').map((m) => 'id' in m && `${m.t} ${m.id}`).sort();
    await until(() => ends().length === 4);
    expect(ends()).toEqual(['file-error 4', 'upload-done 1', 'upload-done 2', 'upload-done 3']);
    await svc.handle({ t: 'upload', id: 5, name: 'y', size });
    for (let at = 0; at < size; at += piece.length) svc.chunk(encodeChunk(5, piece));
    await svc.handle({ t: 'upload-end', id: 5 });
    expect(last()).toMatchObject({ t: 'upload-done', id: 5 });
  });

  it('forgets what a broken upload had sent, so that others still go through', async () => {
    const piece = new Uint8Array(FILE_CHUNK_BYTES);
    const ids = Array.from({ length: MAX_TRANSFERS }, (_, i) => i);
    for (let bytes = 0; bytes <= 64 * 1024 * 1024; bytes += ids.length * piece.length) {
      sent.length = 0;
      await Promise.all(ids.map((id) => svc.handle({ t: 'upload', id, name: 'x', size: 1 })));
      for (const id of ids) svc.chunk(encodeChunk(id, piece));
      while (sent.filter((m) => m.t === 'file-error').length < ids.length) await new Promise((r) => setTimeout(r, 1));
    }
    await svc.handle({ t: 'upload', id: 2, name: 'y', size: 3 });
    svc.chunk(encodeChunk(2, new Uint8Array(3)));
    await svc.handle({ t: 'upload-end', id: 2 });
    expect(last()).toMatchObject({ t: 'upload-done', id: 2 });
  });

  it('limits simultaneous transfers and reports missing or forbidden files', async () => {
    for (let id = 0; id < MAX_TRANSFERS; id++) await svc.handle({ t: 'upload', id, name: 'x', size: 1 });
    await svc.handle({ t: 'upload', id: 99, name: 'x', size: 1 });
    expect(last()).toEqual({ t: 'file-error', id: 99, code: 'busy' });
    await svc.abortAll();
    await svc.handle({ t: 'download', id: 1, path: path.join(dir, 'none') });
    expect(last()).toEqual({ t: 'file-error', id: 1, code: 'not-found' });
    await svc.handle({ t: 'download', id: 1, path: dir });
    expect(last()).toEqual({ t: 'file-error', id: 1, code: 'not-found' });
    await svc.handle({ t: 'download', id: 1, path: '\\\\server\\share\\x' });
    expect(last()).toEqual({ t: 'file-error', id: 1, code: 'denied' });
    await svc.handle({ t: 'upload', id: 1, name: 'x', size: 1, dir: path.join(dir, 'none') });
    expect(last()).toEqual({ t: 'file-error', id: 1, code: 'not-found' });
  });

  it('lists folders first, and drives at the top', async () => {
    fs.mkdirSync(path.join(dir, 'zdir'));
    fs.writeFileSync(path.join(dir, 'a10.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'a9.txt'), 'xy');
    await svc.handle({ t: 'list', req: 7, path: dir });
    expect(last()).toMatchObject({ t: 'listing', req: 7, path: dir, parent: path.dirname(dir), entries: [{ name: 'zdir', kind: 'dir' }, { name: 'a9.txt', size: 2 }, { name: 'a10.txt' }] });
    await svc.handle({ t: 'list', req: 8, path: `${dir.slice(0, 2)}\\` });
    expect(last()).toMatchObject({ t: 'listing', parent: '' });
    await svc.handle({ t: 'list', req: 9, path: '' });
    expect(last()).toMatchObject({ t: 'listing', path: '', parent: null });
    await svc.handle({ t: 'list', req: 10, path: path.join(dir, 'nope') });
    expect(last()).toEqual({ t: 'list-error', req: 10, code: 'not-found' });
  });

  it('cuts a listing that would not fit in one message', () => {
    const entries = Array.from({ length: 5000 }, (_, i) => ({ name: `檔案"${i}`, path: `C:\\資料夾\\檔案"${i}`, kind: 'file' as const, size: i, modified: i }));
    const s = fitListing({ t: 'listing', req: 1, path: 'C:\\資料夾', parent: 'C:\\', entries, truncated: false });
    expect(Buffer.byteLength(s)).toBeLessThanOrEqual(MAX_LISTING_BYTES);
    const m = parseFileFromHost(s);
    expect(m?.t === 'listing' && m.entries.length).toBeGreaterThan(1000);
    expect(m).toMatchObject({ truncated: true });
  });
});
