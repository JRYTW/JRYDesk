import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import dgram from 'node:dgram';
import net, { type Socket } from 'node:net';
import type { CastPhone, CastView, CastViewEvents } from '../cast.ts';
import type { Announced } from '../discovery.ts';
import { Core, RATE, type Sound } from './core.ts';
import { readPlist, Real, writePlist, type Plist } from './plist.ts';
import { REPLIES } from './replies.ts';
import { inOrder } from './sps.ts';

/**
 * This PC as an AirPlay receiver: iPhones, iPads and Macs show their screen here without any app.
 * The protocol follows UxPlay (https://github.com/FDH2/UxPlay, GPL-3.0), which has it from RPiPlay and others.
 * One connection carries the talk (RTSP), one the pictures, and three UDP ports the clock and the sound.
 */
const MODEL = 'AppleTV3,2';
const VERSION = '220.68';
/** Mirroring, sound and FairPlay; no videos by address, for which an app would send a link instead of its picture. */
const FEATURES = 0x5a7ffee6;
const SIZE = { width: 1920, height: 1080, fps: 60 };
const MAX_BODY = 1024 * 1024;
const MAX_PICTURE = 16 * 1024 * 1024;
const CLOCK_MS = 3000;
/** A phone says every two seconds that it is still there. */
const SILENT_MS = 30_000;
/** So many packets of sound may be ahead of a missing one (about 11 ms each). */
const WAIT_PACKETS = 9;
const START = Buffer.from([0, 0, 0, 1]);
const NOTHING = Buffer.from([0, 0x68, 0x34, 0]);

export interface AirPlayDeps {
  /** null: this PC is not to be found. */
  name(): string | null;
  /** 32 bytes, base64url; stays the same, a phone knows this PC by it. */
  key(): string;
  /** Path of airplay.wasm. */
  core: string;
  known(phone: string): boolean;
  remember(phone: string): void;
  ask(who: { name: string; ip: string; code: string }, signal: AbortSignal): Promise<'no' | 'once' | 'always'>;
  /** The window stays hidden until `reveal`. */
  open(phone: CastPhone, on: CastViewEvents): CastView & { reveal(): void };
  changed(): void;
  host?: string;
  port?: number;
}

const raw = (k: KeyObject) => Buffer.from((k.export({ format: 'jwk' }) as { x: string }).x, 'base64url');
const publicKey = (crv: 'X25519' | 'Ed25519', x: Buffer) => createPublicKey({ key: { kty: 'OKP', crv, x: x.toString('base64url') }, format: 'jwk' });
const sha512 = (...parts: (Buffer | string)[]) => parts.reduce((h, p) => h.update(p), createHash('sha512')).digest();
const dict = (v: Plist | null | undefined): Record<string, Plist> => (typeof v === 'object' && !Array.isArray(v) && !Buffer.isBuffer(v) && !(v instanceof Real) && v !== null ? v : {});
const num = (v: Plist | undefined): number => (typeof v === 'number' ? v : 0);
const words = (v: Plist | undefined, max: number) => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, max) : '');

export class AirPlay {
  private server: net.Server | null = null;
  private readonly guests = new Set<Guest>();
  private port: number | null = null;
  private named = '';
  secret!: { key: KeyObject; pub: Buffer; id: Buffer; pi: string };

  constructor(readonly d: AirPlayDeps) {}

