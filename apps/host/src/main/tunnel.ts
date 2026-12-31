import net from 'node:net';
import { decodeTunnel, encodeTunnel, MAX_TUNNEL_CONNECTIONS, TUNNEL, TUNNEL_WINDOW, type TunnelCloseCode, type TunnelOp } from '@jrydesk/protocol';
import { FlowSocket } from './flow-socket.ts';

const DIAL_MS = 10_000;
/** A name can have several addresses; each gets this long before the next is tried. */
const ADDRESS_MS = 2500;
/** Bytes are given back in larger steps: a message for every block would double them. */
const CREDIT_STEP = TUNNEL_WINDOW / 4;
/** Web pages open and close connections all the time; the notice on the PC should not flicker. */
const QUIET_MS = 5000;

export interface TunnelDeps {
  /** Resolves once the renderer has taken the data. */
  send(data: Uint8Array): Promise<void>;
  /** Asked for every connection. */
  allowed(): boolean;
  /** Something goes through it, or no longer does. */
  used(on: boolean): void;
  dialMs?: number;
}

interface Conn {
  id: number;
  flow: FlowSocket;
  connecting: boolean;
  /** Bytes from the client that the target has not taken yet. */
  pending: number;
  /** Taken, but not given back yet. */
  owed: number;
  timer: NodeJS.Timeout | null;
}

export const isHost = (v: unknown): v is string => typeof v === 'string' && /^[\p{L}\p{N}._:%-]{1,253}$/u.test(v);
export const isPort = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 65536;

/** Where the client wants to go. It may be any address this PC can reach: that is what the permission is for. */
export function parseTarget(payload: Uint8Array): { host: string; port: number } | null {
  try {
    const { host, port } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)) as { host?: unknown; port?: unknown };
    return isHost(host) && isPort(port) ? { host, port } : null;
  } catch {
    return null;
  }
}

export function closeCode(e: NodeJS.ErrnoException | null): TunnelCloseCode {
  switch (e?.code) {
    case undefined: return e ? 'error' : 'done';
    case 'ECONNREFUSED': return 'refused';
    case 'ETIMEDOUT': case 'ERR_SOCKET_CONNECTION_TIMEOUT': return 'timeout';
    case 'ENOTFOUND': case 'EAI_AGAIN': case 'EHOSTUNREACH': case 'ENETUNREACH': case 'EADDRNOTAVAIL': return 'unreachable';
    default: return 'error';
  }
}

/** One session's TCP connections from this PC into its network. The client opens them and picks their ids. */
export class TunnelService {
  private readonly conns = new Map<number, Conn>();
  /** All that have a socket, also those that only finish writing. */
  private readonly sockets = new Set<net.Socket>();
  private quiet: NodeJS.Timeout | null = null;
  private using = false;

  constructor(private readonly d: TunnelDeps) {}

  frame(data: ArrayBuffer | Uint8Array): void {
    const f = decodeTunnel(data);
    if (!f) return;
    const c = this.conns.get(f.id);
    if (f.op === TUNNEL.open) return c ? this.close(c, 'error') : this.open(f.id, f.payload);
    // Frames for a connection that is closed were on their way.
    if (!c) return;
    switch (f.op) {
      case TUNNEL.data: return this.write(c, f.payload);
      case TUNNEL.end: return c.flow.end();
      case TUNNEL.close: return this.close(c);
      case TUNNEL.credit:
        if (f.payload.byteLength === 4) c.flow.credit(new DataView(f.payload.buffer, f.payload.byteOffset, 4).getUint32(0));
    }
  }

  private say(id: number, op: TunnelOp, payload?: Uint8Array): Promise<void> {
    return this.d.send(encodeTunnel(id, op, payload));
  }

  private open(id: number, payload: Uint8Array): void {
    const refuse = (code: TunnelCloseCode) => void this.say(id, TUNNEL.close, Buffer.from(code));
    if (!this.d.allowed()) return refuse('denied');
    const target = parseTarget(payload);
    if (!target) return refuse('error');
    if (this.sockets.size >= MAX_TUNNEL_CONNECTIONS) return refuse('busy');

    const socket = net.connect({ ...target, allowHalfOpen: true, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: ADDRESS_MS });
    this.sockets.add(socket);
    const flow = new FlowSocket(socket, {
      data: (data) => this.say(id, TUNNEL.data, data),
      end: () => this.conns.get(id) === c && void this.say(id, TUNNEL.end),
      closed: (error) => {
        this.sockets.delete(socket);
        this.close(c, closeCode(error));
      },
    });
    const c: Conn = { id, flow, connecting: true, pending: 0, owed: 0, timer: setTimeout(() => this.close(c, 'timeout'), this.d.dialMs ?? DIAL_MS) };
    this.conns.set(id, c);
    this.use(true);
    socket.once('connect', () => {
      if (this.conns.get(id) !== c) return;
      clearTimeout(c.timer!);
      c.connecting = false;
      void this.say(id, TUNNEL.opened);
      flow.credit(TUNNEL_WINDOW);
    });
  }

  private write(c: Conn, data: Uint8Array): void {
    if (data.byteLength === 0) return;
    c.pending += data.byteLength;
    // Only a client that ignores the credits gets here, and it would fill the memory.
    if (c.pending + c.owed > TUNNEL_WINDOW) return this.close(c, 'error');
    c.flow.write(data).then(() => {
      c.pending -= data.byteLength;
      c.owed += data.byteLength;
      if (c.owed < CREDIT_STEP || this.conns.get(c.id) !== c) return;
      const back = Buffer.alloc(4);
      back.writeUInt32BE(c.owed);
      c.owed = 0;
      void this.say(c.id, TUNNEL.credit, back);
    }, () => {
      // Its `close` event follows.
    });
  }

  /** Without a code the client closed it, and does not have to be told. */
  private close(c: Conn, code?: TunnelCloseCode): void {
    if (this.conns.get(c.id) !== c) return;
    this.conns.delete(c.id);
    if (c.timer) clearTimeout(c.timer);
    if (c.connecting || (code && code !== 'done')) c.flow.destroy();
    else c.flow.close();
    if (code) void this.say(c.id, TUNNEL.close, Buffer.from(code));
    if (this.conns.size === 0) this.use(false);
  }

  private use(on: boolean): void {
    if (this.quiet) clearTimeout(this.quiet);
    this.quiet = null;
    if (!on) {
      this.quiet = setTimeout(() => {
        this.using = false;
        this.d.used(false);
      }, QUIET_MS);
    } else if (!this.using) {
      this.using = true;
      this.d.used(true);
    }
  }

  closeAll(code: TunnelCloseCode): void {
    for (const c of [...this.conns.values()]) this.close(c, code);
    for (const s of this.sockets) s.destroy();
  }

  /** The session is over. */
  stop(): void {
    this.closeAll('done');
    if (this.quiet) clearTimeout(this.quiet);
  }
}
