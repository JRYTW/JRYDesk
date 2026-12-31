import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { PassThrough, Writable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openPipe } from '../src/main/service/pipe-owner.ts';
import { PrivacyScreen, privacySupported } from '../src/main/service/privacy-screen.ts';
import {
  encode, HEADER_BYTES, MessageReader, parseFromService, parsePicture, TYPE_JSON, TYPE_PICTURE, type Picture, type ToService,
} from '../src/main/service/protocol.ts';
import { ServiceLink } from '../src/main/service/service-link.ts';

interface Vectors {
  headers: { hex: string; frames: boolean; size: number | null; type?: number }[];
  frames: { hex: string; size: number; frame: { screen: number; width: number; height: number } | null }[];
  fromHost: { valid: string[] };
  toHost: { valid: string[]; invalid: string[] };
}
const vectors = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', 'native', 'test', 'vectors.json'), 'utf8')) as Vectors;
const utf8 = (s: string) => new Uint8Array(Buffer.from(s, 'utf8'));
const wire = (type: number, content: Uint8Array) => {
  const head = Buffer.alloc(HEADER_BYTES);
  head.writeUInt32LE(content.length, 0);
  head[4] = type;
  return Buffer.concat([head, content]);
};
const json = (m: object) => wire(TYPE_JSON, utf8(JSON.stringify(m)));
const picture = (screen: number, width = 4, height = 2, fill = 7) => {
  const b = Buffer.alloc(16 + (width * height * 3) / 2, fill);
  b.writeUInt16LE(16, 0);
  b.writeUInt16LE(1, 2);
  b.writeUInt32LE(screen, 4);
  b.writeUInt32LE(width, 8);
  b.writeUInt32LE(height, 12);
  return wire(TYPE_PICTURE, b);
};

describe('service protocol', () => {
  it('agrees with the native side about messages', () => {
    for (const s of vectors.toHost.valid) expect(parseFromService(utf8(s)), s).toMatchObject({ t: (JSON.parse(s) as { t: string }).t });
    for (const s of vectors.toHost.invalid) expect(parseFromService(utf8(s)), s).toBeNull();
    expect(parseFromService(new Uint8Array([0x7b, 0xff, 0x7d]))).toBeNull();
    for (const s of vectors.fromHost.valid) {
      const m = JSON.parse(s) as ToService;
      expect(JSON.parse(encode(m).subarray(HEADER_BYTES).toString('utf8'))).toEqual(m);
    }
  });

  it('agrees about lengths and pictures', () => {
    for (const c of vectors.headers.filter((h) => h.frames)) {
      const push = () => new MessageReader(() => undefined).push(Buffer.from(c.hex, 'hex'));
      if (c.size === null) expect(push, c.hex).toThrow();
      else expect(push, c.hex).not.toThrow();
    }
    for (const c of vectors.frames) {
      const content = new Uint8Array(c.size);
      content.set(Buffer.from(c.hex, 'hex').subarray(0, c.size));
      const p = parsePicture(content);
      if (c.frame) expect(p, c.hex).toMatchObject(c.frame);
      else expect(p, c.hex).toBeNull();
      if (p) expect(p.data.length).toBe((p.width * p.height * 3) / 2);
    }
  });

  it('puts messages together from any pieces', () => {
    const stream = Buffer.concat([json({ t: 'takeover' }), wire(0x5a, new Uint8Array(3)), wire(TYPE_JSON, new Uint8Array(0)), picture(1)]);
    for (const size of [1, 2, 5, 6, 7, 1000]) {
      const got: [number, number][] = [];
      const r = new MessageReader((t, c) => got.push([t, c.length]));
      for (let at = 0; at < stream.length; at += size) r.push(stream.subarray(at, at + size));
      expect(got).toEqual([[TYPE_JSON, 16], [0x5a, 3], [TYPE_JSON, 0], [TYPE_PICTURE, 28]]);
    }
  });
});

const STATE = { t: 'state', v: 1, version: '3.0.0', where: 'user', session: 1, active: true, agent: true, screens: [] };