  update(): void {
    const name = this.d.name();
    if (name === null) return this.stop();
    if (this.server) {
      if (name !== this.named) {
        this.named = name;
        this.d.changed();
      }
      return;
    }
    this.named = name;
    const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(this.d.key(), 'base64url')]), format: 'der', type: 'pkcs8' });
    const pub = raw(createPublicKey(key));
    const h = createHash('sha256').update(pub).digest();
    const id = Buffer.from(h.subarray(0, 6));
    // An address nobody else has: "made up here", for one device.
    id[0] = (id[0]! & 0xfc) | 2;
    const x = h.toString('hex', 8, 24);
    this.secret = { key, pub, id, pi: `${x.slice(0, 8)}-${x.slice(8, 12)}-4${x.slice(13, 16)}-8${x.slice(17, 20)}-${x.slice(20)}` };
    const server = (this.server = net.createServer({ noDelay: true }, (s) => {
      if (this.guests.size >= 6) return void s.destroy();
      const g = new Guest(s, this);
      this.guests.add(g);
      s.once('close', () => this.guests.delete(g));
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
    for (const g of [...this.guests]) g.end();
    if (this.port === null) return;
    this.port = null;
    this.d.changed();
  }

  /** Whoever comes again takes the place of the old connection. */
  only(guest: Guest): void {
    for (const g of [...this.guests]) if (g !== guest && g.device && g.device === guest.device) g.end();
  }

  get address(): string {
    return this.secret.id.toString('hex').toUpperCase().match(/../g)!.join(':');
  }
  private get features(): string {
    return `0x${FEATURES.toString(16).toUpperCase()},0x0`;
  }
  get text(): { airplay: string[]; raop: string[] } {
    const pk = this.secret.pub.toString('hex');
    return {
      airplay: [`deviceid=${this.address}`, `features=${this.features}`, 'pw=false', 'flags=0x4', `model=${MODEL}`, `pk=${pk}`, `pi=${this.secret.pi}`, `srcvers=${VERSION}`, 'vv=2'],
      raop: ['ch=2', 'cn=0,1,2,3', 'da=true', 'et=0,3,5', 'vv=2', `ft=${this.features}`, `am=${MODEL}`, 'md=0,1,2', 'rhd=5.6.0.0', 'pw=false', 'sf=0x4', 'sr=44100', 'ss=16', 'sv=false', 'tp=UDP', 'txtvers=1', `vs=${VERSION}`, 'vn=65537', `pk=${pk}`],
    };
  }

  /** What the network hears about it. */
  get services(): Announced[] {
    if (this.port === null) return [];
    const { airplay, raop } = this.text;
    return [
      { type: '_airplay._tcp.local', name: this.named, port: this.port, text: airplay },
      { type: '_raop._tcp.local', name: `${this.secret.id.toString('hex').toUpperCase()}@${this.named}`, port: this.port, text: raop },
    ];
  }

  about(qualifier: string): Plist {
    const list = (t: string[]) => Buffer.concat(t.map((s) => Buffer.concat([Buffer.from([Buffer.byteLength(s)]), Buffer.from(s)])));
    if (qualifier === 'txtAirPlay') return { txtAirPlay: list(this.text.airplay) };
    if (qualifier === 'txtRAOP') return { txtRAOP: list(this.text.raop) };
    const { width, height, fps } = SIZE;
    return {
      deviceID: this.address, macAddress: this.address, pk: this.secret.pub, features: FEATURES, name: this.named, pi: this.secret.pi, vv: 2, statusFlags: 68, keepAliveLowPower: true,
      sourceVersion: VERSION, keepAliveSendStatsAsBody: true, model: MODEL, initialVolume: new Real(0),
      audioLatencies: [100, 101].map((type) => ({ type, inputLatencyMicros: 0, audioType: 'default', outputLatencyMicros: false })),
      audioFormats: [100, 101].map((type) => ({ type, audioInputFormats: 0x3fffffc, audioOutputFormats: 0x3fffffc })),
      displays: [{
        uuid: 'e0ff8a27-6738-3d56-8a16-cc53aacee925', widthPhysical: 0, heightPhysical: 0, width, height, widthPixels: width, heightPixels: height,
        rotation: false, refreshRate: new Real(1 / fps), maxFPS: fps, overscanned: false, features: 14,
      }],
    };
  }
}

interface Asked { method: string; url: string; protocol: string; headers: Record<string, string>; body: Buffer }
interface Answer { code?: string; type?: string; body?: Buffer; headers?: Record<string, string> }

/** One phone. */
class Guest {
  private left: Buffer = Buffer.alloc(0);
  private busy = false;
  private readonly ip: string;
  private over = false;
  private readonly core: Core;
  private readonly abort = new AbortController();
  /** Its address, as it says; only to tell two connections of one phone from two phones. */
  device = '';
  /** Its key, once it has shown that it is its own. */
  private phone = '';
  private theirs: { x: Buffer; ed: Buffer; mine: Buffer; secret: Buffer } | null = null;
  private message: Buffer | null = null;
  private key: Buffer | null = null;
  private iv: Buffer | null = null;
  private info: CastPhone | null = null;
  private view: (CastView & { reveal(): void }) | null = null;
  private allowed = false;
  private clock: Clock | null = null;
  private pictures: Pictures | null = null;
  private sound: SoundLine | null = null;
  private volume = 1;

  constructor(private readonly socket: Socket, private readonly all: AirPlay) {
    this.ip = (socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    this.core = new Core(all.d.core);
    socket.setTimeout(SILENT_MS, () => this.end());
    socket.on('error', () => {});
    socket.on('close', () => this.end());
    socket.on('data', (d: Buffer) => this.read(d));
  }

  private read(d: Buffer): void {
    this.left = this.left.length ? Buffer.concat([this.left, d]) : d;
    if (this.left.length > MAX_BODY * 2) return this.end();
    if (!this.busy) void this.work();
  }

  /** One request after the other; some answers have to wait for a port. */
  private async work(): Promise<void> {
    this.busy = true;
    for (let q = this.next(); q && !this.over; q = this.next()) {
      let a: Answer | null;
      try {
        a = await this.answer(q);
      } catch {
        a = { code: '400 Bad Request' };
      }
      if (this.over) return;
      const out = {
        ...(q.headers.cseq ? { CSeq: q.headers.cseq } : {}), Server: `AirTunes/${VERSION}`, ...a?.headers,
        ...(a?.type ? { 'Content-Type': a.type } : {}), ...(a?.type || a?.body ? { 'Content-Length': String(a.body?.length ?? 0) } : {}),
      };
      this.socket.write(Buffer.concat([Buffer.from(`${q.protocol} ${a?.code ?? '200 OK'}\r\n${Object.entries(out).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`), a?.body ?? Buffer.alloc(0)]));
    }
    this.busy = false;
  }

  private next(): Asked | null {
    const end = this.left.indexOf('\r\n\r\n');
    if (end < 0) {
      if (this.left.length > 16_384) this.end();
      return null;
    }
    const [first = '', ...lines] = this.left.toString('latin1', 0, end).split('\r\n');
    const [method = '', url = '', protocol = ''] = first.split(' ');
    const headers = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]));
    const length = Number(headers['content-length'] ?? 0);
    if (!Number.isInteger(length) || length < 0 || length > MAX_BODY || !/^(RTSP|HTTP)\/1\.[01]$/.test(protocol)) {
      this.end();
      return null;
    }
    if (this.left.length < end + 4 + length) return null;
    const body = Buffer.from(this.left.subarray(end + 4, end + 4 + length));
    this.left = this.left.subarray(end + 4 + length);
    return { method, url, protocol, headers, body };
  }

  private answer(q: Asked): Answer | Promise<Answer> {
    const jack = { 'Audio-Jack-Status': 'connected; type=digital' };
    const path = q.url.split('?')[0]!;
    const bytes = (body: Buffer): Answer => ({ type: 'application/octet-stream', body, headers: jack });
    const list = (v: Plist, headers: Record<string, string> = jack): Answer => ({ type: 'application/x-apple-binary-plist', body: writePlist(v), headers });
    if (q.method === 'GET' && path === '/info') {
      const wanted = dict(readPlist(q.body)).qualifier;
      return list(this.all.about(Array.isArray(wanted) ? String(wanted[0]) : /txtAirPlay|txtRAOP/.exec(q.url)?.[0] ?? ''));
    }
    if (q.method === 'POST') {
      if (path === '/pair-setup') return q.body.length === 32 ? bytes(this.all.secret.pub) : { code: '400 Bad Request' };
      if (path === '/pair-verify') return this.meet(q.body, bytes);
      if (path === '/fp-setup') return this.introduce(q.body, bytes);
      return path === '/feedback' || path === '/audioMode' || path === '/command' ? { headers: jack } : { code: '404 Not Found' };
    }
    if (q.method === 'OPTIONS') return { headers: { ...jack, Public: 'SETUP, RECORD, FLUSH, TEARDOWN, OPTIONS, GET_PARAMETER, SET_PARAMETER' } };
    if (q.method === 'SETUP') return this.setup(dict(readPlist(q.body)), list);
    if (q.method === 'RECORD') return { headers: { 'Audio-Latency': '0', 'Audio-Jack-Status': 'connected; type=analog' } };
    if (q.method === 'GET_PARAMETER') return q.body.toString('latin1').startsWith('volume') ? { type: 'text/parameters', body: Buffer.from('volume: 0.000000\r\n'), headers: jack } : { headers: jack };
    if (q.method === 'SET_PARAMETER') {
      const m = /^volume: (-?[\d.]+)/.exec(q.body.toString('latin1', 0, 64));
      // From -30 (quiet) to 0; -144 is silence.
      if (m) this.volume = Number(m[1]) <= -100 ? 0 : 10 ** (Math.min(0, Number(m[1])) / 20);
      return { headers: jack };
    }
    if (q.method === 'FLUSH') {
      this.sound?.flush();
      return { headers: jack };
    }
    if (q.method === 'TEARDOWN') return this.teardown(dict(readPlist(q.body)), jack);
    return { code: '501 Not Implemented' };
  }

  /** Both show that they have the keys they name. */
  private meet(b: Buffer, bytes: (b: Buffer) => Answer): Answer {
    const cipher = (secret: Buffer, skip: number) => {
      const c = createCipheriv('aes-128-ctr', sha512('Pair-Verify-AES-Key', secret).subarray(0, 16), sha512('Pair-Verify-AES-IV', secret).subarray(0, 16));
      if (skip) c.update(Buffer.alloc(skip));
      return c;
    };
    if (b[0] === 1 && b.length === 68) {
      const x = Buffer.from(b.subarray(4, 36));
      const pair = generateKeyPairSync('x25519');
      const mine = raw(pair.publicKey);
      const secret = diffieHellman({ privateKey: pair.privateKey, publicKey: publicKey('X25519', x) });
      this.theirs = { x, ed: Buffer.from(b.subarray(36)), mine, secret };
      this.phone = '';
      return bytes(Buffer.concat([mine, cipher(secret, 0).update(sign(null, Buffer.concat([mine, x]), this.all.secret.key))]));
    }
    if (b[0] === 0 && b.length === 68 && this.theirs) {
      const { x, ed, mine, secret } = this.theirs;
      if (!verify(null, Buffer.concat([x, mine]), publicKey('Ed25519', ed), cipher(secret, 64).update(b.subarray(4)))) {
        this.end();
        return {};
      }
      this.phone = ed.toString('base64url');
      return bytes(Buffer.alloc(0));
    }
    return { code: '400 Bad Request' };
  }

  private introduce(b: Buffer, bytes: (b: Buffer) => Answer): Answer {
    if (b[4] !== 3) return { code: '501 Not Implemented' };
    if (b.length === 16 && REPLIES[b[14]!]) return bytes(REPLIES[b[14]!]!);
    if (b.length !== 164) return { code: '400 Bad Request' };
    this.message = Buffer.from(b);
    return bytes(Buffer.concat([Buffer.from('46504c590301040000000014', 'hex'), b.subarray(144)]));
  }

  private async setup(m: Record<string, Plist>, list: (v: Plist) => Answer): Promise<Answer> {
    const out: Record<string, Plist> = {};
    if (Buffer.isBuffer(m.ekey) && Buffer.isBuffer(m.eiv)) {
      if (!this.message || !this.theirs || !this.phone || m.ekey.length !== 72 || m.eiv.length !== 16) return { code: '400 Bad Request' };
      this.key = sha512(this.core.sessionKey(this.message, m.ekey), this.theirs.secret).subarray(0, 16);
      this.iv = m.eiv;
      this.device = words(m.deviceID, 64);
      this.info = { id: this.phone, name: words(m.name, 64) || words(m.model, 64) || 'iPhone', kind: 'ios' };
      this.all.only(this);
      this.clock ??= new Clock(this.ip, num(m.timingPort));
      out.eventPort = 0;
      out.timingPort = await this.clock.open();
      void this.welcome(this.info);
    }
    if (Array.isArray(m.streams)) {
      const streams: Plist[] = [];
      for (const s of m.streams.map(dict)) {
        const one = await this.stream(s);
        if (!one) return { code: '400 Bad Request' };
        streams.push(one);
      }
      out.streams = streams;
    }
    return list(out);
  }

  private async stream(s: Record<string, Plist>): Promise<Plist | null> {
    const { key, iv } = this;
    if (!key || !iv) return null;
    if (s.type === 110 && (typeof s.streamConnectionID === 'number' || typeof s.streamConnectionID === 'bigint')) {
      this.pictures?.close();
      this.pictures = new Pictures(this.ip, key, String(s.streamConnectionID), {
        size: () => this.show({ width: SIZE.width, height: SIZE.height, turn: 0, sound: { rate: RATE, channels: 2 }, live: true }),
        picture: (d) => this.view?.video(d),
        lost: () => this.end(),
      });
      return { type: 110, dataPort: await this.pictures.open(this.all.d.host) };
    }
    if (s.type === 96) {
      const kind: Sound | null = s.ct === 8 ? 'eld' : s.ct === 4 ? 'aac' : s.ct === 2 ? 'alac' : null;
      if (!kind || !this.core.open(kind)) return null;
      this.sound?.close();
      this.sound = new SoundLine(this.ip, key, iv, num(s.controlPort), (packet) => {
        const pcm = this.core.decode(packet);
        if (!pcm.length || !this.allowed) return;
        // Sound alone: a small window says whose it is.
        if (!this.view && !this.pictures) this.show({ width: 480, height: 270, turn: 0, sound: { rate: RATE, channels: 2 }, live: true, only: 'sound' });
        if (this.volume !== 1) for (let i = 0; i < pcm.length; i++) pcm[i] = pcm[i]! * this.volume;
        this.view?.sound(Buffer.concat([Buffer.alloc(8), Buffer.from(pcm.buffer)]));
      });
      const { data, control } = await this.sound.open(this.all.d.host);
      return { type: 96, dataPort: data, controlPort: control };
    }
    return null;
  }

  /** The phone is told yes at once, because it does not wait for long; until somebody here says so, nothing is to be seen. */
  private async welcome(phone: CastPhone): Promise<void> {
    if (this.allowed) return;
    const { d } = this.all;
    if (!d.known(phone.id)) {
      const answer = await d.ask({ name: phone.name, ip: this.ip, code: '' }, this.abort.signal);
      if (this.over) return;
      if (answer === 'no') return this.end();
      if (answer === 'always') d.remember(phone.id);
    }
    this.allowed = true;
    this.view?.reveal();
  }

  private show(c: Parameters<CastView['config']>[0]): void {
    if (this.over || !this.info) return;
    if (!this.view) {
      this.view = this.all.d.open(this.info, {
        shown: () => {},
        // A phone sends a whole picture only at the start.
        key: () => {},
        closed: () => {
          this.view = null;
          this.end();
        },
      });
      if (this.allowed) this.view.reveal();
    }
    this.view.config(c);
  }

  private teardown(m: Record<string, Plist>, headers: Record<string, string>): Answer {
    const types = Array.isArray(m.streams) ? m.streams.map((s) => dict(s).type) : [96, 110];
    if (types.includes(96)) {
      this.sound?.close();
      this.sound = null;
    }
    if (types.includes(110)) {
      this.pictures?.close();
      this.pictures = null;
    }
    if (!this.pictures) {
      const { view } = this;
      this.view = null;
      view?.close();
    }
    if (!Array.isArray(m.streams)) setImmediate(() => this.end());
    return { headers: { ...headers, Connection: 'close' } };
  }

  end(): void {
    if (this.over) return;
    this.over = true;
    this.abort.abort();
    this.pictures?.close();
    this.sound?.close();
    this.clock?.close();
    this.socket.destroySoon();
    const { view } = this;
    this.view = null;
    view?.close();
  }
}

