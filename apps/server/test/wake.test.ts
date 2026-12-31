import { describe, expect, it } from 'vitest';
import { BOOK_PATH, lanProof, PROTOCOL_VERSION, randomToken, wakeProof } from '@jrydesk/protocol';
import { Conn, start, tempDir } from './helpers.ts';

const NET = 'n'.repeat(43);
const from = (ip: string) => ({ headers: { 'X-Forwarded-For': ip } });

async function host(port: number, ip: string, net = NET, identity: { hostId?: string; hostSecret: string } = { hostSecret: randomToken(32) }) {
  const key = randomToken(32);
  const mac = `aa:bb:cc:dd:ee:${ip.split('.')[3]!.padStart(2, '0')}`;
  const conn = await Conn.open(port, from(ip));
  conn.send({ t: 'host:register', v: PROTOCOL_VERSION, ...identity, name: 'PC', wake: { macs: [mac], net, proof: wakeProof(key) } });
  const { hostId } = await conn.expect('host:registered');
  return { conn, hostId, key, mac, identity: { hostId, hostSecret: identity.hostSecret } };
}
async function ask(port: number, hostId: string, key: string, ip = '9.9.9.9') {
  const c = await Conn.open(port, from(ip));
  c.send({ t: 'client:wake', v: PROTOCOL_VERSION, hostId, key });
  const m = await c.next();
  c.ws.close();
  return m.t === 'error' ? m.code : m.t === 'client:woken' ? m.helpers : m.t;
}
const off = async (h: { conn: Conn }) => {
  h.conn.ws.close();
  await h.conn.closed;
};

describe('waking a computer', () => {
  it('asks the online neighbours of the sleeping one, and nobody else', async () => {
    const { port } = await start({ trustProxy: true });
    const sleeper = await host(port, '1.0.0.1');
    const near = [await host(port, '1.0.0.2'), await host(port, '1.0.0.3')];
    const far = await host(port, '2.0.0.4', 'f'.repeat(43));
    await off(sleeper);
    expect(await ask(port, sleeper.hostId, sleeper.key)).toBe(2);
    for (const h of near) expect(await h.conn.next()).toEqual({ t: 'host:wake', macs: [sleeper.mac] });
    await far.conn.sync();
    expect(far.conn.pending).toBe(0);
  });

  it('keeps the record across a restart, and forgets it when the host registers without one', async () => {
    const dataDir = await tempDir();
    const first = await start({ dataDir, trustProxy: true });
    const sleeper = await host(first.port, '1.0.0.1');
    await first.close();
    const { port } = await start({ dataDir, trustProxy: true });
    await host(port, '1.0.0.2');
    expect(await ask(port, sleeper.hostId, sleeper.key)).toBe(1);
    const again = await Conn.open(port, from('1.0.0.1'));
    again.send({ t: 'host:register', v: PROTOCOL_VERSION, ...sleeper.identity, name: 'PC' });
    await again.expect('host:registered');
    await off({ conn: again });
    expect(await ask(port, sleeper.hostId, sleeper.key)).toBe('no-helper');
  });

  it('gives one answer for a wrong key, an unknown computer and an empty network', async () => {
    const { port } = await start({ trustProxy: true });
    const alone = await host(port, '1.0.0.1');
    const other = await host(port, '3.0.0.2', 'f'.repeat(43));
    expect(await ask(port, alone.hostId, alone.key)).toBe('no-helper');
    expect(await ask(port, alone.hostId, randomToken(32))).toBe('no-helper');
    expect(await ask(port, alone.hostId, other.key)).toBe('no-helper');
    expect(await ask(port, '555555555', alone.key)).toBe('no-helper');
  });

  it('allows ten requests per address and four per computer a minute; wrong keys do not use up the four', async () => {
    const { port } = await start({ trustProxy: true });
    const sleeper = await host(port, '1.0.0.1');
    await host(port, '1.0.0.2');
    const wrong = [];
    for (let i = 0; i < 11; i++) wrong.push(await ask(port, sleeper.hostId, randomToken(32), '6.6.6.6'));
    expect(wrong).toEqual([...Array(10).fill('no-helper'), 'rate-limited']);
    const right = [];
    for (let i = 0; i < 5; i++) right.push(await ask(port, sleeper.hostId, sleeper.key, `7.7.7.${i}`));
    expect(right).toEqual([1, 1, 1, 1, 'rate-limited']);
  });

  it('is for clients only, and leaves the socket free to connect afterwards', async () => {
    const { port } = await start({ trustProxy: true });
    const a = await host(port, '1.0.0.1');
    const b = await host(port, '1.0.0.2');
    b.conn.send({ t: 'client:wake', v: PROTOCOL_VERSION, hostId: a.hostId, key: a.key });
    expect((await b.conn.expect('error')).code).toBe('bad-message');
    const c = await Conn.open(port, from('9.9.9.9'));
    c.send({ t: 'client:wake', v: PROTOCOL_VERSION, hostId: a.hostId, key: a.key });
    await c.expect('client:woken');
    c.send({ t: 'client:connect', v: PROTOCOL_VERSION, hostId: a.hostId });
    await c.expect('client:connected');
  });
});

describe('the way in from the own network', () => {
  const lanKey = randomToken(32);
  const nonce = randomToken(16);

  it('proves which computer it is, and then lets a client in', async () => {
    const { port } = await start({ lanKey, serverKey: 'secret', stunUrls: [] });
    const pc = await Conn.open(port);
    pc.send({ t: 'host:register', v: PROTOCOL_VERSION, hostId: '482915037', hostSecret: randomToken(32), name: 'PC', serverKey: 'secret' });
    expect((await pc.expect('host:registered')).hostId).toBe('482915037');
    const c = await Conn.open(port);
    c.send({ t: 'client:prove', v: PROTOCOL_VERSION, hostId: '482915037', nonce });
    expect(await c.next()).toEqual({ t: 'client:proof', mac: lanProof(lanKey, '482915037', nonce) });
    c.send({ t: 'client:connect', v: PROTOCOL_VERSION, hostId: '482915037' });
    expect((await c.expect('client:connected')).iceServers).toEqual([]);
    // Nobody else in the network can pose as this computer, or keep anything here.
    const stranger = await Conn.open(port);
    stranger.send({ t: 'host:register', v: PROTOCOL_VERSION, hostSecret: randomToken(32), name: 'x' });
    expect(await stranger.next()).toMatchObject({ code: 'server-key' });
    expect((await fetch(`http://127.0.0.1:${port}${BOOK_PATH}${'a'.repeat(43)}`, { method: 'PUT' })).status).not.toBe(200);
  });

  it('is no business of a public server', async () => {
    const { port } = await start();
    const c = await Conn.open(port);
    c.send({ t: 'client:prove', v: PROTOCOL_VERSION, hostId: '482915037', nonce });
    expect(await c.next()).toMatchObject({ t: 'error', code: 'bad-message' });
  });
});
