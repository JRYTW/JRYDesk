import {
  FILE_BUFFER_HIGH, FILE_BUFFER_LOW, MAX_TUNNEL_CONNECTIONS, TUNNEL, TUNNEL_DATA_BYTES, TUNNEL_WINDOW, decodeTunnel, encodeTunnel,
  type TunnelCloseCode, type TunnelOp,
} from '@jrydesk/protocol';
import type { DeskTunnel, TunnelEvent, TunnelRule } from '../desktop/bridge.ts';

export type RuleState = 'off' | 'listening' | 'in-use' | 'failed';
export interface TunnelState {
  rules: TunnelRule[];
  states: Record<string, RuleState>;
  /** Connections that are open, by rule. */
  open: Record<string, number>;
  /** Why the last connection through a rule did not work. */
  problems: Record<string, TunnelCloseCode>;
}

interface Conn {
  rule: string;
  /** Bytes on their way to the local program. */
  pending: number;
  /** Bytes given to the local program that the PC has not been told about yet. */
  owed: number;
  /** Bytes that the local program may still send. */
  room: number;
  opened: boolean;
}
/** Telling the PC about every block would double the messages. */
const CREDIT_STEP = TUNNEL_WINDOW / 4;
const CLOSE_CODES: readonly TunnelCloseCode[] = ['done', 'refused', 'unreachable', 'timeout', 'denied', 'busy', 'error'];

/**
 * Carries TCP connections between programs on this PC and the network of the other one. The windows of the protocol reach
 * from end to end: the local program is only read while the PC has room, and the PC only sends what was taken here.
 */
export class TunnelClient {
  state: TunnelState = { rules: [], states: {}, open: {}, problems: {} };
  private readonly bridge: DeskTunnel;
  private readonly onChange: () => void;
  private channel: RTCDataChannel | null = null;
  private allowed = false;
  private readonly conns = new Map<number, Conn>();
  /** Frames that the channel has no room for. */
  private queue: Uint8Array<ArrayBuffer>[] = [];
  /** Ports the main process listens on. */
  private readonly listening = new Set<number>();
  private work: Promise<void> = Promise.resolve();

  constructor(bridge: DeskTunnel, onChange: () => void) {
    this.bridge = bridge;
    this.onChange = onChange;
    bridge.onEvent((e) => this.onLocal(e));
    void bridge.rules().then((rules) => {
      this.patch({ rules });
      this.apply();
    });
  }

  // ------------------------------------------------------------------ rules

  setRules(rules: TunnelRule[]): void {
    this.patch({ rules, problems: {} });
    void this.bridge.saveRules(rules);
    this.apply();
  }

  /** Whether the PC lets this device use tunnels. */
  allow(on: boolean): void {
    if (on === this.allowed) return;
    this.allowed = on;
    if (!on) this.closeAll();
    this.apply();
  }

  /** Listens on exactly the ports of the rules that are on. One change after the other. */
  private apply(): void {
    this.work = this.work.then(async () => {
      const up = this.allowed && this.channel !== null;
      const wanted = new Set(up ? this.state.rules.filter((r) => r.on).map((r) => r.localPort) : []);
      for (const port of [...this.listening]) {
        if (wanted.has(port)) continue;
        this.listening.delete(port);
        await this.bridge.unlisten(port).catch(() => {});
      }
      const states: Record<string, RuleState> = {};
      for (const r of this.state.rules) {
        if (!r.on || !up) states[r.id] = 'off';
        else if (this.listening.has(r.localPort)) states[r.id] = 'listening';
        else {
          const result = await this.bridge.listen(r.localPort).catch(() => 'failed' as const);
          if (result === 'ok') this.listening.add(r.localPort);
          states[r.id] = result === 'ok' ? 'listening' : result;
        }
      }
      this.patch({ states });
    });
  }

  // ---------------------------------------------------------------- channel

  attach(ch: RTCDataChannel): void {
    this.channel = ch;
    ch.binaryType = 'arraybuffer';
    ch.bufferedAmountLowThreshold = FILE_BUFFER_LOW;
    ch.onmessage = (e) => e.data instanceof ArrayBuffer && this.onRemote(e.data);
    ch.onbufferedamountlow = () => this.drain();
    ch.onopen = () => this.drain();
    ch.onclose = () => this.channel === ch && this.detach();
    this.apply();
  }

  detach(): void {
    const ch = this.channel;
    if (!ch) return;
    ch.onmessage = ch.onbufferedamountlow = ch.onopen = ch.onclose = null;
    this.closeAll();
    this.channel = null;
    this.queue = [];
    this.apply();
  }

