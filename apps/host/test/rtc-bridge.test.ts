import { beforeEach, expect, it, vi } from 'vitest';
import type { RtcCommand, RtcEvent } from '../src/shared/ipc.ts';

let sent: RtcCommand[];
let emit: (e: RtcEvent) => void;
vi.mock('electron', () => ({
  desktopCapturer: { getSources: async () => [] },
  session: { fromPartition: () => ({ setDisplayMediaRequestHandler: () => {} }) },
}));
vi.mock('../src/main/windows.ts', () => ({
  RTC_PARTITION: 'rtc',
  createRtcWindow: () => ({ webContents: { on: () => {} }, isDestroyed: () => false, destroy: () => {} }),
  PageIpc: class {
    handle(): void {}
    on(_: string, f: (e: RtcEvent) => void): void { emit = f; }
    send(_: string, c: RtcCommand): void { sent.push(c); }
  },
}));
const { RtcBridge } = await import('../src/main/rtc-bridge.ts');

const MIB = 1024 * 1024;
const start = (session: string) => ({ c: 'start', session }) as Extract<RtcCommand, { c: 'start' }>;
const settle = () => new Promise((r) => setImmediate(r));
let bridge: InstanceType<typeof RtcBridge>;
const of = (session: string) => sent.filter((c) => c.c === 'send' && c.session === session) as Extract<RtcCommand, { c: 'send' }>[];

beforeEach(() => {
  sent = [];
  bridge = new RtcBridge();
  bridge.init();
  emit({ e: 'ready' });
  bridge.start(start('slow'));
  bridge.start(start('fast'));
});

it('a viewer that takes nothing holds up only its own files', async () => {
  void bridge.send('slow', 'file', new Uint8Array(MIB));
  void bridge.send('slow', 'file', new Uint8Array(MIB));
  void bridge.send('slow', 'control', 'still gets through');
  for (let i = 0; i < 5; i++) {
    await bridge.send('fast', 'file', new Uint8Array(MIB));
    emit({ e: 'sent', session: 'fast', seq: of('fast').at(-1)!.seq });
  }
  expect(of('fast').length).toBe(5);
  expect(of('slow').map((c) => c.channel)).toEqual(['file', 'control']);
  emit({ e: 'sent', session: 'slow', seq: of('slow')[0]!.seq });
  await settle();
  expect(of('slow').map((c) => c.channel)).toEqual(['file', 'control', 'file']);
});

it('a download that waits does not hold up a tunnel', async () => {
  void bridge.send('slow', 'file', new Uint8Array(MIB));
  void bridge.send('slow', 'file', new Uint8Array(MIB));
  void bridge.send('slow', 'tunnel', new Uint8Array(MIB));
  void bridge.send('slow', 'tunnel', new Uint8Array(5));
  expect(of('slow').map((c) => c.channel)).toEqual(['file', 'tunnel']);
  emit({ e: 'sent', session: 'slow', seq: of('slow')[1]!.seq });
  await settle();
  expect(of('slow').map((c) => c.channel)).toEqual(['file', 'tunnel', 'tunnel']);
});

it('an acknowledgement counts only for the session it belongs to', async () => {
  void bridge.send('slow', 'file', new Uint8Array(MIB));
  void bridge.send('slow', 'file', new Uint8Array(MIB));
  emit({ e: 'sent', session: 'fast', seq: of('slow')[0]!.seq });
  await settle();
  expect(of('slow').length).toBe(1);
});

it('ending a session lets its waiting senders go, and sends nothing more', async () => {
  void bridge.send('slow', 'file', new Uint8Array(MIB));
  const waiting = bridge.send('slow', 'file', new Uint8Array(MIB));
  bridge.stop('slow');
  await waiting;
  await bridge.send('slow', 'control', 'late');
  expect(of('slow').length).toBe(1);
});
