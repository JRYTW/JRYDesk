import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UPDATE_FILE } from '@jrydesk/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const setup = Buffer.from('a setup');
const h = vi.hoisted(() => ({ dir: '', offered: '4.1.0', version: '4.0.0', downloads: 0, started: [] as string[][] }));
vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => h.version, getPath: () => h.dir },
  powerMonitor: { getSystemIdleTime: () => 0 }, shell: {}, safeStorage: {},
  net: {
    fetch: async (url: string) => {
      if (url.endsWith(UPDATE_FILE)) return new Response(envelope());
      h.downloads++;
      return new Response(setup);
    },
  },
}));
vi.mock('../src/main/env.ts', () => ({ env: { updateKey: null, updatesFolder: null } }));
vi.mock('../src/shared/config.ts', () => ({ config: { get updateKey() { return Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64'); }, updatesFolder: 'u'.repeat(32) } }));
vi.mock('node:child_process', () => ({
  spawn: (_file: string, args: string[]) => {
    h.started.push(args);
    const child = { once: (e: string, fn: () => void) => (e === 'spawn' && setTimeout(fn, 0), child), unref: () => {} };
    return child;
  },
}));
const { Updater } = await import('../src/main/updater.ts');

function envelope(): string {
  const file = { file: `JRYDesk-Setup-${h.offered}.exe`, size: setup.length, sha256: createHash('sha256').update(setup).digest('hex') };
  const payload = Buffer.from(JSON.stringify({ schema: 1, publishedAt: 1, windows: { version: h.offered, notes: ['x'], setup: file } }));
  return JSON.stringify({ payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64') });
}

let stored: Record<string, unknown>;
let [inUse, visible, quits] = [false, false, 0];
let forced = false;
let told = 0;
const make = () => new Updater({ get: (k: string) => stored[k], set: async (p: object) => void Object.assign(stored, p) } as never, {
  changed: () => {}, inUse: () => inUse, visible: () => visible, quit: () => quits++, forced: () => forced, tell: () => told++,
});
beforeEach(() => {
  h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jrydesk-updater-'));
  Object.assign(h, { offered: '4.1.0', downloads: 0, started: [] });
  stored = { mode: 'internet', serverUrl: 'https://desk.example', autoUpdate: true, updateTried: '', updateAsked: '' };
  [inUse, visible, quits] = [false, false, 0];
  forced = false;
  told = 0;
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(h.dir, { recursive: true, force: true });
});

it('asks about a version once, and then never again', async () => {
  const u = make();
  await u.check();
  expect(u.view()).toMatchObject({ state: 'ready', version: '4.1.0', ask: true });
  // Nobody has seen the window yet.
  expect(stored.updateAsked).toBe('');
  u.seen();
  expect([u.view().ask, stored.updateAsked]).toEqual([true, '4.1.0']);
  u.later();
  await u.check();
  expect(u.view()).toMatchObject({ state: 'ready', ask: false });
  const next = make();
  await next.check();
  expect(next.view()).toMatchObject({ state: 'ready', ask: false });
  h.offered = '4.2.0';
  await next.check();
  expect(next.view()).toMatchObject({ version: '4.2.0', ask: true });
  // Windows says so once for each version.
  expect(told).toBe(2);
});

it('asks again when somebody presses the button', async () => {
  stored.updateAsked = '4.1.0';
  const u = make();
  await u.check();
  expect(u.view()).toMatchObject({ state: 'ready', ask: false });
  await u.ask();
  expect(u.view()).toMatchObject({ state: 'ready', ask: true });
  u.later();
  await u.check();
  expect([u.view().ask, told]).toEqual([false, 0]);
});

it('is installed when the program is closed, once, and without starting it again', async () => {
  const u = make();
  await u.check();
  await u.installAtExit();
  await u.installAtExit();
  expect([h.started, stored.updateTried, quits]).toEqual([[['--updated', '/S']], '4.1.0', 0]);
  // It failed: the program is still the old one. People can try again themselves.
  const next = make();
  await next.check();
  await next.installAtExit();
  expect(h.started).toHaveLength(1);
  await next.install();
  expect([h.started[1], quits]).toEqual([['--updated', '/S', '--force-run'], 1]);
  await next.installAtExit();
  expect(h.started).toHaveLength(2);
});

it('is not installed at the end when people do not want that, or when the file was changed', async () => {
  stored.autoUpdate = false;
  const u = make();
  await u.check();
  await u.installAtExit();
  stored.autoUpdate = true;
  fs.writeFileSync(path.join(h.dir, 'updates', 'JRYDesk-Setup-4.1.0.exe'), 'a virus');
  await u.installAtExit();
  expect([h.started, u.view().state]).toEqual([[], 'error']);
});

it('is installed at the next start when it was there already and nobody needs the program', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
  const start = async () => {
    make().start();
    await vi.advanceTimersByTimeAsync(30_000);
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 200));
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
  };
  await start();
  expect([h.downloads, h.started]).toEqual([1, []]);
  [visible, inUse] = [true, false];
  await start();
  [visible, inUse] = [false, true];
  await start();
  expect(h.started).toEqual([]);
  [visible, inUse] = [false, false];
  await start();
  expect([h.downloads, h.started]).toEqual([1, [['--updated', '/S', '--force-run']]]);
});

it('cannot be put off when the server asks for it, but waits for the end of a connection', async () => {
  stored.autoUpdate = false;
  forced = true;
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
  const u = make();
  u.start();
  await u.check();
  u.seen();
  u.later();
  expect(u.view()).toMatchObject({ forced: true, ask: true });
  [visible, inUse] = [true, true];
  await vi.advanceTimersByTimeAsync(60_000);
  // The look that belongs to the start goes on in real time.
  await vi.waitFor(() => expect(u.view().state).toBe('ready'));
  expect(h.started).toEqual([]);
  inUse = false;
  await vi.advanceTimersByTimeAsync(60_000);
  vi.useRealTimers();
  await vi.waitFor(() => expect(h.started).toEqual([['--updated', '/S', '--force-run']]));
});
