import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const seal = (s: string) => Buffer.from([...s].reverse().join(''));
vi.mock('electron', () => ({
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (s: string) => seal(s),
    decryptStringAsync: async (b: Buffer) => ({ result: seal(b.toString()).toString() }),
  },
}));
const built = vi.hoisted(() => ({ ticket: '' }));
vi.mock('../src/shared/config.ts', () => ({ renamed: (text: string) => text.replaceAll('https://former.example', 'https://desk.example'), config: { serverUrl: 'https://desk.example', updateKey: '', updatesFolder: '' }, get joinTicket() { return built.ticket; } }));
const { Settings } = await import('../src/main/settings.ts');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jrydesk-settings-'));
const start = async (stored?: object) => {
  if (stored) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(stored));
  const s = new Settings(dir);
  await s.init();
  return s;
};
afterEach(() => fs.rmSync(path.join(dir, 'settings.json'), { force: true }));

it('uses the built-in server, has no key for it, and drops the one that older versions kept', async () => {
  const s = await start({ keptKey: seal('shared-by-everyone').toString('base64') });
  expect([s.get('mode'), s.get('serverUrl')]).toEqual(['internet', 'https://desk.example']);
  expect([s.hasServerKey('https://desk.example'), await s.serverKey('https://desk.example')]).toEqual([false, null]);
  expect(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).not.toContain('keptKey');
});

it('shows the ticket of the installer to the built-in server only, and never as a key that was typed in', async () => {
  built.ticket = 'ticket';
  try {
    const s = await start();
    expect(await s.serverKey('https://desk.example')).toBe('ticket');
    expect(await s.serverKey('https://other.example')).toBeNull();
    expect(s.hasServerKey('https://desk.example')).toBe(false);
    await s.saveServerKey('https://desk.example', 'typed');
    expect(await s.serverKey('https://desk.example')).toBe('typed');
  } finally {
    built.ticket = '';
  }
});

it('moves settings of a version without a server, but keeps a choice made since', async () => {
  let s = await start({ mode: 'lan', serverUrl: '' });
  expect([s.get('mode'), s.get('serverUrl')]).toEqual(['internet', 'https://desk.example']);
  await s.set({ mode: 'lan' });
  s = await start();
  expect(s.get('mode')).toBe('lan');
});

it('keeps a key that was typed in for its own server only', async () => {
  const s = await start({ mode: 'internet', serverUrl: 'https://other.example' });
  expect(s.get('serverUrl')).toBe('https://other.example');
  expect(s.hasServerKey('https://other.example')).toBe(false);
  expect(await s.serverKey('https://other.example')).toBeNull();
  await s.saveServerKey('https://desk.example', 'typed');
  expect(await s.serverKey('https://desk.example')).toBe('typed');
  expect(await s.serverKey('https://other.example')).toBeNull();
});

it('keeps the account of each server encrypted, and the plan for the time without the internet', async () => {
  const origin = 'https://desk.example';
  const pass = 'P'.repeat(43);
  const plan = { plan: 'paid' as const, limits: true, badgeKey: 'k'.repeat(43), signedIn: false };
  const s = await start();
  await s.saveAccount(origin, { pass, me: null });
  await s.savePlan(origin, plan);
  const file = fs.readFileSync(path.join(dir, 'settings.json'), 'utf8');
  expect(file).not.toContain(pass);
  const again = new Settings(dir);
  await again.init();
  expect([await again.account(origin), await again.account('https://other.example'), again.plan(origin), again.plan('https://other.example')]).toEqual([{ pass, me: null }, null, plan, null]);
  await again.saveAccount(origin, null);
  await again.savePlan(origin, null);
  expect([await again.account(origin), again.plan(origin)]).toEqual([null, null]);
});

it('reads a look and the use of the graphics card, whatever stands there', async () => {
  const s = await start({ look: { theme: 'dark', size: 999, language: 'ja' }, hardware: 'yes', plans: { x: 1 }, listed: [1, 'a'] });
  expect(s.get('look')).toMatchObject({ theme: 'dark', size: 100, language: 'ja', palette: 'ember' });
  expect([s.get('hardware'), s.plan('x'), s.get('listed')]).toEqual(['auto', null, ['a']]);
});

it('goes on with the account, the identity and the plan when the server has a new name', async () => {
  const s = await start();
  await s.saveAccount('https://desk.example', { pass: 'p'.repeat(43), me: { account: null, licence: null, plan: 'free', owner: false, badge: '', book: null } } as never);
  const file = path.join(dir, 'settings.json');
  await s.set({ mode: 'internet' });
  const hostSecret = 'h'.repeat(43);
  await s.saveIdentity('https://desk.example', { hostId: '123456789', hostSecret });
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('https://desk.example', 'https://former.example'));
  const next = new Settings(dir);
  await next.init();
  expect([next.get('serverUrl'), (await next.identity('https://desk.example')).hostSecret]).toEqual(['https://desk.example', hostSecret]);
  expect(fs.readFileSync(file, 'utf8')).not.toContain('former.example');
});

it('keeps the news folded for who had hidden them', async () => {
  const s = await start({ newsHidden: true });
  expect(s.get('newsFolded')).toBe(true);
  await s.set({ newsFolded: false });
  expect((await start()).get('newsFolded')).toBe(false);
});

it('saves once the program that was reading the file is done', async () => {
  const s = await start();
  const rename = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error(), { code: 'EPERM' })).mockRejectedValueOnce(Object.assign(new Error(), { code: 'EBUSY' }));
  await s.set({ newsFolded: true });
  rename.mockRestore();
  expect((await start()).get('newsFolded')).toBe(true);
});
