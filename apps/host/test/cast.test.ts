import { createECDH, createHash } from 'node:crypto';
import net from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { castKeys, castProof, CastReceiver, FrameReader, FromPc, FromPhone, openFrame, sealFrame, type CastConfig, type CastDeps, type CastKeys, type CastViewEvents } from '../src/main/cast.ts';

const ec = (byte: number) => {
  const e = createECDH('prime256v1');
  e.setPrivateKey(Buffer.alloc(32, byte));
  return e;
};

/** Cast.kt and Cast.swift check the same values. */
test('both sides get the keys that the apps get', () => {
  const [phone, pc] = [ec(7), ec(9)];
  const a = castKeys(phone, phone.getPublicKey(), pc.getPublicKey(), false);
  const b = castKeys(pc, phone.getPublicKey(), pc.getPublicKey(), true);
  expect(a.mine.equals(b.theirs) && a.theirs.equals(b.mine) && a.code === b.code).toBe(true);
  const token = Buffer.alloc(40, 3).toString('base64url');
  expect({
    code: a.code, up: a.mine.toString('hex'), down: a.theirs.toString('hex'),
    proof: castProof(token, a.transcript, 'phone'), frame: sealFrame(a.mine, 258, 3, Buffer.from('hello')).toString('hex'),
  }).toMatchInlineSnapshot(`
    {
      "code": "9760",
      "down": "0706d1bccd9ac0e6d34864116907299549b4e955fb3abe2652cc8473cc519703",
      "frame": "30012db56a2665e9efc483cab304dc4316d481e7bdd4",
      "proof": "oCrdHqWwZZvMlZAemuiQDreHU2HaLk1BZJnnzUVZBsU",
      "up": "27aefa1e0de25ec05013f06f0bb5527c65d31f0be6815be9f25d6eba0bf643dc",
    }
  `);
  expect(openFrame(b.theirs, 258, sealFrame(a.mine, 258, 3, Buffer.from('hello')))?.toString('latin1')).toBe('\x03hello');
  expect(openFrame(b.theirs, 259, sealFrame(a.mine, 258, 3, Buffer.from('hello')))).toBeNull();
});

test('frames survive any cut', () => {
  const r = new FrameReader();
  const all = Buffer.concat([1, 5, 300].map((n) => Buffer.concat([Buffer.from([0, 0, n >> 8, n & 255]), Buffer.alloc(n, n)])));
  const got: number[] = [];
  for (let i = 0; i < all.length; i += 3) for (const f of r.push(all.subarray(i, i + 3))!) got.push(f.length);
  expect(got).toEqual([1, 5, 300]);
  expect(new FrameReader().push(Buffer.from([1, 0, 0, 0]))).toBeNull();
});

class Phone {
  readonly own = ec(7);
  readonly states: Record<string, unknown>[] = [];
  readonly frames: Buffer[] = [];
  closed = false;
  keys: CastKeys | null = null;
  private n = 0;
  private r = 0;
  private readonly reader = new FrameReader();
  private readonly socket: net.Socket;
  constructor(port: number, private readonly more: object, lie = false) {
    const pub = this.own.getPublicKey();
    this.socket = net.connect(port, '127.0.0.1', () => this.raw({ v: 1, commit: createHash('sha256').update(lie ? 'x' : pub).digest('base64url') }));
    this.socket.on('error', () => {});
    this.socket.on('close', () => (this.closed = true));
    this.socket.on('data', (d: Buffer) => {
      for (const f of this.reader.push(d) ?? []) {
        if (this.keys) {
          const p = openFrame(this.keys.theirs, this.r++, f)!;
          if (p[0] === FromPc.STATE) this.states.push(JSON.parse(p.subarray(1).toString()) as Record<string, unknown>);
          else this.frames.push(p);
          continue;
        }
        this.raw({ pub: pub.toString('base64url') });
        this.keys = castKeys(this.own, pub, Buffer.from((JSON.parse(f.toString()) as { pub: string }).pub, 'base64url'), false);
        const extra = typeof this.more === 'function' ? (this.more as (k: CastKeys) => object)(this.keys) : this.more;
        this.say(FromPhone.HELLO, Buffer.from(JSON.stringify({ id: 'phone-1', name: '我的手機', kind: 'android', badge: 'ok', ...extra })));
      }
    });
  }
  private raw(o: object | Buffer): void {
    const b = Buffer.isBuffer(o) ? o : Buffer.from(JSON.stringify(o));
    const h = Buffer.alloc(4);
    h.writeUInt32BE(b.length);
    this.socket.write(Buffer.concat([h, b]));
  }
  say(kind: number, b: Buffer): void {
    this.raw(sealFrame(this.keys!.mine, this.n++, kind, b));
  }
  close = () => this.socket.destroy();
}

