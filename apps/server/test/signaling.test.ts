import { createHmac } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_SIGNAL_BYTES, randomToken } from '@jrydesk/protocol';
import { startServer } from '../src/server.ts';
import { Conn, client, connectMsg, host, registerMsg, start, tempDir } from './helpers.ts';

afterEach(() => void vi.useRealTimers());

describe('registration', () => {
  it('allocates a nine-digit id and keeps it across reconnects and restarts', async () => {
    const dataDir = await tempDir();
    const first = await start({ dataDir });
    const a = await host(first.port);
    expect(a.hostId).toMatch(/^[1-9]\d{8}$/);
    a.conn.ws.close();
    await a.conn.closed;
    expect((await host(first.port, a.secret, a.hostId)).hostId).toBe(a.hostId);
    await first.close();

    const saved = await readFile(join(dataDir, 'hosts.json'), 'utf8');
    expect(saved).toContain(a.hostId);
    expect(saved).not.toContain(a.secret);

    const second = await start({ dataDir });
    expect((await host(second.port, a.secret, a.hostId)).hostId).toBe(a.hostId);
    const thief = await Conn.open(second.port);
    thief.send(registerMsg(randomToken(), a.hostId));
    expect(await thief.next()).toEqual({ t: 'error', code: 'bad-secret' });
  });

  it('lets a socket ask for a new id after bad-secret, without disturbing the owner', async () => {
    const { port } = await start();
    const owner = await host(port);
    const other = await Conn.open(port);
    other.send(registerMsg(randomToken(), owner.hostId));
    expect((await other.expect('error')).code).toBe('bad-secret');
    other.send(registerMsg(randomToken()));
    expect((await other.expect('host:registered')).hostId).not.toBe(owner.hostId);
    await client(port, owner);
  });

  it('grants an unknown id as asked, then protects it', async () => {
    const { port } = await start();
    expect((await host(port, randomToken(), '123456789')).hostId).toBe('123456789');
    const thief = await Conn.open(port);
    thief.send(registerMsg(randomToken(), '123456789'));
    expect((await thief.expect('error')).code).toBe('bad-secret');
  });

  it('replaces the previous socket and ends its sessions', async () => {
    const { port } = await start();
    const old = await host(port);
    const c = await client(port, old);
    const fresh = await host(port, old.secret, old.hostId);
    expect(await c.conn.next()).toEqual({ t: 'session:end', sessionId: c.sessionId, reason: 'host-left' });
    expect(await old.conn.closed).toBe(4001);
    await client(port, fresh);
  });

  it('starts with an empty registry, keeping a copy, when the file is corrupt', async () => {
    const dataDir = await tempDir();
    await writeFile(join(dataDir, 'hosts.json'), '{oops');
    const { port } = await start({ dataDir });
    await host(port);
    expect((await readdir(dataDir)).some((f) => f.startsWith('hosts.json.corrupt-'))).toBe(true);
  });

  it('rejects other protocol versions', async () => {
    const { port } = await start();
    const c = await Conn.open(port);
    c.send({ ...registerMsg(randomToken()), v: 99 });
    expect((await c.expect('error')).code).toBe('bad-version');
  });
});

