import { createCipheriv, createDecipheriv, createECDH, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual, type ECDH } from 'node:crypto';
import net, { type Socket } from 'node:net';

/**
 * Takes the screen of a phone on the local network. Every frame: u32 length, then the content.
 * phone → {v, commit}   PC → {v, name, pub}   phone → {pub}   and from here on everything is sealed (AES-256-GCM, a key for each way).
 * Both show the same four digits; the phone was bound to its key before it saw ours, so nobody in between can choose them.
 * Then: u8 kind, content. Kotlin (Cast.kt) and Swift (Cast.swift) do the same; test/cast.test.ts has the values they share.
 */
export const CAST_VERSION = 1;
export const FromPhone = { HELLO: 1, CONFIG: 2, VIDEO: 3, SOUND: 4, BYE: 5 } as const;
export const FromPc = { STATE: 1, ACK: 2, KEY: 3, BYE: 4 } as const;
export type CastRefusal = 'denied' | 'plan' | 'busy' | 'version';
const MAX_FRAME = 8 * 1024 * 1024;
const MAX_EARLY = 64 * 1024;
const HELLO_MS = 10_000;
/** After a yes the phone may come back once more without asking: on iOS another process sends the picture. */
const ONCE_MS = 5 * 60_000;

export interface CastKeys { mine: Buffer; theirs: Buffer; code: string; transcript: Buffer }
/** `pc`: which side this is. */
export function castKeys(own: ECDH, phone: Buffer, pcKey: Buffer, pc: boolean): CastKeys {
  const secret = own.computeSecret(pc ? phone : pcKey);
  const transcript = createHash('sha256').update(phone).update(pcKey).digest();
  const out = Buffer.from(hkdfSync('sha256', secret, transcript, 'jrydesk cast 1', 68));
  const [up, down] = [out.subarray(0, 32), out.subarray(32, 64)];
  return { mine: pc ? down : up, theirs: pc ? up : down, code: String(out.readUInt32BE(64) % 10_000).padStart(4, '0'), transcript };
}
const iv = (n: number) => {
  const b = Buffer.alloc(12);
  b.writeBigUInt64BE(BigInt(n), 4);
  return b;
};
export function sealFrame(key: Buffer, n: number, kind: number, content: Uint8Array): Buffer {
  const c = createCipheriv('aes-256-gcm', key, iv(n));
  return Buffer.concat([c.update(Buffer.from([kind])), c.update(content), c.final(), c.getAuthTag()]);
}
export function openFrame(key: Buffer, n: number, frame: Buffer): Buffer | null {
  if (frame.length < 17) return null;
  const d = createDecipheriv('aes-256-gcm', key, iv(n));
  d.setAuthTag(frame.subarray(-16));
  try {
    return Buffer.concat([d.update(frame.subarray(0, -16)), d.final()]);
  } catch {
    return null;
  }
}
/** Shows that one side knows the token, for this connection only. */
export const castProof = (token: string, transcript: Buffer, side: 'phone' | 'pc'): string =>
  createHmac('sha256', Buffer.from(token, 'base64url')).update(`jrydesk cast ${side}`).update(transcript).digest('base64url');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Cuts what arrives into frames. */
export class FrameReader {
  private parts: Buffer[] = [];
  private size = 0;
  max = MAX_EARLY;

  /** null: too large, or nonsense. */
  push(data: Buffer): Buffer[] | null {
    this.parts.push(data);
    this.size += data.length;
    const out: Buffer[] = [];
    while (this.size >= 4) {
      const head = this.peek(4);
      const n = head.readUInt32BE(0);
      if (n === 0 || n > this.max) return null;
      if (this.size < 4 + n) break;
      out.push(this.take(4 + n).subarray(4));
    }
    return out;
  }
  private peek(n: number): Buffer {
    if (this.parts[0]!.length < n) this.parts = [Buffer.concat(this.parts)];
    return this.parts[0]!;
  }
  private take(n: number): Buffer {
    const all = this.parts[0]!.length >= n ? this.parts[0]! : Buffer.concat(this.parts);
    this.parts = this.parts[0]!.length >= n ? this.parts : [all];
    const got = all.subarray(0, n);
    if (all.length === n) this.parts.shift();
    else this.parts[0] = all.subarray(n);
    this.size -= n;
    return got;
  }
}

