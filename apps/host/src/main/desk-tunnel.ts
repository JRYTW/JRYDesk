import net from 'node:net';
import { MAX_TUNNEL_CONNECTIONS } from '@jrydesk/protocol';
import type { TunnelEvent, TunnelRule } from '../../../client/src/desktop/bridge.ts';
import { FlowSocket } from './flow-socket.ts';
import { isHost, isPort } from './tunnel.ts';

const LOCAL = '127.0.0.1';
const MAX_RULES = 32;
const PROBE_MS = 300;

/** Rules as the page or the settings file has them. */
export function readRules(v: unknown): TunnelRule[] {
  return (Array.isArray(v) ? v : []).slice(0, MAX_RULES).flatMap((r: Partial<Record<keyof TunnelRule, unknown>> | null) =>
    r && typeof r.id === 'string' && r.id.length <= 64 && isPort(r.localPort) && isHost(r.host) && isPort(r.port)
      ? [{ id: r.id, localPort: r.localPort, host: r.host, port: r.port, on: r.on === true }] : []);
}

/** Someone may listen on all addresses, which Windows does not take for the same as ours. */
const answers = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = net.connect({ host: LOCAL, port });
    const end = (yes: boolean) => {
      s.destroy();
      resolve(yes);
    };
    s.setTimeout(PROBE_MS, () => end(false));
    s.once('connect', () => end(true));
    s.once('error', () => end(false));
  });

/** The local ends of one window's tunnels. Nothing but this PC can reach them. */
export class DeskTunnel {
  private readonly servers = new Map<number, net.Server>();
  private readonly conns = new Map<number, { flow: FlowSocket; port: number }>();
  private lastId = 0;
  private stopped = false;

  constructor(private readonly emit: (e: TunnelEvent) => void) {}

  async listen(port: unknown): Promise<'ok' | 'in-use' | 'failed'> {
    if (!isPort(port) || this.servers.size >= MAX_RULES) return 'failed';
    if (this.servers.has(port)) return 'ok';
    if (await answers(port)) return 'in-use';
    const server = net.createServer({ allowHalfOpen: true }, (s) => this.accept(s, port));
    return new Promise((resolve) => {
      server.once('error', (e: NodeJS.ErrnoException) => resolve(e.code === 'EADDRINUSE' ? 'in-use' : 'failed'));
      server.listen({ host: LOCAL, port, exclusive: true }, () => {
        if (this.stopped) {
          server.close();
          return resolve('failed');
        }
        this.servers.set(port, server);
        resolve('ok');
      });
    });
  }

  unlisten(port: unknown): Promise<void> {
    const server = this.servers.get(port as number);
    if (!server) return Promise.resolve();
    this.servers.delete(port as number);
    for (const [id, c] of [...this.conns]) if (c.port === port) this.drop(id, true);
    // The port is free at once; the event `close` would wait for connections as well.
    return new Promise((resolve) => {
      server.close();
      setImmediate(resolve);
    });
  }

  private accept(socket: net.Socket, port: number): void {
    if (this.conns.size >= MAX_TUNNEL_CONNECTIONS) return void socket.destroy();
    const id = ++this.lastId;
    const flow = new FlowSocket(socket, {
      data: async (data) => this.emit({ t: 'data', conn: id, data }),
      end: () => this.conns.has(id) && this.emit({ t: 'end', conn: id }),
      closed: () => {
        if (this.conns.delete(id)) this.emit({ t: 'close', conn: id });
      },
    });
    this.conns.set(id, { flow, port });
    this.emit({ t: 'open', conn: id, localPort: port });
  }

  credit(conn: unknown, bytes: unknown): void {
    if (typeof bytes === 'number' && bytes > 0) this.conns.get(conn as number)?.flow.credit(bytes);
  }

  async write(conn: unknown, data: unknown): Promise<void> {
    const c = this.conns.get(conn as number);
    if (!c || !(data instanceof Uint8Array)) throw new Error('closed');
    await c.flow.write(data);
  }

  end(conn: unknown): void {
    this.conns.get(conn as number)?.flow.end();
  }

  close(conn: unknown): void {
    this.drop(conn as number, false);
  }

  private drop(id: number, now: boolean): void {
    const c = this.conns.get(id);
    this.conns.delete(id);
    if (now) c?.flow.destroy();
    else c?.flow.close();
  }

  /** The window is gone. */
  stop(): void {
    this.stopped = true;
    for (const s of this.servers.values()) s.close();
    this.servers.clear();
    for (const id of [...this.conns.keys()]) this.drop(id, true);
  }
}
