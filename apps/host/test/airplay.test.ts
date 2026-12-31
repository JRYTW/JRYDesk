import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AirPlay, type AirPlayDeps } from '../src/main/airplay/airplay.ts';
import { Core } from '../src/main/airplay/core.ts';
import { readPlist, Real, writePlist } from '../src/main/airplay/plist.ts';
import { inOrder } from '../src/main/airplay/sps.ts';
import type { CastViewEvents } from '../src/main/cast.ts';
import { FakePhone } from './fake-iphone.ts';

const file = path.join(import.meta.dirname, '../assets/airplay.wasm');
const tone = path.join(import.meta.dirname, 'tone.eld');
/** 640 x 1360, baseline, nothing about the order. */
const BITS = `11011010000000101000000000101010111001`;
const SPS = Buffer.concat([Buffer.from('6742c01f', 'hex'), Buffer.from(BITS.padEnd(Math.ceil(BITS.length / 8) * 8, '0').match(/.{8}/g)!.map((b) => parseInt(b, 2)))]);
const PPS = Buffer.from('68cb83cb20', 'hex');
const KEY = Buffer.from('65888040ffde', 'hex');
const DELTA = Buffer.from('419a2104ff', 'hex');

describe('property lists', () => {
  it('come back as they were', () => {
    const v = { a: 1, big: 2n ** 63n + 5n, s: 'iPhone', w: '測試機 📱', b: Buffer.from([1, 2, 3]), yes: true, no: false, list: [{ type: 110 }, 70_000, 2 ** 40], long: 'x'.repeat(300) };
    expect(readPlist(writePlist(v))).toEqual(v);
    expect(readPlist(writePlist({ r: new Real(1 / 60) }))).toEqual({ r: 1 / 60 });
  });
  it('nonsense is refused', () => {
    const good = writePlist({ a: [1, 'b'] });
    expect(readPlist(Buffer.alloc(100))).toBeNull();
    for (let i = 8; i < good.length; i++) {
      const bad = Buffer.from(good);
      bad[i]! ^= 0xff;
      readPlist(bad);
    }
    // A list that holds itself.
    expect(readPlist(Buffer.concat([Buffer.from('bplist00'), Buffer.from([0xa1, 0]), Buffer.from([8]), Buffer.from([0, 0, 0, 0, 0, 0, 1, 1]), Buffer.from('0000000000000001', 'hex'), Buffer.alloc(8), Buffer.from('000000000000000a', 'hex')]))).toBeNull();
  });
});

describe('parameters of the picture', () => {
  it('say that pictures come in order, once', () => {
    const out = inOrder(SPS);
    expect(out.equals(SPS)).toBe(false);
    expect(inOrder(out).equals(out)).toBe(true);
    expect(inOrder(Buffer.from([0x67, 1])).toString('hex')).toBe('6701');
  });
});