/** The service as seen through the pipe. */
class FakeService {
  readonly pipe = `\\\\.\\pipe\\jrydesk-test-${randomBytes(8).toString('hex')}`;
  readonly got: ToService[] = [];
  socket: net.Socket | null = null;
  connections = 0;
  greeting: object[] = [{ t: 'takeover' }, STATE];
  private readonly server = net.createServer((s) => {
    this.connections++;
    const reader = new MessageReader((_t, c) => {
      const m = JSON.parse(Buffer.from(c).toString('utf8')) as ToService;
      this.got.push(m);
      if (m.t !== 'hello') return;
      this.socket = s;
      for (const g of this.greeting) s.write(json(g));
    });
    s.on('data', (d: Buffer) => reader.push(d));
    s.on('error', () => undefined);
  });

  listen = () => new Promise<void>((r) => this.server.listen(this.pipe, r));
  say = (m: object) => this.socket!.write(json(m));
  of = <T extends ToService['t']>(t: T) => this.got.filter((m) => m.t === t) as Extract<ToService, { t: T }>[];
  close(): void {
    this.socket?.destroy();
    this.server.close();
  }
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
  vi.useRealTimers();
});

async function service(greeting?: object[]) {
  const fake = new FakeService();
  if (greeting) fake.greeting = greeting;
  await fake.listen();
  cleanups.push(() => fake.close());
  return fake;
}
function link(pipe: string, ownedBySystem = true) {
  const closed = vi.fn();
  const l = new ServiceLink({ role: 'app', version: '3.0.0', pipe, open: () => ({ ownedBySystem, close: closed }) });
  const modes: string[] = [];
  l.on('mode', (m) => modes.push(m));
  cleanups.push(() => l.stop());
  return { l, modes, closed };
}
const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true), { timeout: 5000, interval: 5 });

describe.runIf(process.platform === 'win32')('pipe owner', () => {
  it('does not take a pipe of an ordinary program for the service', async () => {
    const fake = await service();
    const p = openPipe(fake.pipe);
    expect(p).toMatchObject({ ownedBySystem: false });
    p!.close();
    expect(openPipe(`${fake.pipe}-missing`)).toBeNull();

    const l = new ServiceLink({ role: 'app', version: '3.0.0', pipe: fake.pipe });
    cleanups.push(() => l.stop());
    l.start();
    await l.ready();
    await new Promise((r) => setTimeout(r, 400));
    expect(l.mode).toBe('absent');
    expect(fake.got).toEqual([]);
  });
});

