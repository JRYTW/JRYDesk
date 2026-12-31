import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { decodeTunnel, encodeTunnel, MAX_TUNNEL_CONNECTIONS, TUNNEL, TUNNEL_DATA_BYTES, TUNNEL_WINDOW } from '@jrydesk/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeCode, parseTarget, TunnelService } from '../src/main/tunnel.ts';

const servers: net.Server[] = [];
const services: TunnelService[] = [];
const sockets = new Set<net.Socket>();
afterEach(() => {
  services.splice(0).forEach((s) => s.stop());
  sockets.forEach((s) => s.destroy());
  sockets.clear();
  servers.splice(0).forEach((s) => s.close());
});

async function listen(on: (s: net.Socket) => void): Promise<number> {
  const server = net.createServer({ allowHalfOpen: true }, (s) => {
    sockets.add(s.on('error', () => {}));
    on(s);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return (server.address() as net.AddressInfo).port;
}
const echo = () => listen((s) => s.pipe(s));
const until = (ok: () => boolean) => vi.waitFor(() => expect(ok()).toBe(true), { timeout: 8000, interval: 5 });

/** A client that follows the protocol unless told otherwise. */
function client(o: { allowed?: () => boolean; dialMs?: number; send?: () => Promise<void> } = {}) {
  const got = new Map<number, { data: Buffer[]; bytes: number; ops: number[]; credit: number; close: string | null }>();
  const used: boolean[] = [];
  const of = (id: number) => {
    if (!got.has(id)) got.set(id, { data: [], bytes: 0, ops: [], credit: 0, close: null });
    return got.get(id)!;
  };
  const service = new TunnelService({
    allowed: o.allowed ?? (() => true), used: (on) => used.push(on), ...(o.dialMs ? { dialMs: o.dialMs } : {}),
    send: async (frame) => {
      const f = decodeTunnel(frame)!;
      const c = of(f.id);
      if (f.op !== c.ops.at(-1)) c.ops.push(f.op);
      if (f.op === TUNNEL.data) {
        c.data.push(Buffer.from(f.payload));
        c.bytes += f.payload.byteLength;
      } else if (f.op === TUNNEL.credit) c.credit += Buffer.from(f.payload).readUInt32BE(0);
      else if (f.op === TUNNEL.close) c.close = Buffer.from(f.payload).toString();
      await o.send?.();
    },
  });
  services.push(service);
  const say = (id: number, op: (typeof TUNNEL)[keyof typeof TUNNEL], payload?: Uint8Array) => service.frame(encodeTunnel(id, op, payload));
  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  const open = (id: number, port: number, host = '127.0.0.1') => say(id, TUNNEL.open, Buffer.from(JSON.stringify({ host, port })));
  const ready = async (id: number, port: number, host?: string) => {
    open(id, port, host);
    await until(() => of(id).ops.includes(TUNNEL.opened));
  };
  const send = (id: number, data: Uint8Array) => {
    for (let i = 0; i < data.byteLength; i += TUNNEL_DATA_BYTES) say(id, TUNNEL.data, data.subarray(i, i + TUNNEL_DATA_BYTES));
  };
  return { service, used, of, say, open, ready, send, credit: (id: number, n: number) => say(id, TUNNEL.credit, u32(n)) };
}

describe('a connection', () => {
  it('carries bytes both ways, and ends when both sides have', async () => {
    const c = client();
    await c.ready(7, await echo());
    const body = randomBytes(100_000);
    c.send(7, body);
    c.say(7, TUNNEL.end);
    await until(() => c.of(7).close !== null);
    expect(Buffer.concat(c.of(7).data).equals(body)).toBe(true);
    expect(c.of(7).ops).toEqual([TUNNEL.opened, TUNNEL.data, TUNNEL.end, TUNNEL.close]);
    expect(c.of(7).close).toBe('done');
    expect(c.used).toEqual([true]);
  });

  it('keeps the way back open after the client has ended', async () => {
    const port = await listen((s) => s.on('end', () => setTimeout(() => s.end('late answer'), 50)).resume());
    const c = client();
    await c.ready(1, port);
    c.say(1, TUNNEL.end);
    await until(() => c.of(1).close === 'done');
    expect(Buffer.concat(c.of(1).data).toString()).toBe('late answer');
  });

  it('reaches this computer by name', async () => {
    const c = client();
    await c.ready(1, await echo(), 'localhost');
  });

  it('delivers what was sent before the client closed', async () => {
    let got = 0;
    const port = await listen((s) => s.on('data', (d) => (got += d.length)));
    const c = client();
    await c.ready(1, port);
    c.send(1, Buffer.alloc(300_000));
    c.say(1, TUNNEL.close, Buffer.from('done'));
    await until(() => got === 300_000);
    expect(c.of(1).close).toBeNull();
  });
});

describe('credits', () => {
  it('stop a fast target after one window, and only that connection', async () => {
    let written = 0;
    const block = Buffer.alloc(64 * 1024);
    const flood = await listen((s) => {
      const more = () => {
        while (s.writable && s.write(block)) written += block.length;
      };
      s.on('drain', more);
      more();
    });
    const c = client();
    await c.ready(1, flood);
    await until(() => c.of(1).bytes === TUNNEL_WINDOW);
    await new Promise((r) => setTimeout(r, 150));
    expect(c.of(1).bytes).toBe(TUNNEL_WINDOW);
    const stalled = written;
    await c.ready(2, await echo());
    c.send(2, Buffer.from('still here'));
    await until(() => c.of(2).bytes === 10);
    expect(written).toBe(stalled);
    c.credit(1, 100_000);
    await until(() => c.of(1).bytes === TUNNEL_WINDOW + 100_000);
    // However much a client says, there is never more than one window on the way.
    for (let i = 0; i < 5; i++) c.credit(1, 0xffffffff);
    await until(() => c.of(1).bytes >= 2 * TUNNEL_WINDOW + 100_000);
    await new Promise((r) => setTimeout(r, 100));
    expect(c.of(1).bytes).toBeLessThanOrEqual(6 * TUNNEL_WINDOW + 100_000);
  });

  it('come back only when the target has taken the bytes, and one that ignores them is cut', async () => {
    const stuck = await listen((s) => s.pause());
    const c = client();
    await c.ready(1, stuck);
    await c.ready(2, await echo());
    let sent = 0;
    // Until the buffers of Windows are full.
    for (; sent - c.of(1).credit <= TUNNEL_WINDOW - TUNNEL_DATA_BYTES && sent < 64 * 1024 * 1024; sent += TUNNEL_DATA_BYTES) {
      c.send(1, Buffer.alloc(TUNNEL_DATA_BYTES));
      if (sent % (1024 * 1024) === 0) await new Promise((r) => setTimeout(r, 5));
      if (sent - c.of(1).credit > TUNNEL_WINDOW - 2 * TUNNEL_DATA_BYTES) await new Promise((r) => setTimeout(r, 100));
    }
    expect(sent).toBeLessThan(64 * 1024 * 1024);
    expect(c.of(1).close).toBeNull();
    c.send(2, Buffer.from('ok'));
    await until(() => c.of(2).bytes === 2);
    c.send(1, Buffer.alloc(TUNNEL_WINDOW));
    expect(c.of(1).close).toBe('error');
    expect(c.of(2).close).toBeNull();
  });

  it('are not needed twice: a slow channel holds one block of each connection', async () => {
    const port = await listen((s) => s.write(Buffer.alloc(TUNNEL_WINDOW)));
    const c = client({ send: () => new Promise(() => {}) });
    for (const id of [1, 2, 3]) await c.ready(id, port);
    await new Promise((r) => setTimeout(r, 100));
    expect([1, 2, 3].map((id) => c.of(id).bytes)).toEqual(Array(3).fill(TUNNEL_DATA_BYTES));
  });
});

describe('refusals', () => {
  it('say why', async () => {
    const free = await echo();
    servers.pop()!.close();
    const c = client();
    c.open(1, free);
    c.open(2, 80, 'no-such-host.invalid');
    await until(() => c.of(1).close !== null && c.of(2).close !== null);
    expect([c.of(1).close, c.of(2).close]).toEqual(['refused', 'unreachable']);
    // An address nobody has: it never answers.
    const slow = client({ dialMs: 100 });
    slow.open(1, 9, '192.0.2.1');
    await until(() => slow.of(1).close !== null);
    expect(['timeout', 'unreachable']).toContain(slow.of(1).close);
    expect(closeCode(Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' }))).toBe('refused');
  });

  it('take nothing but a host and a port', () => {
    const p = (v: unknown) => parseTarget(Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)));
    expect(p({ host: 'nas.local', port: 80, path: '\\\\.\\pipe\\x' })).toEqual({ host: 'nas.local', port: 80 });
    expect(p({ host: 'fe80::1%12', port: 65535 })).toEqual({ host: 'fe80::1%12', port: 65535 });
    for (const bad of ['', 'x', 'null', '[]', { host: '', port: 1 }, { host: 'a', port: 0 }, { host: 'a', port: 65536 }, { host: 'a', port: '80' }, { host: 'a', port: 1.5 },
      { host: '\\\\.\\pipe\\x', port: 1 }, { host: 'a b', port: 1 }, { host: 'a\n', port: 1 }, { host: 'a'.repeat(254), port: 1 }, { port: 1 }]) expect(p(bad), JSON.stringify(bad)).toBeNull();
  });

  it('happen for each connection anew, and cut what is open when the permission goes', async () => {
    let on = true;
    const port = await echo();
    const c = client({ allowed: () => on });
    await c.ready(1, port);
    on = false;
    c.open(2, port);
    expect(c.of(2).close).toBe('denied');
    c.service.closeAll('denied');
    expect(c.of(1).close).toBe('denied');
    c.send(1, Buffer.from('late'));
    await until(() => [...sockets].every((s) => s.destroyed || s.readableEnded));
    expect(c.of(1).bytes).toBe(0);
  });

  it('start at the limit, and end when there is room again', async () => {
    const port = await echo();
    const c = client();
    const ids = Array.from({ length: MAX_TUNNEL_CONNECTIONS }, (_, i) => i);
    await Promise.all(ids.map((id) => c.ready(id, port)));
    c.open(500, port);
    expect(c.of(500).close).toBe('busy');
    c.say(3, TUNNEL.close);
    await vi.waitFor(async () => {
      const id = 501 + c.used.length + Math.floor(Math.random() * 1e6);
      c.open(id, port);
      await until(() => c.of(id).ops.length > 0);
      expect(c.of(id).close).toBeNull();
    }, { timeout: 5000, interval: 50 });
  });

  it('of nonsense leave the others alone', async () => {
    const port = await echo();
    const c = client();
    await c.ready(1, port);
    c.service.frame(new Uint8Array(3));
    c.service.frame(new Uint8Array([0, 0, 0, 1, 9]));
    c.say(99, TUNNEL.data, Buffer.from('nobody'));
    c.say(1, TUNNEL.credit, Buffer.from('xx'));
    c.send(1, Buffer.from('fine'));
    await until(() => c.of(1).bytes === 4);
    c.open(1, port);
    expect(c.of(1).close).toBe('error');
    expect([...new Set(c.of(99).ops)]).toEqual([]);
  });
});