const bound = (s: dgram.Socket, host?: string) =>
  new Promise<number>((resolve, reject) => {
    s.once('error', reject);
    s.bind(0, host, () => resolve(s.address().port));
  });

/** A phone expects to be asked for the time every few seconds. */
class Clock {
  private readonly socket = dgram.createSocket('udp4');
  private readonly packet = Buffer.alloc(32);
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly ip: string, private readonly port: number) {
    this.packet.writeUInt32BE(0x80d20007);
    this.socket.on('error', () => {});
    this.socket.on('message', (m) => m.length >= 32 && m.copy(this.packet, 8, 24, 32));
  }

  async open(): Promise<number> {
    if (this.timer) return this.socket.address().port;
    const port = await bound(this.socket);
    this.timer = setInterval(() => this.ask(), CLOCK_MS);
    this.ask();
    return port;
  }

  private ask(): void {
    if (!this.port) return;
    const now = Date.now();
    this.packet.writeUInt32BE((Math.floor(now / 1000) + 2_208_988_800) >>> 0, 24);
    this.packet.writeUInt32BE(Math.floor(((now % 1000) / 1000) * 2 ** 32), 28);
    this.socket.send(this.packet, this.port, this.ip);
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.socket.close();
  }
}

interface PictureEvents { size(): void; picture(d: Buffer): void; lost(): void }