describe.runIf(process.platform === 'win32')('service link', () => {
  it('works without a service', async () => {
    const { l, modes } = link(`\\\\.\\pipe\\jrydesk-test-${randomBytes(8).toString('hex')}`);
    l.start();
    await l.ready();
    expect([l.mode, l.state, modes]).toEqual(['absent', null, []]);
    expect([l.sas(), l.input(Buffer.alloc(40)), l.power('restart'), l.handoff('x')]).toEqual([false, false, false, false]);
  });

  it('says hello, takes over and sends what it was given before', async () => {
    const fake = await service();
    const { l, modes, closed } = link(fake.pipe);
    l.store('settings');
    l.watch(true, [2]);
    l.start();
    await l.ready();
    await until(() => fake.got.length === 3);
    expect(fake.got).toEqual([{ t: 'hello', version: '3.0.0', role: 'app' }, { t: 'store', blob: 'settings' }, { t: 'watch', on: true, screens: [2] }]);
    expect([l.mode, modes, l.state?.where]).toEqual(['active', ['active'], 'user']);
    expect(closed).toHaveBeenCalledTimes(1);

    expect(() => l.store('字'.repeat(300_000))).toThrow(RangeError);
    expect(() => l.store('"'.repeat(600_000))).toThrow(RangeError);
    expect([l.handoff('字'.repeat(30_000)), l.handoff('')]).toEqual([false, false]);
    expect(l.input(Buffer.alloc(39))).toBe(false);
    expect(l.input(Buffer.alloc(40 * 8193, 1))).toBe(true);
    expect([l.sas(), l.power('shutdown')]).toEqual([true, true]);
    await until(() => fake.of('power').length === 1);
    expect(fake.of('input').map((m) => Buffer.from(m.events, 'base64').length / 40)).toEqual([8192, 1]);
  });

  it('sends one picture at a time for each screen', async () => {
    const fake = await service();
    const { l } = link(fake.pipe);
    const pictures: [Picture, () => void][] = [];
    l.on('picture', (p, done) => pictures.push([p, done]));
    l.watch(true);
    l.start();
    await until(() => fake.of('watch').length === 1);
    fake.socket!.write(Buffer.concat([picture(1), picture(2, 1920, 1080, 9)]));
    await until(() => pictures.length === 2);
    expect(pictures[1]![0]).toMatchObject({ screen: 2, width: 1920, height: 1080 });
    expect(pictures[1]![0].data.every((v) => v === 9)).toBe(true);
    expect(fake.of('next')).toEqual([]);
    pictures[1]![1]();
    pictures[1]![1]();
    await until(() => fake.of('next').length === 1);
    // A picture of an earlier watch() asks for nothing.
    l.watch(true, [1]);
    pictures[0]![1]();
    l.sas();
    await until(() => fake.of('sas').length === 1);
    expect(fake.of('next')).toEqual([{ t: 'next', screen: 2 }]);
  });

  it('waits on standby, takes over with the sessions of the sign-in host, and stands down', async () => {
    const fake = await service([{ t: 'store', blob: 'one code used' }, { ...STATE, active: false, where: 'login' }]);
    const { l, modes } = link(fake.pipe);
    const events: string[] = [];
    l.on('store', (b) => {
      events.push(`store ${b}`);
      l.store(`merged with ${b}`);
    });
    l.on('handoff', (b) => events.push(`handoff ${b}`));
    l.on('mode', (m) => events.push(m));
    l.on('standDown', (r) => {
      events.push(`stand down ${r} while ${l.mode}`);
      l.handoff('my sessions');
    });
    l.store('old settings');
    l.start();
    await l.ready();
    expect([l.mode, l.sas()]).toEqual(['standby', false]);
    await until(() => fake.of('store').length === 1);
    expect(fake.of('store')).toEqual([{ t: 'store', blob: 'merged with one code used' }]);

    fake.say({ t: 'handoff', blob: 'sessions' });
    fake.say({ t: 'takeover' });
    fake.say({ t: 'something new' });
    fake.say({ t: 'standdown', reason: 'session' });
    await until(() => fake.of('handoff').length === 1);
    expect(events).toEqual(['store one code used', 'standby', 'handoff sessions', 'active', 'stand down session while active', 'standby']);
    expect(modes).toEqual(['standby', 'active', 'standby']);
  });

  it('comes back after the service restarts', async () => {
    const fake = await service();
    const { l, modes } = link(fake.pipe);
    const states: (string | null)[] = [];
    l.on('state', (s) => states.push(s?.where ?? null));
    l.watch(true);
    l.start();
    await until(() => fake.of('watch').length === 1);
    fake.socket!.destroy();
    await until(() => fake.of('watch').length === 2);
    expect(modes).toEqual(['active', 'absent', 'active']);
    expect(states).toEqual(['user', null, 'user']);
  });

  it('stays on standby for a while when the service goes away', async () => {
    const fake = await service([{ ...STATE, active: false }]);
    const { l, modes } = link(fake.pipe);
    l.start();
    await l.ready();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fake.close();
    await vi.waitUntil(() => l.state === null, { interval: 5 });
    expect(l.mode).toBe('standby');
    vi.advanceTimersByTime(31_000);
    expect(modes).toEqual(['standby', 'absent']);
  });

  it('drops a service that breaks the rules', async () => {
    const fake = await service();
    const { l } = link(fake.pipe);
    l.start();
    await until(() => l.mode === 'active');
    fake.socket!.write(Buffer.from([0xff, 0xff, 0xff, 0xff, TYPE_JSON]));
    await until(() => fake.connections === 2);
  });
});