describe('sessions', () => {
  it('answers the same for offline and unknown hosts', async () => {
    const { port } = await start();
    const h = await host(port);
    h.conn.ws.close();
    await h.conn.closed;
    const c = await Conn.open(port);
    for (const id of [h.hostId, h.hostId === '999999999' ? '999999998' : '999999999']) {
      c.send(connectMsg(id));
      expect(await c.next()).toEqual({ t: 'error', code: 'host-offline' });
    }
  });

  it('relays both ways, with content untouched', async () => {
    const { port } = await start();
    const h = await host(port);
    const c = await client(port, h);
    expect(c.session.ip).toBe('127.0.0.1');
    const data = { t: 'hello', nested: [1, null, { 中文: '👍' }] };
    c.conn.send({ t: 'relay', sessionId: c.sessionId, data });
    expect(await h.conn.next()).toEqual({ t: 'relay', sessionId: c.sessionId, data });
    h.conn.send({ t: 'relay', sessionId: c.sessionId, data: 'back' });
    expect(await c.conn.next()).toEqual({ t: 'relay', sessionId: c.sessionId, data: 'back' });
  });

  it("does not let anyone relay into or end someone else's session", async () => {
    const { port } = await start();
    const h1 = await host(port);
    const h2 = await host(port);
    const c1 = await client(port, h1);
    const c2 = await client(port, h2);
    for (const outsider of [c2.conn, h2.conn]) {
      outsider.send({ t: 'relay', sessionId: c1.sessionId, data: 'intruder' });
      outsider.send({ t: 'session:end', sessionId: c1.sessionId, reason: 'client-left' });
      await outsider.sync();
    }
    c1.conn.send({ t: 'relay', sessionId: c1.sessionId, data: 'mine' });
    expect(await h1.conn.next()).toMatchObject({ data: 'mine' });
    h1.conn.send({ t: 'relay', sessionId: c1.sessionId, data: 'yours' });
    expect(await c1.conn.next()).toMatchObject({ data: 'yours' });
  });

  it('keeps a socket to one role', async () => {
    const { port } = await start();
    const h = await host(port);
    h.conn.send(connectMsg(h.hostId));
    expect((await h.conn.expect('error')).code).toBe('bad-message');
    const c = await client(port, h);
    c.conn.send(registerMsg(randomToken()));
    expect((await c.conn.expect('error')).code).toBe('bad-message');
  });

  it('notifies the other side when a session or a socket ends', async () => {
    const { port } = await start();
    const h = await host(port);
    const c1 = await client(port, h);
    c1.conn.send({ t: 'session:end', sessionId: c1.sessionId, reason: 'client-left' });
    expect(await h.conn.next()).toEqual({ t: 'session:end', sessionId: c1.sessionId, reason: 'client-left' });
    c1.conn.send(connectMsg(h.hostId));
    const again = await c1.conn.expect('client:connected');
    await h.conn.expect('session:new');
    h.conn.send({ t: 'session:end', sessionId: again.sessionId, reason: 'busy' });
    expect(await c1.conn.next()).toEqual({ t: 'session:end', sessionId: again.sessionId, reason: 'busy' });

    const c2 = await client(port, h);
    c2.conn.ws.terminate();
    expect(await h.conn.next()).toEqual({ t: 'session:end', sessionId: c2.sessionId, reason: 'client-left' });
    const c3 = await client(port, h);
    h.conn.ws.terminate();
    expect(await c3.conn.next()).toEqual({ t: 'session:end', sessionId: c3.sessionId, reason: 'host-left' });
  });

  it('allows forty sessions per host', async () => {
    const { port } = await start({ trustProxy: true });
    const h = await host(port);
    const open = [];
    for (let i = 0; i < 40; i++) open.push(await client(port, h, `1.1.1.${i}`));
    const extra = await Conn.open(port, { headers: { 'X-Forwarded-For': '2.2.2.2' } });
    extra.send(connectMsg(h.hostId));
    expect((await extra.expect('error')).code).toBe('host-busy');
    open[0]!.conn.ws.close();
    await h.conn.expect('session:end');
    extra.send(connectMsg(h.hostId));
    await extra.expect('client:connected');
  });

  it('keeps four sessions per address and host, ending the oldest for a new one', async () => {
    const { port } = await start({ trustProxy: true });
    const h = await host(port);
    const other = await client(port, h, '2.2.2.2');
    const mine = [];
    for (let i = 0; i < 4; i++) mine.push(await client(port, h, '1.1.1.1'));
    for (let i = 0; i < 10; i++) {
      const conn = await Conn.open(port, { headers: { 'X-Forwarded-For': '1.1.1.1' } });
      conn.send(connectMsg(h.hostId));
      const { sessionId } = await conn.expect('client:connected');
      // Not 'replaced': the client would treat that as a decision and drop an established session.
      const ended = { t: 'session:end', sessionId: mine[i]!.sessionId, reason: 'timeout' };
      expect(await mine[i]!.conn.next()).toEqual(ended);
      expect(await h.conn.next()).toEqual(ended);
      const session = await h.conn.expect('session:new');
      mine.push({ conn, sessionId, iceServers: [], session });
    }
    other.conn.send({ t: 'relay', sessionId: other.sessionId, data: 'still here' });
    expect(await h.conn.next()).toMatchObject({ data: 'still here' });
  });
});