/** `turn`: degrees, clockwise, by which the picture has to be turned: an iPhone always sends it upright. */
/** `live`: nobody can be asked for a whole picture, none may be left out. */
export interface CastConfig { width: number; height: number; turn: 0 | 90 | 180 | 270; sound: { rate: number; channels: number } | null; live?: boolean; only?: 'sound'; name?: string }
export interface CastPhone { id: string; name: string; kind: 'ios' | 'android' }
/** The window that shows it. */
export interface CastView {
  config(c: CastConfig): void;
  video(data: Buffer): void;
  sound(data: Buffer): void;
  close(): void;
}
export interface CastViewEvents { shown(count: number): void; key(): void; closed(): void }
export interface CastDeps {
  /** null: nobody can send anything here. */
  name(): string | null;
  /** Another key makes this PC forget whom it said yes to for good. */
  key(): string;
  /** null: every plan may; otherwise what the phone showed has to be a paid plan. */
  paid(badge: string, phone: string): boolean;
  ask(who: { name: string; ip: string; code: string }, signal: AbortSignal): Promise<'no' | 'once' | 'always'>;
  open(phone: CastPhone, on: CastViewEvents): CastView;
  changed(): void;
  /** In tests. */
  host?: string;
  port?: number;
}

const obj = (b: Buffer): Record<string, unknown> => {
  try {
    const v: unknown = JSON.parse(b.toString('utf8'));
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, max) : '');
const key65 = (v: unknown): Buffer | null => {
  const b = typeof v === 'string' ? Buffer.from(v, 'base64url') : null;
  return b?.length === 65 && b[0] === 4 ? b : null;
};

export class CastReceiver {
  private server: net.Server | null = null;
  private readonly lines = new Set<Line>();
  private readonly boot = randomBytes(32).toString('base64url');
  private asking = false;
  port: number | null = null;

  constructor(private readonly d: CastDeps) {}

  /** As the settings say now. */
  update(): void {
    if (this.d.name() === null) return this.stop();
    if (this.server) return;
    const server = (this.server = net.createServer({ noDelay: true }, (s) => {
      if (this.lines.size >= 8) return void s.destroy();
      const line = new Line(s, this.d, this);
      this.lines.add(line);
      s.once('close', () => this.lines.delete(line));
    }));
    server.on('error', () => this.server === server && this.stop());
    server.listen(this.d.port ?? 0, this.d.host ?? '0.0.0.0', () => {
      if (this.server !== server) return;
      this.port = (server.address() as net.AddressInfo).port;
      this.d.changed();
    });
  }

  stop(): void {
    this.server?.close();
    this.server = null;
    for (const l of [...this.lines]) l.end();
    if (this.port === null) return;
    this.port = null;
    this.d.changed();
  }

  async ask(who: { name: string; ip: string; code: string }, signal: AbortSignal): Promise<'no' | 'once' | 'always' | 'busy'> {
    if (this.asking) return 'busy';
    this.asking = true;
    return this.d.ask(who, signal).finally(() => (this.asking = false));
  }

  token(phone: string, always: boolean): string {
    const until = always ? 0 : Date.now() + ONCE_MS;
    return this.sign(phone, until);
  }
  private sign(phone: string, until: number): string {
    const mac = createHmac('sha256', until ? this.boot : this.d.key()).update(`${until}|${phone}`).digest();
    const head = Buffer.alloc(8);
    head.writeBigUInt64BE(BigInt(until));
    return Buffer.concat([head, mac]).toString('base64url');
  }
  /** `until`: the start of the token, in the open; the rest only as a proof. */
  known(phone: string, until: number, proof: string, transcript: Buffer): string | null {
    if (until !== 0 && until < Date.now()) return null;
    const token = this.sign(phone, until);
    return same(proof, castProof(token, transcript, 'phone')) ? token : null;
  }
}

/** One phone. */
class Line {
  private readonly reader = new FrameReader();
  private readonly ecdh = createECDH('prime256v1');
  private readonly pub: Buffer;
  private commit = '';
  private keys: CastKeys | null = null;
  private got = 0;
  private sent = 0;
  private step: 'commit' | 'pub' | 'hello' | 'ask' | 'open' | 'over' = 'commit';
  private view: CastView | null = null;
  private phone: CastPhone | null = null;
  private readonly abort = new AbortController();

  constructor(private readonly socket: Socket, private readonly d: CastDeps, private readonly all: CastReceiver) {
    this.pub = this.ecdh.generateKeys();
    socket.setTimeout(HELLO_MS, () => this.end());
    socket.on('error', () => {});
    socket.on('close', () => this.end());
    socket.on('data', (data: Buffer) => {
      const frames = this.reader.push(data);
      if (!frames) return this.end();
      for (const f of frames) if (this.step !== 'over') this.frame(f);
    });
  }

