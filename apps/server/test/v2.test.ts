import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION, randomToken } from '@jrydesk/protocol';
import { Conn, start, tempDir } from './helpers.ts';

const hello = (extra: object = {}) => ({ t: 'host:register', v: PROTOCOL_VERSION, hostSecret: randomToken(32), name: 'PC', ...extra });

describe('server key', () => {
  const serverKey = 'correct-horse-battery';
  it('admits only hosts that know it, and tells the others why', async () => {
    const { port } = await start({ serverKey });
    for (const extra of [{}, { serverKey: 'wrong' }, { serverKey: `${serverKey}x` }]) {
      const c = await Conn.open(port);
      c.send(hello(extra));
      expect((await c.expect('error')).code).toBe('server-key');
    }
    const ok = await Conn.open(port);
    ok.send(hello({ serverKey }));
    const { hostId } = await ok.expect('host:registered');
    const phone = await Conn.open(port);
    phone.send({ t: 'client:connect', v: PROTOCOL_VERSION, hostId });
    await phone.expect('client:connected');
  });
  it('is not asked of a host that is known, but its id alone does not help', async () => {
    const dataDir = await tempDir();
    const secret = randomToken(32);
    const first = await start({ serverKey, dataDir });
    const pc = await Conn.open(first.port);
    pc.send(hello({ serverKey, hostSecret: secret }));
    const { hostId } = await pc.expect('host:registered');
    await first.close();
    // The key has leaked and was replaced: whoever has joined does not notice, whoever has the old key stays out.
    const { port } = await start({ serverKey: 'another-one-0123456789', dataDir });
    const again = await Conn.open(port);
    again.send(hello({ hostId, hostSecret: secret }));
    expect((await again.expect('host:registered')).hostId).toBe(hostId);
    for (const extra of [{ hostId }, { hostSecret: secret }, { hostId: '999999999', hostSecret: secret }, { hostId, serverKey }]) {
      const thief = await Conn.open(port);
      thief.send(hello(extra));
      expect((await thief.expect('error')).code).toBe('server-key');
    }
  });
  it('lets one computer join with a code, once and not for long', async () => {
    const { port } = await start({ serverKey });
    const tries = async (code: string) => {
      const c = await Conn.open(port);
      c.send(hello({ serverKey: code }));
      const m = await c.next();
      return m.t === 'error' ? m.code : m.t;
    };
    const pc = await Conn.open(port);
    pc.send(hello({ serverKey }));
    await pc.expect('host:registered');
    const invite = async () => {
      pc.send({ t: 'host:invite' });
      return pc.expect('host:invited');
    };
    const { code, expiresInMs } = await invite();
    expect(code).toMatch(/^[A-HJ-KM-NP-Z2-9]{8}$/);
    expect(await tries('ABCD2345')).toBe('server-key');
    expect(await tries(` ${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`)).toBe('host:registered');
    expect(await tries(code)).toBe('server-key');
    // A new code ends the one before.
    const [old, late] = [await invite(), await invite()];
    expect(await tries(old.code)).toBe('server-key');
    const now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now + expiresInMs + 1);
    try {
      expect(await tries(late.code)).toBe('server-key');
    } finally {
      vi.restoreAllMocks();
    }
    // Only for those who are in, and not without end.
    for (let i = 0; i < 3; i++) await invite();
    pc.send({ t: 'host:invite' });
    expect((await pc.expect('error')).code).toBe('rate-limited');
    const stranger = await Conn.open(port);
    stranger.send({ t: 'host:invite' });
    expect((await stranger.expect('error')).code).toBe('bad-message');
  });
  it('is ignored by a server without one', async () => {
    const { port } = await start();
    const c = await Conn.open(port);
    c.send(hello({ serverKey }));
    await c.expect('host:registered');
  });
});

it('admits the controller window of the Windows app and nothing that resembles it', async () => {
  const { port } = await start();
  await Conn.open(port, { origin: 'jrydesk://app' });
  for (const origin of ['jrydesk://app.evil', 'jrydesk://other', 'https://app', 'null']) await expect(Conn.open(port, { origin })).rejects.toThrow('403');
});

describe('updates', () => {
  it('serves the folder and nothing around it', async () => {
    const dir = await tempDir();
    const updatesDir = join(dir, 'updates');
    await mkdir(updatesDir);
    await writeFile(join(updatesDir, 'latest.json'), '{}');
    await writeFile(join(updatesDir, 'JRYDesk-2.0.0.ipa'), 'ipa');
    await writeFile(join(updatesDir, 'JRYDesk-3.0.0-1.apk'), 'apk');
    await writeFile(join(dir, 'secret.txt'), 'no');
    const { port } = await start({ updatesDir });
    const get = (p: string) => fetch(`http://127.0.0.1:${port}${p}`);
    const json = await get('/updates/latest.json');
    expect([json.status, json.headers.get('content-type'), json.headers.get('cache-control')]).toEqual([200, 'application/json; charset=utf-8', 'no-cache']);
    const ipa = await get('/updates/JRYDesk-2.0.0.ipa');
    expect([await ipa.text(), ipa.headers.get('content-disposition')]).toEqual(['ipa', 'attachment']);
    const apk = await get('/updates/JRYDesk-3.0.0-1.apk');
    expect([await apk.text(), apk.headers.get('content-disposition'), apk.headers.get('content-type')]).toEqual(['apk', 'attachment', 'application/vnd.android.package-archive']);
    for (const p of ['/updates', '/updates/', '/updates/none.json', '/updates/..%2fsecret.txt', '/updates/%5c..%5csecret.txt', '/updates/.hidden']) expect((await get(p)).status).toBe(404);
  });
  it('answers 404 when there is none', async () => {
    const { port } = await start();
    expect((await fetch(`http://127.0.0.1:${port}/updates/latest.json`)).status).toBe(404);
  });
});

it('has no accounts by itself, and says so to those who ask', async () => {
  const { port } = await start();
  const ask = async (path: string) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`);
    return [r.status, await r.json()];
  };
  expect(await ask('/api/account/info')).toEqual([200, { signIn: false, limits: false, guests: true }]);
  expect(await ask('/api/account/me')).toEqual([404, { error: 'off' }]);
  expect((await fetch(`http://127.0.0.1:${port}/api/none`)).status).toBe(404);
});
