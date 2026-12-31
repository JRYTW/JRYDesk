import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { Line, LINE_PATH, PROTOCOL_VERSION, randomToken, Ways, type Socket } from '@jrydesk/protocol';
import WebSocket from 'ws';
import { startServer, type RunningServer } from '../src/server.ts';

const open: RunningServer[] = [];
afterEach(async () => void (await Promise.all(open.splice(0).map((s) => s.close()))));
const serve = async () => {
  const s = await startServer({ port: 0, host: '127.0.0.1', dataDir: mkdtempSync(path.join(os.tmpdir(), 'jrydesk-line-')), stunUrls: [] });
  open.push(s);
  return { at: `127.0.0.1:${s.port}`, origin: `http://127.0.0.1:${s.port}` };
};
type Heard = Record<string, unknown> & { t: string };
function listen(s: Socket) {
  const heard: Heard[] = [], waiting: (() => void)[] = [];
  let code: number | undefined;
  const opened = new Promise<void>((r) => (s.onopen = r as never));
  s.onmessage = (e) => (heard.push(JSON.parse(e.data as string) as Heard), waiting.splice(0).forEach((w) => w()));
  s.onclose = ((e: { code: number }) => ((code = e.code), waiting.splice(0).forEach((w) => w()))) as never;
  const until = async (test: () => boolean) => { while (!test()) await new Promise<void>((r) => waiting.push(r)); };
  return { opened, heard, until, get code() { return code; }, say: (m: object) => s.send(JSON.stringify(m)), next: async (t: string) => (await until(() => heard.some((m) => m.t === t)), heard.find((m) => m.t === t)!) };
}
const register = { t: 'host:register', v: PROTOCOL_VERSION, name: 'PC', pulse: true };

it('is a full socket: a computer registers over requests, a phone reaches it, and both talk', async () => {
  const { at, origin } = await serve();
  const pc = listen(new Line(origin));
  await pc.opened;
  pc.say({ ...register, hostSecret: randomToken(32) });
  const { hostId, pulse } = await pc.next('host:registered');
  expect(pulse).toBe(true);
  const phone = listen(new WebSocket(`ws://${at}/ws`) as unknown as Socket);
  await phone.opened;
  phone.say({ t: 'client:connect', v: PROTOCOL_VERSION, hostId });
  const { sessionId } = await pc.next('session:new');
  await phone.next('client:connected');
  for (let i = 0; i < 200; i++) pc.say({ t: 'relay', sessionId, data: { i } });
  await phone.until(() => phone.heard.filter((m) => m.t === 'relay').length === 200);
  expect(phone.heard.filter((m) => m.t === 'relay').map((m) => (m.data as { i: number }).i)).toEqual(Array.from({ length: 200 }, (_, i) => i));
  phone.say({ t: 'relay', sessionId, data: 'back' });
  expect((await pc.next('relay')).data).toBe('back');
});

it('hears why it ends, and leaves when it is closed', async () => {
  const { origin } = await serve();
  const hostSecret = randomToken(32);
  const s = new Line(origin), first = listen(s);
  await first.opened;
  first.say({ ...register, hostSecret });
  const { hostId } = await first.next('host:registered');
  const again = new Line(origin), second = listen(again);
  await second.opened;
  second.say({ ...register, hostSecret, hostId });
  await second.next('host:registered');
  await first.until(() => first.code !== undefined);
  expect(first.code).toBe(4001);
  const phone = listen(new Line(origin));
  await phone.opened;
  again.close();
  await new Promise((r) => setTimeout(r, 200));
  phone.say({ t: 'client:connect', v: PROTOCOL_VERSION, hostId });
  expect((await phone.next('error')).code).toBe('host-offline');
});

it('loses and doubles nothing when answers get lost', async () => {
  const { at, origin } = await serve();
  let n = 0;
  // Every third request arrives, but its answer does not.
  const shaky = (async (url: string, init: RequestInit) => {
    const r = await fetch(url, init);
    if (++n > 1 && n % 3 === 0) throw new TypeError('network');
    return r;
  }) as typeof fetch;
  const pc = listen(new Line(origin, shaky));
  await pc.opened;
  pc.say({ ...register, hostSecret: randomToken(32) });
  const { hostId } = await pc.next('host:registered');
  const phone = listen(new WebSocket(`ws://${at}/ws`) as unknown as Socket);
  await phone.opened;
  phone.say({ t: 'client:connect', v: PROTOCOL_VERSION, hostId });
  const { sessionId } = await pc.next('session:new');
  for (let i = 0; i < 5; i++) {
    pc.say({ t: 'relay', sessionId, data: i });
    phone.say({ t: 'relay', sessionId, data: i });
    await new Promise((r) => setTimeout(r, 60));
  }
  for (const side of [pc, phone]) {
    await side.until(() => side.heard.filter((m) => m.t === 'relay').length >= 5);
    expect(side.heard.filter((m) => m.t === 'relay').map((m) => m.data)).toEqual([0, 1, 2, 3, 4]);
  }
}, 15_000);

it('lets no other website in and refuses nonsense', async () => {
  const { origin } = await serve();
  const post = (p: string, body: string, headers = {}) => fetch(`${origin}${LINE_PATH}${p}`, { method: 'POST', body, headers });
  expect((await post('', '', { Origin: 'https://evil.example' })).status).toBe(403);
  expect((await post('', '', { Origin: 'jrydesk://app' })).headers.get('access-control-allow-origin')).toBe('jrydesk://app');
  expect((await post('/nobody?n=0', '[]')).status).toBe(404);
  const { id } = (await (await post('', '')).json()) as { id: string };
  expect((await post(`/${id}?n=x`, '[]')).status).toBe(400);
  expect((await post(`/${id}?n=0`, '{}')).status).toBe(400);
  expect((await post(`/${id}?n=7`, '[]')).status).toBe(409);
  expect((await fetch(`${origin}${LINE_PATH}/${id}?n=5`)).status).toBe(409);
});

it('takes the way that opens, and asks one that stays dumb last from then on', async () => {
  const { at, origin } = await serve();
  const gate = createServer((_, res) => res.writeHead(403).end());
  await new Promise<void>((r) => gate.listen(0, '127.0.0.1', r));
  const { port } = gate.address() as { port: number };
  const refused = listen(new Ways(() => new WebSocket(`ws://127.0.0.1:${port}/ws`) as unknown as Socket, () => new Line(origin)).open());
  await refused.opened;
  gate.close();

  const asked: string[] = [];
  const dumb = (): Socket => {
    asked.push('dumb');
    const s: Socket = { readyState: 0, onopen: null, onmessage: null, onclose: null, onerror: null, send: () => {}, close: () => {} };
    setTimeout(() => s.onopen?.(undefined as never), 5);
    return s;
  };
  const ways = new Ways(dumb, () => (asked.push('good'), new WebSocket(`ws://${at}/ws`) as unknown as Socket));
  const first = ways.open();
  await listen(first).opened;
  first.close();
  await listen(ways.open()).opened;
  expect(asked).toEqual(['dumb', 'good']);
});