function fakeProgram() {
  const lines: string[] = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new Writable({ write: (c: Buffer, _e, done) => (lines.push(...c.toString('utf8').trim().split('\n')), done()) }),
    stdout: new PassThrough(),
    kill: vi.fn(() => (child.emit('exit', 1), true)),
  });
  return { child, lines, start: () => child as unknown as ChildProcess };
}

describe('privacy screen', () => {
  it('knows which Windows can do it', () => {
    expect(['10.0.19041', '10.0.26200', '11.0.1'].map((r) => privacySupported(r))).toEqual([true, true, true]);
    expect(['10.0.18363', '6.1.7601', ''].map((r) => privacySupported(r))).toEqual([false, false, false]);
  });

  it('shows, changes the names, reports Esc and hides', async () => {
    const p = fakeProgram();
    const screen = new PrivacyScreen('x.exe', null, p.start);
    const exit = vi.fn(), gone = vi.fn();
    screen.on('exit', exit);
    screen.on('gone', gone);
    const shown = screen.show(['小明的 iPhone\n{"t":"on"}']);
    p.child.stdout.write('{"t":"o');
    p.child.stdout.write('n"}\n');
    await shown;
    await screen.show(['小明', '小華']);
    expect(p.lines.map((l) => JSON.parse(l) as object)).toEqual([{ t: 'show', names: ['小明的 iPhone\n{"t":"on"}'] }, { t: 'show', names: ['小明', '小華'] }]);
    p.child.stdout.write('{"t":"exit"}\nnonsense\n[]\nnull\n');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(1));
    screen.hide();
    expect([screen.active, p.child.stdin.writableEnded]).toEqual([false, true]);
    await vi.waitFor(() => expect(p.child.kill).toHaveBeenCalledTimes(1));
    expect(gone).not.toHaveBeenCalled();
  });

  it('says why it did not start, and when it ended by itself', async () => {
    const refused = fakeProgram();
    const a = new PrivacyScreen('x.exe', null, refused.start);
    const shown = a.show(['x']);
    refused.child.stdout.write('{"t":"refused","reason":"capture"}\n');
    await expect(shown).rejects.toMatchObject({ reason: 'capture' });
    expect(a.active).toBe(false);

    await expect(new PrivacyScreen(path.join(import.meta.dirname, 'missing.exe')).show(['x'])).rejects.toMatchObject({ reason: 'start' });

    const crash = fakeProgram();
    const b = new PrivacyScreen('x.exe', null, crash.start);
    const gone = vi.fn();
    b.on('gone', gone);
    const on = b.show(['x']);
    crash.child.stdout.write('{"t":"on"}\n');
    await on;
    crash.child.emit('exit', 3);
    expect([gone.mock.calls.length, b.active]).toEqual([1, false]);
  });

  it('gives up when it is hidden before it is black', async () => {
    const p = fakeProgram();
    const screen = new PrivacyScreen('x.exe', null, p.start);
    const gone = vi.fn();
    screen.on('gone', gone);
    const shown = screen.show(['x']);
    screen.hide();
    await expect(shown).rejects.toMatchObject({ reason: 'start' });
    p.child.stdout.write('{"t":"on"}\n');
    await new Promise((r) => setTimeout(r, 20));
    expect([screen.active, screen.strength, gone.mock.calls.length]).toEqual([false, null, 0]);
  });
});