  private raw(b: Uint8Array): void {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(b.length);
    if (!this.socket.destroyed) this.socket.write(Buffer.concat([head, b]));
  }
  private say(kind: number, content: Uint8Array | object = new Uint8Array()): void {
    if (this.keys) this.raw(sealFrame(this.keys.mine, this.sent++, kind, content instanceof Uint8Array ? content : Buffer.from(JSON.stringify(content))));
  }

  private frame(f: Buffer): void {
    if (this.step === 'commit') {
      const m = obj(f);
      this.commit = text(m.commit, 64);
      this.raw(Buffer.from(JSON.stringify({ v: CAST_VERSION, name: this.d.name() ?? '', pub: this.pub.toString('base64url') })));
      this.step = 'pub';
      if (m.v !== CAST_VERSION) this.end();
      return;
    }
    if (this.step === 'pub') {
      const pub = key65(obj(f).pub);
      if (!pub || !same(createHash('sha256').update(pub).digest('base64url'), this.commit)) return this.end();
      try {
        this.keys = castKeys(this.ecdh, pub, this.pub, true);
      } catch {
        return this.end();
      }
      this.step = 'hello';
      return;
    }
    const plain = openFrame(this.keys!.theirs, this.got++, f);
    if (!plain) return this.end();
    const content = plain.subarray(1);
    if (plain[0] === FromPhone.BYE) return this.end();
    if (this.step === 'hello') return plain[0] === FromPhone.HELLO ? void this.hello(obj(content)) : this.end();
    if (this.step !== 'open' || !this.phone) return;
    if (plain[0] === FromPhone.CONFIG) return this.config(obj(content));
    if (plain[0] === FromPhone.VIDEO && content.length > 9) this.view?.video(content);
    if (plain[0] === FromPhone.SOUND && content.length > 8) this.view?.sound(content);
  }

  private async hello(m: Record<string, unknown>): Promise<void> {
    const { d, all, keys, socket } = this;
    const id = text(m.id, 64);
    const name = text(m.name, 64) || 'Phone';
    if (!id || d.name() === null) return this.end();
    this.step = 'ask';
    const refuse = (reason: CastRefusal) => {
      this.say(FromPc.STATE, { t: 'no', reason });
      this.step = 'over';
      socket.end();
    };
    if (!d.paid(text(m.badge, 2000), id)) return refuse('plan');
    let token = all.known(id, Number(m.until) || 0, text(m.proof, 64), keys!.transcript);
    const knew = token !== null;
    if (token === null) {
      this.say(FromPc.STATE, { t: 'ask' });
      socket.setTimeout(0);
      const answer = await all.ask({ name, ip: (socket.remoteAddress ?? '').replace(/^::ffff:/, ''), code: keys!.code }, this.abort.signal);
      if (this.step !== 'ask') return;
      if (answer === 'no' || answer === 'busy') return refuse(answer === 'no' ? 'denied' : 'busy');
      token = all.token(id, answer === 'always');
    }
    this.phone = { id, name, kind: m.kind === 'ios' ? 'ios' : 'android' };
    this.reader.max = MAX_FRAME;
    this.step = 'open';
    // A still screen says nothing for a long time.
    socket.setTimeout(0);
    socket.setKeepAlive(true, 5000);
    this.say(FromPc.STATE, { t: 'ok', token, ...(knew ? { proof: castProof(token, keys!.transcript, 'pc') } : {}) });
  }

  private config(m: Record<string, unknown>): void {
    const n = (v: unknown, max: number) => (Number.isInteger(v) && (v as number) > 0 && (v as number) <= max ? (v as number) : 0);
    const sound = typeof m.sound === 'object' && m.sound !== null ? (m.sound as Record<string, unknown>) : null;
    const c: CastConfig = { width: n(m.width, 8192), height: n(m.height, 8192), turn: m.turn === 90 || m.turn === 180 || m.turn === 270 ? m.turn : 0, sound: sound && n(sound.rate, 96_000) && n(sound.channels, 2) ? { rate: sound.rate as number, channels: sound.channels as number } : null };
    if (!c.width || !c.height) return this.end();
    this.view ??= this.d.open(this.phone!, {
      shown: (count) => {
        const b = Buffer.alloc(4);
        b.writeUInt32BE(count >>> 0);
        this.say(FromPc.ACK, b);
      },
      key: () => this.say(FromPc.KEY),
      closed: () => {
        this.view = null;
        this.end();
      },
    });
    this.view.config(c);
  }

  end(): void {
    if (this.step === 'over' && this.socket.destroyed) return;
    if (this.keys && !this.socket.destroyed) this.say(FromPc.BYE);
    this.step = 'over';
    this.abort.abort();
    this.socket.destroySoon();
    const view = this.view;
    this.view = null;
    view?.close();
  }
}