describe('a client cannot make the server drop a host', () => {
  it('by leaving while the host is still answering', async () => {
    const { port } = await start();
    const h = await host(port);
    const c = await client(port, h);
    for (let i = 0; i < 290; i++) c.conn.send({ t: 'relay', sessionId: c.sessionId, data: { t: 'auth', method: 'password', mac: '' } });
    await c.conn.sync();
    c.conn.ws.terminate();
    for (let i = 0; i < 290; i++) await h.conn.expect('relay');
    await h.conn.expect('session:end');
    for (let i = 0; i < 290; i++) {
      h.conn.send({ t: 'relay', sessionId: c.sessionId, data: { t: 'auth-fail', reason: 'wrong-credentials' } });
      h.conn.send({ t: 'session:end', sessionId: c.sessionId, reason: 'auth-failed' });
    }
    await h.conn.sync();
    await client(port, h);
  });

  it('by filling its connection faster than it reads', async () => {
    const { port } = await start({ trustProxy: true });
    const h = await host(port);
    const clients = [];
    for (let i = 0; i < 20; i++) clients.push(await client(port, h, `1.1.1.${i}`));
    h.conn.ws.pause();
    const data = 'x'.repeat(200_000);
    for (const c of clients) {
      c.conn.send({ t: 'relay', sessionId: c.sessionId, data });
      c.conn.send({ t: 'relay', sessionId: c.sessionId, data });
      await c.conn.sync();
    }
    expect(clients.filter((c) => c.conn.pending).length).toBeGreaterThan(0);
    h.conn.ws.resume();
    await h.conn.sync();
    expect(h.conn.ws.readyState).toBe(h.conn.ws.OPEN);
  });
});

