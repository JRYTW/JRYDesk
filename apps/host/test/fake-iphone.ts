import { createCipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from 'node:crypto';
import dgram from 'node:dgram';
import net from 'node:net';
import { Core } from '../src/main/airplay/core.ts';
import { readPlist, writePlist, type Plist } from '../src/main/airplay/plist.ts';

const raw = (k: KeyObject) => Buffer.from((k.export({ format: 'jwk' }) as { x: string }).x, 'base64url');
const from = (crv: string, x: Buffer) => createPublicKey({ key: { kty: 'OKP', crv, x: x.toString('base64url') }, format: 'jwk' });
const sha = (...p: (Buffer | string)[]) => p.reduce((h, x) => h.update(x), createHash('sha512')).digest();

/** Does what an iPhone does, in the same order. */
export class FakePhone {
  private socket!: net.Socket;
  private left: Buffer = Buffer.alloc(0);
  private wake: (() => void) | null = null;
  private n = 0;
  private key!: Buffer;
  private readonly iv = randomBytes(16);
  private cipher!: ReturnType<typeof createCipheriv>;
  private video!: net.Socket;
  private readonly clock = dgram.createSocket('udp4');
  readonly udp = dgram.createSocket('udp4');
  ports = { data: 0, control: 0 };
  clocks = 0;
  resent: number[] = [];
  closed = false;
  info: Record<string, Plist> = {};
  constructor(private readonly port: number, private readonly core: Core, readonly identity = generateKeyPairSync('ed25519'), readonly name = 'iPhone 測試') {}

  async ask(method: string, url: string, body: Buffer = Buffer.alloc(0), type = 'application/x-apple-binary-plist'): Promise<{ code: number; body: Buffer }> {
    this.socket.write(Buffer.concat([Buffer.from(`${method} ${url} RTSP/1.0\r\nCSeq: ${this.n++}\r\nUser-Agent: AirPlay/870.14.1\r\n${body.length ? `Content-Type: ${type}\r\nContent-Length: ${body.length}\r\n` : ''}\r\n`), body]));
    for (;;) {
      const end = this.left.indexOf('\r\n\r\n');
      if (end >= 0) {
        const head = this.left.toString('latin1', 0, end);
        const size = Number(/content-length: (\d+)/i.exec(head)?.[1] ?? 0);
        if (this.left.length >= end + 4 + size) {
          const out = { code: Number(head.split(' ')[1]), body: this.left.subarray(end + 4, end + 4 + size) };
          this.left = this.left.subarray(end + 4 + size);
          return out;
        }
      }
      if (this.closed) throw new Error('closed');
      await new Promise<void>((r) => (this.wake = r));
    }
  }

  async connect(liar = false): Promise<void> {
    this.socket = net.connect(this.port, '127.0.0.1');
    this.socket.on('data', (d: Buffer) => {
      this.left = Buffer.concat([this.left, d]);
      this.wake?.();
    });
    this.socket.on('error', () => {});
    this.socket.on('close', () => {
      this.closed = true;
      this.wake?.();
    });
    await new Promise((r) => this.socket.once('connect', r));
    this.info = readPlist((await this.ask('GET', '/info')).body) as Record<string, Plist>;
    const theirEd = (await this.ask('POST', '/pair-setup', randomBytes(32), 'application/octet-stream')).body;
    const x = generateKeyPairSync('x25519');
    const mine = raw(x.publicKey);
    const first = (await this.ask('POST', '/pair-verify', Buffer.concat([Buffer.from([1, 0, 0, 0]), mine, raw(this.identity.publicKey)]), 'application/octet-stream')).body;
    const theirs = first.subarray(0, 32);
    const secret = diffieHellman({ privateKey: x.privateKey, publicKey: from('X25519', theirs) });
    const c = createCipheriv('aes-128-ctr', sha('Pair-Verify-AES-Key', secret).subarray(0, 16), sha('Pair-Verify-AES-IV', secret).subarray(0, 16));
    if (!verify(null, Buffer.concat([theirs, mine]), from('Ed25519', theirEd), c.update(first.subarray(32)))) throw new Error('the PC is not who it says');
    const seal = c.update(sign(null, Buffer.concat([mine, theirs]), liar ? generateKeyPairSync('ed25519').privateKey : this.identity.privateKey));
    await this.ask('POST', '/pair-verify', Buffer.concat([Buffer.from([0, 0, 0, 0]), seal]), 'application/octet-stream');
    const hello = Buffer.from('46504c590301010000000004020003bb', 'hex');
    if ((await this.ask('POST', '/fp-setup', hello, 'application/octet-stream')).body.length !== 142) throw new Error('fp 1');
    const message = Buffer.concat([Buffer.from('46504c5903010300000000980', 'hex'), randomBytes(152)]).subarray(0, 164);
    message[12] = 0;
    const m3 = Buffer.concat([message, Buffer.alloc(164 - message.length)]);
    if (!(await this.ask('POST', '/fp-setup', m3, 'application/octet-stream')).body.subarray(12).equals(m3.subarray(144))) throw new Error('fp 2');
    const ekey = randomBytes(72);
    this.key = sha(this.core.sessionKey(m3, ekey), secret).subarray(0, 16);
    await new Promise<void>((r) => this.clock.bind(0, '127.0.0.1', r));
    this.clock.on('message', (m, who) => {
      this.clocks++;
      const a = Buffer.alloc(32);
      a.writeUInt32BE(0x80d30007);
      m.copy(a, 8, 24, 32);
      this.clock.send(a, who.port, who.address);
    });
    const r = await this.ask('SETUP', 'rtsp://pc/1', writePlist({ ekey, eiv: this.iv, deviceID: 'AA:BB:CC:DD:EE:01', name: this.name, model: 'iPhone17,1', timingProtocol: 'NTP', timingPort: this.clock.address().port }));
    if (r.code !== 200) throw new Error(`setup ${r.code}`);
  }

  async mirror(): Promise<void> {
    const id = (1n << 63n) + 12345n;
    const r = readPlist((await this.ask('SETUP', 'rtsp://pc/1', writePlist({ streams: [{ type: 110, streamConnectionID: id }] }))).body) as { streams: { dataPort: number }[] };
    this.cipher = createCipheriv('aes-128-ctr', sha(`AirPlayStreamKey${id}`, this.key).subarray(0, 16), sha(`AirPlayStreamIV${id}`, this.key).subarray(0, 16));
    this.video = net.connect(r.streams[0]!.dataPort, '127.0.0.1');
    this.video.on('error', () => {});
    await new Promise((x) => this.video.once('connect', x));
    await this.ask('RECORD', 'rtsp://pc/1');
  }

  private packet(kind: number, body: Buffer): void {
    const head = Buffer.alloc(128);
    head.writeUInt32LE(body.length);
    head[4] = kind;
    this.video.write(Buffer.concat([head, body]));
  }
  about(sps: Buffer, pps: Buffer): void {
    const n = (v: number) => Buffer.from([v >> 8, v & 255]);
    this.packet(1, Buffer.concat([Buffer.from([1, sps[1]!, sps[2]!, sps[3]!, 0xff, 0xe1]), n(sps.length), sps, Buffer.from([1]), n(pps.length), pps]));
  }
  picture(...nals: Buffer[]): void {
    this.packet(0, this.cipher.update(Buffer.concat(nals.flatMap((x) => {
      const n = Buffer.alloc(4);
      n.writeUInt32BE(x.length);
      return [n, x];
    }))));
  }

  async listen(ct: number): Promise<void> {
    await new Promise<void>((r) => this.udp.bind(0, '127.0.0.1', r));
    this.udp.on('message', (m) => this.resent.push(m.readUInt16BE(4)));
    const r = readPlist((await this.ask('SETUP', 'rtsp://pc/1', writePlist({ streams: [{ type: 96, ct, spf: 480, sr: 44100, controlPort: this.udp.address().port }] }))).body) as { streams: { dataPort: number; controlPort: number }[] };
    this.ports = { data: r.streams[0]!.dataPort, control: r.streams[0]!.controlPort };
  }
  sound(seq: number, packet: Buffer, again = false): void {
    const head = Buffer.alloc(12);
    head.writeUInt16BE(0x8060);
    head.writeUInt16BE(seq & 0xffff, 2);
    const n = packet.length - (packet.length % 16);
    const c = createCipheriv('aes-128-cbc', this.key, this.iv).setAutoPadding(false);
    const m = Buffer.concat([head, c.update(packet.subarray(0, n)), packet.subarray(n)]);
    this.udp.send(again ? Buffer.concat([Buffer.from([0x80, 0xd6, 0, 1]), m]) : m, again ? this.ports.control : this.ports.data, '127.0.0.1');
  }

  end(): void {
    this.socket.destroy();
    this.video?.destroy();
    this.clock.close();
    this.udp.close();
  }
}