/** H.264: 128 bytes in the open, then one picture, AES-CTR over all of them. */
class Pictures {
  private readonly server: net.Server;
  private socket: Socket | null = null;
  private parts: Buffer[] = [];
  private have = 0;
  private readonly cipher;
  /** Parameters that belong in front of the next picture. */
  private about: Buffer | null = null;
  private closed = false;

  constructor(ip: string, key: Buffer, id: string, private readonly on: PictureEvents) {
    this.cipher = createDecipheriv('aes-128-ctr', sha512(`AirPlayStreamKey${id}`, key).subarray(0, 16), sha512(`AirPlayStreamIV${id}`, key).subarray(0, 16));
    this.server = net.createServer({ noDelay: true }, (s) => {
      if (this.socket || (s.remoteAddress ?? '').replace(/^::ffff:/, '') !== ip) return void s.destroy();
      this.socket = s;
      s.on('error', () => {});
      s.on('close', () => !this.closed && this.on.lost());
      s.on('data', (d: Buffer) => this.read(d));
    });
    this.server.on('error', () => {});
  }

  open(host = '0.0.0.0'): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, host, () => resolve((this.server.address() as net.AddressInfo).port));
    });
  }

  private read(d: Buffer): void {
    this.parts.push(d);
    this.have += d.length;
    while (!this.closed && this.have >= 128) {
      if (this.parts[0]!.length < 128) this.parts = [Buffer.concat(this.parts)];
      const size = this.parts[0]!.readUInt32LE(0);
      if (size > MAX_PICTURE) return this.on.lost();
      if (this.have < 128 + size) return;
      const all = this.parts.length > 1 ? Buffer.concat(this.parts) : this.parts[0]!;
      this.parts = all.length > 128 + size ? [all.subarray(128 + size)] : [];
      this.have -= 128 + size;
      this.packet(all.subarray(0, 128), all.subarray(128, 128 + size));
    }
  }

  private packet(head: Buffer, body: Buffer): void {
    if (head[4] === 1) {
      if (body.length < 11 || body.toString('latin1', 4, 8) === 'hvc1') return void (body.length && this.on.lost());
      const sps = body.readUInt16BE(6);
      if (sps + 11 > body.length) return;
      const pps = body.readUInt16BE(sps + 9);
      this.about = Buffer.concat([START, inOrder(body.subarray(8, 8 + sps)), START, body.subarray(sps + 11, sps + 11 + pps)]);
      return this.on.size();
    }
    if (head[4] !== 0 || !body.length) return;
    const plain = this.cipher.update(body);
    let key = false;
    for (let at = 0; at < plain.length; ) {
      const n = at + 4 <= plain.length ? plain.readUInt32BE(at) : 0;
      // Not a picture: the key is wrong, and everything after it would be, too.
      if (!n || at + 4 + n > plain.length || plain[at + 4]! & 0x80) return this.on.lost();
      START.copy(plain, at);
      if ((plain[at + 4]! & 31) === 5) key = true;
      at += 4 + n;
    }
    const lead = Buffer.alloc(9);
    lead[0] = key ? 1 : 0;
    lead.writeBigUInt64BE(process.hrtime.bigint() / 1000n, 1);
    this.on.picture(Buffer.concat([lead, ...(this.about ? [this.about] : []), plain]));
    this.about = null;
  }

  close(): void {
    this.closed = true;
    this.server.close();
    this.socket?.destroy();
  }
}