  private closeAll(): void {
    for (const id of [...this.conns.keys()]) {
      this.send(id, TUNNEL.close, ascii('done'));
      this.drop(id);
    }
  }

  private drop(id: number): void {
    const c = this.conns.get(id);
    if (!c) return;
    this.conns.delete(id);
    void this.bridge.close(id).catch(() => {});
    this.count(c.rule, -1);
  }

  private count(rule: string, by: number): void {
    this.patch({ open: { ...this.state.open, [rule]: (this.state.open[rule] ?? 0) + by } });
  }

  private onLocal(e: TunnelEvent): void {
    if (e.t === 'open') {
      const rule = this.state.rules.find((r) => r.on && r.localPort === e.localPort);
      if (!rule || !this.allowed || this.channel?.readyState !== 'open' || this.conns.size >= MAX_TUNNEL_CONNECTIONS) {
        void this.bridge.close(e.conn).catch(() => {});
        return;
      }
      this.conns.set(e.conn, { rule: rule.id, pending: 0, owed: 0, room: 0, opened: false });
      this.count(rule.id, 1);
      this.send(e.conn, TUNNEL.open, new TextEncoder().encode(JSON.stringify({ host: rule.host, port: rule.port })));
      return;
    }
    const c = this.conns.get(e.conn);
    if (!c) return;
    if (e.t === 'data') {
      c.room -= e.data.byteLength;
      for (let i = 0; i < e.data.byteLength; i += TUNNEL_DATA_BYTES) this.send(e.conn, TUNNEL.data, e.data.subarray(i, i + TUNNEL_DATA_BYTES));
    } else if (e.t === 'end') this.send(e.conn, TUNNEL.end);
    else {
      this.send(e.conn, TUNNEL.close, ascii('done'));
      this.drop(e.conn);
    }
  }

  private onRemote(buf: ArrayBuffer): void {
    const frame = decodeTunnel(buf);
    const c = frame && this.conns.get(frame.id);
    if (!frame || !c) return;
    const { id, op, payload } = frame;
    if (op === TUNNEL.opened) {
      if (c.opened) return;
      c.opened = true;
      this.credit(id, c, TUNNEL_WINDOW);
    } else if (op === TUNNEL.data) {
      c.pending += payload.byteLength;
      if (c.pending + c.owed > TUNNEL_WINDOW) {
        // It ignores the credits, and would fill the memory of this PC.
        this.send(id, TUNNEL.close, ascii('error'));
        return this.drop(id);
      }
      void this.bridge.write(id, payload).then(() => {
        c.pending -= payload.byteLength;
        c.owed += payload.byteLength;
        if (c.owed < CREDIT_STEP || this.conns.get(id) !== c) return;
        this.send(id, TUNNEL.credit, u32(c.owed));
        c.owed = 0;
      }, () => {
        if (this.conns.get(id) !== c) return;
        this.send(id, TUNNEL.close, ascii('error'));
        this.drop(id);
      });
    } else if (op === TUNNEL.end) void this.bridge.end(id).catch(() => {});
    else if (op === TUNNEL.credit && payload.byteLength === 4) {
      this.credit(id, c, new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0));
    } else if (op === TUNNEL.close) {
      const code = CLOSE_CODES.find((x) => x === new TextDecoder().decode(payload)) ?? 'error';
      if (code !== 'done') this.patch({ problems: { ...this.state.problems, [c.rule]: code } });
      this.drop(id);
    }
  }

  /** The room never exceeds a whole window, whatever the PC says; otherwise the queue here would have no end. */
  private credit(id: number, c: Conn, bytes: number): void {
    const more = Math.min(bytes, TUNNEL_WINDOW - c.room);
    if (more <= 0) return;
    c.room += more;
    void this.bridge.credit(id, more).catch(() => {});
  }

  private send(id: number, op: TunnelOp, payload?: Uint8Array): void {
    if (!this.channel) return;
    this.queue.push(encodeTunnel(id, op, payload));
    this.drain();
  }

  private drain(): void {
    const ch = this.channel;
    let n = 0;
    while (n < this.queue.length && ch?.readyState === 'open' && ch.bufferedAmount < FILE_BUFFER_HIGH) ch.send(this.queue[n++]!);
    this.queue.splice(0, n);
  }

  private patch(p: Partial<TunnelState>): void {
    this.state = { ...this.state, ...p };
    this.onChange();
  }
}

const ascii = (s: TunnelCloseCode) => new TextEncoder().encode(s);
function u32(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
}
