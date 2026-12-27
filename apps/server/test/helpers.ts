import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import WebSocket, { type ClientOptions } from 'ws';
import { PROTOCOL_VERSION, parseFromServer, randomToken, type FromServer } from '@jrydesk/protocol';
import { startServer, type RunningServer, type ServerOptions } from '../src/server.ts';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

export async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'jrydesk-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

export async function start(options: Partial<ServerOptions> = {}): Promise<RunningServer> {
  return closeAfter(await startServer({ port: 0, host: '127.0.0.1', ...options, dataDir: options.dataDir ?? (await tempDir()) }));
}
/** Closes it after the test. */
export function closeAfter(server: RunningServer): RunningServer {
  cleanups.push(() => server.close());
  return server;
}

export class Conn {
  private readonly queue: FromServer[] = [];
  private waiting: ((m: FromServer) => void) | undefined;
  readonly closed: Promise<number>;

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const m = parseFromServer(d.toString());
      if (!m) throw new Error(`server broke the contract: ${d.toString().slice(0, 200)}`);
      if (this.waiting) this.waiting(m);
      else this.queue.push(m);
      this.waiting = undefined;
    });
    this.closed = new Promise((r) => ws.on('close', r));
  }

  static open(port: number, options: ClientOptions = {}, path = '/ws'): Promise<Conn> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, options);
      const conn = new Conn(ws);
      ws.on('open', () => resolve(conn));
      ws.on('error', reject);
    });
  }

  send(m: unknown): void {
    this.ws.send(typeof m === 'string' ? m : JSON.stringify(m));
  }

  next(): Promise<FromServer> {
    const m = this.queue.shift();
    if (m) return Promise.resolve(m);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no message within 2 s')), 2000);
      this.waiting = (msg) => (clearTimeout(timer), resolve(msg));
    });
  }

  async expect<T extends FromServer['t']>(t: T): Promise<Extract<FromServer, { t: T }>> {
    const m = await this.next();
    if (m.t !== t) throw new Error(`expected ${t}, got ${JSON.stringify(m)}`);
    return m as Extract<FromServer, { t: T }>;
  }

  /** Everything sent before this has been handled once the pong is back. */
  sync(): Promise<void> {
    return new Promise((resolve) => {
      this.ws.once('pong', () => resolve());
      this.ws.ping();
    });
  }

  get pending(): number {
    return this.queue.length;
  }
}

export const registerMsg = (hostSecret: string, hostId?: string) => ({ t: 'host:register', v: PROTOCOL_VERSION, hostSecret, hostId, name: 'PC' });
export const connectMsg = (hostId: string) => ({ t: 'client:connect', v: PROTOCOL_VERSION, hostId });

export async function host(port: number, secret = randomToken(), id?: string) {
  const conn = await Conn.open(port);
  conn.send(registerMsg(secret, id));
  const { hostId, iceServers } = await conn.expect('host:registered');
  return { conn, hostId, secret, iceServers };
}

/** `ip` needs a server with trustProxy. */
export async function client(port: number, target: { conn: Conn; hostId: string }, ip?: string) {
  const conn = await Conn.open(port, ip ? { headers: { 'X-Forwarded-For': ip } } : {});
  conn.send(connectMsg(target.hostId));
  const { sessionId, iceServers } = await conn.expect('client:connected');
  const session = await target.conn.expect('session:new');
  if (session.sessionId !== sessionId) throw new Error('session ids differ');
  return { conn, sessionId, iceServers, session };
}