/** Sound comes in numbered packets; a missing one is asked for once, and not waited for long. */
class SoundLine {
  private readonly data = dgram.createSocket('udp4');
  private readonly control = dgram.createSocket('udp4');
  private readonly waiting = new Map<number, Buffer>();
  private next: number | null = null;
  private asked = -1;
  private count = 0;
  private closed = false;

  constructor(private readonly ip: string, private readonly key: Buffer, private readonly iv: Buffer, private readonly port: number, private readonly play: (packet: Buffer) => void) {
    for (const s of [this.data, this.control]) s.on('error', () => {});
    this.data.on('message', (m, from) => from.address === ip && this.packet(m));
    // Sent again: the packet as it was, behind four bytes.
    this.control.on('message', (m, from) => from.address === ip && (m[1]! & 0x7f) === 0x56 && this.packet(m.subarray(4)));
  }

  async open(host?: string): Promise<{ data: number; control: number }> {
    return { data: await bound(this.data, host), control: await bound(this.control, host) };
  }

  private packet(m: Buffer): void {
    if (this.closed || m.length <= 12) return;
    const n = m.readUInt16BE(2);
    this.next ??= n;
    const ahead = (n - this.next + 0x10000) & 0xffff;
    // Long ago; or so far away that it is a new beginning.
    if (ahead > 0x8000) return;
    if (ahead > 200) {
      this.waiting.clear();
      this.next = n;
    }
    this.waiting.set(n, m);
    for (;;) {
      const now = this.waiting.get(this.next);
      if (now) {
        this.waiting.delete(this.next);
        this.next = (this.next + 1) & 0xffff;
        this.open_(now.subarray(12));
      } else if (this.waiting.size > WAIT_PACKETS) this.next = (this.next + 1) & 0xffff;
      else break;
    }
    if (this.waiting.size && this.asked !== this.next && this.port) {
      this.asked = this.next;
      let missing = 1;
      while (!this.waiting.has((this.next + missing) & 0xffff)) missing++;
      const q = Buffer.from([0x80, 0xd5, 0, 0, 0, 0, 0, 0]);
      q.writeUInt16BE(this.count++ & 0xffff, 2);
      q.writeUInt16BE(this.next, 4);
      q.writeUInt16BE(missing, 6);
      this.control.send(q, this.port, this.ip);
    }
  }

  private open_(body: Buffer): void {
    if (body.equals(NOTHING)) return;
    const sealed = body.length - (body.length % 16);
    const c = createDecipheriv('aes-128-cbc', this.key, this.iv).setAutoPadding(false);
    this.play(Buffer.concat([c.update(body.subarray(0, sealed)), body.subarray(sealed)]));
  }

  flush(): void {
    this.waiting.clear();
    this.next = null;
  }

  close(): void {
    this.closed = true;
    this.data.close();
    this.control.close();
  }
}