describe('abuse limits', () => {
  it('limits client:connect to 20 and host:register to 30 per minute per address', async () => {
    const { port } = await start();
    const codes = async (msg: () => unknown, n: number) => {
      const c = await Conn.open(port);
      const out = [];
      for (let i = 0; i < n; i++) {
        c.send(msg());
        const m = await c.next();
        out.push(m.t === 'error' ? m.code : m.t);
      }
      return out;
    };
    expect(await codes(() => connectMsg('555555555'), 22)).toEqual([...Array(20).fill('host-offline'), 'rate-limited', 'rate-limited']);
    await host(port, randomToken(), '123456789');
    expect(await codes(() => registerMsg(randomToken(), '123456789'), 30)).toEqual([...Array(29).fill('bad-secret'), 'rate-limited']);
  });

  it('counts per forwarded address only behind a trusted proxy', async () => {
    const attempt = async (port: number, forwarded: string) => {
      const c = await Conn.open(port, { headers: { 'X-Forwarded-For': forwarded } });
      c.send(connectMsg('555555555'));
      const { code } = await c.expect('error');
      c.ws.terminate();
      return code;
    };
    const [direct, proxied] = [await start(), await start({ trustProxy: true })];
    for (let i = 0; i < 20; i++) {
      await attempt(direct.port, `10.0.0.${i}`);
      await attempt(proxied.port, `1.2.3.${i}, 10.0.0.1`);
    }
    expect(await attempt(direct.port, '10.0.0.99')).toBe('rate-limited');
    expect(await attempt(proxied.port, '9.9.9.9, 10.0.0.1')).toBe('rate-limited');
    expect(await attempt(proxied.port, '10.0.0.2')).toBe('host-offline');
  });

  it('passes a burst of ICE candidates but ends a flooding session', async () => {
    const { port } = await start();
    const h = await host(port);
    const c = await client(port, h);
    for (let i = 0; i < 200; i++) c.conn.send({ t: 'relay', sessionId: c.sessionId, data: i });
    for (let i = 0; i < 200; i++) expect(await h.conn.next()).toMatchObject({ t: 'relay', data: i });
    for (let i = 0; i < 1000; i++) c.conn.send({ t: 'relay', sessionId: c.sessionId, data: i });
    expect(await c.conn.next()).toEqual({ t: 'session:end', sessionId: c.sessionId, reason: 'error' });
    let last = await h.conn.next();
    while (last.t === 'relay') last = await h.conn.next();
    expect(last).toEqual({ t: 'session:end', sessionId: c.sessionId, reason: 'error' });
  });

  it('survives invalid, binary, oversized and absurdly nested frames', async () => {
    const { port } = await start();
    const h = await host(port);
    const c = await client(port, h);
    const deep = `${'['.repeat(120_000)}${']'.repeat(120_000)}`;
    c.conn.send('not json');
    c.conn.ws.send(Buffer.from([1, 2, 3]));
    c.conn.send({ t: 'nope' });
    c.conn.send(`{"t":"relay","sessionId":"${c.sessionId}","data":${deep}}`);
    for (let i = 0; i < 4; i++) expect((await c.conn.expect('error')).code).toBe('bad-message');
    c.conn.send('x'.repeat(MAX_SIGNAL_BYTES + 1));
    expect(await c.conn.closed).toBe(1009);
    expect((await h.conn.expect('session:end')).reason).toBe('client-left');
  });

  it('closes a socket that keeps sending rubbish', async () => {
    const { port } = await start();
    const c = await Conn.open(port);
    for (let i = 0; i < 300; i++) c.send('rubbish');
    expect(await c.closed).toBe(1008);
  });

  it('refuses other paths and other origins', async () => {
    const { port } = await start();
    await expect(Conn.open(port, {}, '/other')).rejects.toThrow('404');
    await expect(Conn.open(port, { origin: 'https://evil.example' })).rejects.toThrow('403');
    await expect(Conn.open(port, { origin: 'null' })).rejects.toThrow('403');
    await Conn.open(port, { origin: `http://127.0.0.1:${port}` });
  });

  it('caps the number of unidentified sockets per address', async () => {
    const { port } = await start();
    await Promise.all(Array.from({ length: 30 }, () => Conn.open(port)));
    await expect(Conn.open(port)).rejects.toThrow('429');
  });

  it('drops idle sockets after 10 s and dead ones after two missed pings', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { port } = await start();
    const idle = await Conn.open(port);
    const alive = await host(port);
    const dead = await Conn.open(port, { autoPong: false });
    dead.send(registerMsg(randomToken()));
    await dead.expect('host:registered');
    vi.advanceTimersByTime(10_000);
    expect(await idle.closed).toBe(4000);
    vi.advanceTimersByTime(10_000);
    await alive.conn.sync();
    vi.advanceTimersByTime(20_000);
    await alive.conn.sync();
    expect(dead.ws.readyState).toBe(dead.ws.OPEN);
    vi.advanceTimersByTime(20_000);
    expect(await dead.closed).toBe(1006);
    await alive.conn.sync();
    expect(alive.conn.ws.readyState).toBe(alive.conn.ws.OPEN);
  });
});

describe('server', () => {
  it('issues coturn credentials to hosts, and none to a stranger who only knows an id', async () => {
    const turnSecret = 'test-turn-secret';
    const { port } = await start({ stunUrls: ['stun:s.example'], turnUrls: ['turn:t.example?transport=udp'], turnSecret });
    const h = await host(port);
    const c = await client(port, h);
    expect(c.iceServers).toEqual([{ urls: ['stun:s.example'] }]);
    for (const ice of [h.iceServers, c.session.iceServers]) {
      expect(ice[0]).toEqual({ urls: ['stun:s.example'] });
      const { username = '', credential } = ice[1]!;
      expect(Number(username.split(':')[0])).toBeGreaterThan(Date.now() / 1000 + 3600);
      expect(credential).toBe(createHmac('sha1', turnSecret).update(username).digest('base64'));
    }
  });

  it('never logs secrets', async () => {
    const lines: string[] = [];
    const { port } = await start({ log: (m) => lines.push(m), turnUrls: ['turn:t.example'], turnSecret: 'hush-hush' });
    const h = await host(port);
    await client(port, h);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join()).not.toMatch(new RegExp(`${h.secret}|hush-hush`));
  });

  it('rejects with EADDRINUSE when the port is taken', async () => {
    const { port } = await start();
    await expect(startServer({ port, host: '127.0.0.1', dataDir: await tempDir() })).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });

  it('closes promptly with sockets open, and more than once', async () => {
    const server = await start();
    const h = await host(server.port);
    await Promise.all([server.close(), server.close()]);
    expect(await h.conn.closed).toBe(1001);
  });
});