describe.skipIf(!existsSync(file))('AirPlay', () => {
  const open: { stop(): void }[] = [];
  afterEach(() => open.splice(0).forEach((x) => x.stop()));
  const start = async (more: Partial<AirPlayDeps> = {}) => {
    const seen = { config: [] as unknown[], video: [] as Buffer[], sound: [] as Buffer[], shown: 0, closed: 0, on: null as CastViewEvents | null, asked: [] as string[], known: new Set<string>() };
    let ready: () => void;
    const up = new Promise<void>((r) => (ready = r));
    const a = new AirPlay({
      name: () => 'PC', key: () => Buffer.alloc(32, 7).toString('base64url'), core: file, host: '127.0.0.1',
      known: (p) => seen.known.has(p), remember: (p) => void seen.known.add(p),
      ask: async (who) => (seen.asked.push(who.name), 'always'),
      open: (_p, on) => ((seen.on = on), { config: (c) => void seen.config.push(c), video: (d) => void seen.video.push(d), sound: (d) => void seen.sound.push(d), reveal: () => void seen.shown++, close: () => void seen.closed++ }),
      changed: () => ready(), ...more,
    });
    open.push(a);
    a.update();
    await up;
    const phone = (id?: FakePhone['identity']) => {
      const p = new FakePhone(a.services[0]!.port, new Core(file), id);
      open.push({ stop: () => p.end() });
      return p;
    };
    return { a, seen, phone };
  };
  const until = (f: () => boolean) => vi.waitFor(() => expect(f()).toBe(true), { timeout: 4000, interval: 10 });

  it('shows the screen, after one question', async () => {
    const { a, seen, phone } = await start();
    expect(a.services.map((s) => s.type)).toEqual(['_airplay._tcp.local', '_raop._tcp.local']);
    expect(a.services[0]!.text).toContain('features=0x5A7FFEE6,0x0');
    const p = phone();
    await p.connect();
    expect(p.info).toMatchObject({ name: 'PC', model: 'AppleTV3,2', features: 0x5a7ffee6 });
    await p.mirror();
    p.about(SPS, PPS);
    p.picture(KEY);
    for (let i = 0; i < 20; i++) p.picture(Buffer.concat([DELTA, Buffer.alloc(i * 7, i + 1)]), DELTA);
    await until(() => seen.video.length === 21);
    expect(seen.asked).toEqual(['iPhone 測試']);
    expect(seen.shown).toBeGreaterThan(0);
    const start4 = Buffer.from([0, 0, 0, 1]);
    expect(seen.video[0]![0]).toBe(1);
    expect(seen.video[0]!.subarray(9).equals(Buffer.concat([start4, inOrder(SPS), start4, PPS, start4, KEY]))).toBe(true);
    expect(seen.video[5]!.subarray(9).equals(Buffer.concat([start4, DELTA, Buffer.alloc(28, 5), start4, DELTA]))).toBe(true);
    await until(() => p.clocks > 0);
    expect((await p.ask('POST', '/feedback')).code).toBe(200);
    // The window is closed on the PC.
    seen.on!.closed();
    await until(() => p.closed);
    const again = phone(p.identity);
    await again.connect();
    await again.mirror();
    again.about(SPS, PPS);
    again.picture(KEY);
    await until(() => seen.video.length === 22);
    expect(seen.asked.length).toBe(1);
    await again.ask('TEARDOWN', 'rtsp://pc/1', writePlist({ streams: [{ type: 110 }] }));
    expect(seen.closed).toBe(1);
  });

  it('nothing is seen without a yes, and a stranger cannot borrow a key', async () => {
    const { seen, phone } = await start({ ask: async () => 'no' });
    const p = phone();
    await p.connect().catch(() => {});
    await until(() => p.closed);
    expect(seen.shown).toBe(0);
    const liar = phone();
    await expect(liar.connect(true)).rejects.toThrow();
    expect(seen.shown).toBe(0);
  });

  it.skipIf(!existsSync(tone))('plays AAC-ELD, also when packets are late or lost', async () => {
    const all = readFileSync(tone);
    const packets: Buffer[] = [];
    for (let at = 0; at < all.length; ) {
      const n = all.readUInt16BE(at);
      packets.push(all.subarray(at + 2, at + 2 + n));
      at += 2 + n;
    }
    const { seen, phone } = await start();
    const p = phone();
    await p.connect();
    await p.mirror();
    p.about(SPS, PPS);
    p.picture(KEY);
    await p.listen(8);
    await until(() => seen.video.length === 1);
    for (let i = 0; i < 60; i++) {
      // Around the end of the numbers; 10 comes late, 20 never.
      if (i !== 10 && i !== 20) p.sound(65_500 + i, packets[i]!);
      if (i === 12) p.sound(65_510, packets[10]!, true);
      await new Promise((r) => setTimeout(r, 2));
    }
    await until(() => seen.sound.length >= 58);
    expect(p.resent).toContain(65_510);
    const pcm = Buffer.concat(seen.sound.slice(30, 50).map((b) => b.subarray(8)));
    let [peak, crossings] = [0, 0];
    for (let i = 4; i < pcm.length; i += 4) {
      peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)));
      if (pcm.readInt16LE(i - 4) < 0 && pcm.readInt16LE(i) >= 0) crossings++;
    }
    expect(peak).toBeGreaterThan(10_000);
    expect(peak).toBeLessThan(14_000);
    expect(Math.abs(crossings / (pcm.length / 4 / 44_100) - 440)).toBeLessThan(10);
  });
});