const until = async (what: () => unknown) => {
  for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(what()).toBeTruthy();
};
let made: CastReceiver[] = [];
afterEach(() => {
  made.forEach((r) => r.stop());
  made = [];
});
async function receiver(answer: 'no' | 'once' | 'always') {
  const seen = { asked: [] as { name: string; code: string }[], configs: [] as CastConfig[], video: [] as Buffer[], closed: 0, on: null as CastViewEvents | null, key: 'k1' };
  const deps: CastDeps = {
    host: '127.0.0.1', name: () => 'PC', key: () => seen.key, paid: (b) => b === 'ok', changed() {},
    ask: async (w) => (seen.asked.push(w), answer),
    open: (_p, on) => ((seen.on = on), { config: (c) => seen.configs.push(c), video: (v) => seen.video.push(v), sound() {}, close: () => seen.closed++ }),
  };
  const r = new CastReceiver(deps);
  made.push(r);
  r.update();
  await until(() => r.port);
  return { r, seen, port: r.port! };
}

test('a phone asks, shows its screen, and is known the next time', async () => {
  const { seen, port, r } = await receiver('always');
  const a = new Phone(port, {});
  await until(() => a.states.length === 2);
  expect(a.states.map((s) => s.t)).toEqual(['ask', 'ok']);
  expect(seen.asked[0]!.code).toBe(a.keys!.code);
  a.say(FromPhone.CONFIG, Buffer.from(JSON.stringify({ width: 1080, height: 1920, turn: 90, sound: { rate: 48000, channels: 2 } })));
  a.say(FromPhone.VIDEO, Buffer.alloc(200_000, 1));
  await until(() => seen.video.length);
  expect(seen.configs).toEqual([{ width: 1080, height: 1920, turn: 90, sound: { rate: 48000, channels: 2 } }]);
  expect(seen.video[0]!.length).toBe(200_000);
  seen.on!.shown(1);
  seen.on!.key();
  await until(() => a.frames.length === 2);
  expect(a.frames.map((f) => [...f])).toEqual([[FromPc.ACK, 0, 0, 0, 1], [FromPc.KEY]]);
  a.close();
  await until(() => seen.closed === 1);
  const token = a.states[1]!.token as string;
  const again = (k: CastKeys) => ({ until: 0, proof: castProof(token, k.transcript, 'phone') });
  const b = new Phone(port, again);
  await until(() => b.states.length);
  expect(b.states[0]!.proof).toBe(castProof(token, b.keys!.transcript, 'pc'));
  expect(seen.asked.length).toBe(1);
  seen.key = 'k2';
  const c = new Phone(port, again);
  await until(() => c.states.length === 2);
  expect(seen.asked.length).toBe(2);
  r.stop();
  await until(() => b.closed && c.closed);
});

test('no, a free plan and a key that was not announced', async () => {
  const { port, seen } = await receiver('no');
  const a = new Phone(port, {});
  await until(() => a.closed);
  expect(a.states.at(-1)).toEqual({ t: 'no', reason: 'denied' });
  const b = new Phone(port, { badge: '' });
  await until(() => b.closed);
  expect(b.states).toEqual([{ t: 'no', reason: 'plan' }]);
  const c = new Phone(port, {}, true);
  await until(() => c.closed);
  expect(c.states).toEqual([]);
  expect(seen.asked.length).toBe(1);
});