describe.runIf(process.platform === 'win32')('privacy screen of the service', () => {
  async function setup() {
    const fake = await service();
    const { l } = link(fake.pipe);
    l.start();
    await until(() => l.mode === 'active');
    const program = fakeProgram();
    const run = vi.fn(program.start);
    const screen = new PrivacyScreen('x.exe', l, run);
    const events: string[] = [];
    screen.on('exit', () => events.push('exit'));
    screen.on('gone', () => events.push('gone'));
    return { fake, l, program, run, screen, events };
  }

  it('is preferred, and tells what it blocks', async () => {
    const { fake, run, screen, events } = await setup();
    const shown = screen.show(['小明', `${'😀'.repeat(70)}`, '\ud83d', 'd', 'e', 'f']);
    await until(() => fake.of('privacy').length === 1);
    const { id } = fake.of('privacy')[0]!;
    expect(fake.of('privacy')).toEqual([{ t: 'privacy', id, on: true, names: ['小明', '😀'.repeat(64), '\ufffd', 'd', 'e'] }]);
    expect([screen.active, screen.strength]).toEqual([true, null]);
    fake.say({ t: 'privacy', id: id + 1, what: 'gone' });
    fake.say({ t: 'privacy', id, what: 'on', above: true, touch: false });
    await shown;
    expect(screen.strength).toEqual({ above: true, touch: false });
    await screen.show(['小華']);
    fake.say({ t: 'privacy', id, what: 'exit' });
    await until(() => events.length === 1);
    screen.hide();
    await until(() => fake.of('privacy').length === 3);
    expect(fake.of('privacy').slice(1)).toEqual([{ t: 'privacy', id, on: true, names: ['小華'] }, { t: 'privacy', id, on: false }]);

    // Late news of the last time do not count for this one.
    const again = screen.show(['x']);
    await until(() => fake.of('privacy').length === 4);
    const next = fake.of('privacy')[3]!.id;
    let black = false;
    void again.then(() => (black = true));
    fake.say({ t: 'privacy', id, what: 'on', above: true, touch: true });
    fake.say({ t: 'cursor', x: 1, y: 1 });
    await new Promise((r) => setTimeout(r, 50));
    expect([next !== id, black]).toEqual([true, false]);
    fake.say({ t: 'privacy', id: next, what: 'on', above: true, touch: true });
    await again;
    fake.say({ t: 'privacy', id: next, what: 'gone' });
    await until(() => events.length === 2);
    expect([events, screen.active, run.mock.calls.length]).toEqual([['exit', 'gone'], false, 0]);
  });

  it('goes with the connection to the service', async () => {
    const { fake, l, screen, events } = await setup();
    const shown = screen.show(['x']);
    await until(() => fake.of('privacy').length === 1);
    fake.say({ t: 'privacy', id: fake.of('privacy')[0]!.id, what: 'on', above: true, touch: true });
    await shown;
    fake.socket!.destroy();
    await until(() => events.length === 1);
    expect([events, screen.active, screen.strength]).toEqual([['gone'], false, null]);
    await until(() => l.mode === 'active');
    expect(l.listenerCount('privacy')).toBe(0);
  });

  it('falls back to the program of the user, but not when Windows cannot do it at all', async () => {
    const { fake, program, run, screen } = await setup();
    const shown = screen.show(['x']);
    await until(() => fake.of('privacy').length === 1);
    fake.say({ t: 'privacy', id: fake.of('privacy')[0]!.id, what: 'refused', reason: 'start' });
    await until(() => run.mock.calls.length === 1);
    program.child.stdout.write('{"t":"on","above":false,"touch":false}\n');
    await shown;
    expect(screen.strength).toEqual({ above: false, touch: false });
    screen.hide();

    const refused = screen.show(['x']);
    const on = () => fake.of('privacy').filter((m) => m.on);
    await until(() => on().length === 2);
    fake.say({ t: 'privacy', id: on()[1]!.id, what: 'refused', reason: 'capture' });
    await expect(refused).rejects.toMatchObject({ reason: 'capture' });
    expect([screen.active, run.mock.calls.length]).toEqual([false, 1]);
  });

  it('does not wait for ever for a service that does not know this message', async () => {
    const { fake, program, run, screen } = await setup();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const shown = screen.show(['x']);
    vi.advanceTimersByTime(5_000);
    vi.useRealTimers();
    await until(() => run.mock.calls.length === 1);
    program.child.stdout.write('{"t":"on"}\n');
    await shown;
    expect(fake.of('privacy').at(-1)).toMatchObject({ on: false });
  });
});
