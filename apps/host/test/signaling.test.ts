import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseFromServer, randomToken, wakeProof, type FromServer, type WakeRecord } from '@jrydesk/protocol';
import { startServer, type RunningServer } from '@jrydesk/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { SignalingClient, type Announcement, type Identity } from '../src/main/signaling-client.ts';

let dir: string;
let server: RunningServer;
const open: SignalingClient[] = [];

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jrydesk-sig-'));
  server = await startServer({ port: 0, host: '127.0.0.1', dataDir: dir });
});
afterEach(async () => {
  for (const c of open.splice(0)) c.stop();
  await server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function host(identity: Identity = { hostSecret: randomToken(32) }, about: () => Announcement = () => ({})) {
  const log: string[] = [];
  const client = new SignalingClient(`ws://127.0.0.1:${server.port}/ws`, 'PC', identity, {
    online: (id, plan) => log.push(`online ${id}${plan ? ` ${plan.plan}` : ''}`),
    plan: (p) => log.push(`plan ${p.plan}`),
    offline: () => log.push('offline'),
    replaced: () => log.push('replaced'),
    sessionNew: (id) => log.push(`new ${id}`),
    relay: (id, data) => log.push(`relay ${id} ${JSON.stringify(data)}`),
    sessionEnd: (id, r) => log.push(`end ${id} ${r}`),
    problem: (c) => log.push(`problem ${c}`),
    wake: (macs) => log.push(`wake ${macs.join()}`),
  }, null, about);
  open.push(client);
  client.start();
  return { client, log, identity };
}
const has = (log: string[], start: string) => vi.waitFor(() => {
  const l = log.find((x) => x.startsWith(start));
  if (!l) throw new Error(`no "${start}" in ${log.join()}`);
  return l;
}, { timeout: 4000, interval: 10 });

it('registers, relays both ways, and ends sessions', async () => {
  const h = host();
  const id = (await has(h.log, 'online')).split(' ')[1]!;
  expect(h.identity.hostId).toBe(id);
  const got: FromServer[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
  ws.on('message', (d) => got.push(parseFromServer(d.toString())!));
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ t: 'client:connect', v: 1, hostId: id }));
  const session = (await has(h.log, 'new')).split(' ')[1]!;
  ws.send(JSON.stringify({ t: 'relay', sessionId: session, data: { x: 1 } }));
  expect(await has(h.log, 'relay')).toBe(`relay ${session} {"x":1}`);
  h.client.relay(session, { t: 'auth-pending' });
  h.client.endSession(session, 'timeout');
  await vi.waitFor(() => expect(got.slice(1)).toEqual([
    { t: 'relay', sessionId: session, data: { t: 'auth-pending' } }, { t: 'session:end', sessionId: session, reason: 'timeout' },
  ]));
  ws.close();
});

it('tells the server how to wake it, again after a change, and is asked to wake its neighbour', async () => {
  const key = randomToken(32);
  let record: WakeRecord | null = null;
  const helper = host(undefined, () => ({ wake: { macs: ['11:11:11:11:11:11'], net: 'n'.repeat(43), proof: wakeProof(randomToken(32)) } }));
  const sleeper = host(undefined, () => (record ? { wake: record } : {}));
  await has(helper.log, 'online');
  const id = (await has(sleeper.log, 'online')).split(' ')[1]!;
  record = { macs: ['22:22:22:22:22:22'], net: 'n'.repeat(43), proof: wakeProof(key) };
  sleeper.client.refresh();
  await vi.waitFor(() => expect(sleeper.log).toEqual([`online ${id}`, 'offline', `online ${id}`]), { timeout: 4000 });
  sleeper.client.stop();
  const got: FromServer[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
  ws.on('message', (d) => got.push(parseFromServer(d.toString())!));
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ t: 'client:wake', v: 1, hostId: id, key }));
  expect(await has(helper.log, 'wake')).toBe('wake 22:22:22:22:22:22');
  await vi.waitFor(() => expect(got).toEqual([{ t: 'client:woken', helpers: 1 }]));
  ws.close();
});

it('stays offline after being replaced until the user retries', async () => {
  const a = host();
  await has(a.log, 'online');
  const b = host({ ...a.identity });
  await has(b.log, 'online');
  await has(a.log, 'replaced');
  await new Promise((r) => setTimeout(r, 1600));
  expect(a.log.filter((l) => l.startsWith('online')).length).toBe(1);
  expect(b.log).not.toContain('replaced');
  a.client.retryNow();
  await has(b.log, 'replaced');
  expect(a.log.filter((l) => l.startsWith('online')).length).toBe(2);
});

it('takes a new id when the old one belongs to another secret', async () => {
  const a = host();
  const id = (await has(a.log, 'online')).split(' ')[1]!;
  const b = host({ hostId: id, hostSecret: randomToken(32) });
  await has(b.log, 'problem bad-secret');
  expect((await has(b.log, 'online')).split(' ')[1]).not.toBe(id);
});

it('joins with a code from another computer, and needs none after that', async () => {
  await server.close();
  const serverKey = 'only-the-first-one-types-this';
  server = await startServer({ port: 0, host: '127.0.0.1', dataDir: dir, serverKey });
  const old = host();
  await has(old.log, 'problem server-key');
  expect(await old.client.invite()).toBeNull();
  expect(await old.client.join('ABCD2345')).toBe(false);
  expect(await old.client.join(serverKey)).toBe(true);
  const made = await old.client.invite();
  expect(made!.expiresAt).toBeGreaterThan(Date.now() + 60_000);
  const young = host();
  await has(young.log, 'problem server-key');
  expect(await young.client.join(made!.code)).toBe(true);
  // The code was not kept, and nobody asks for it.
  young.client.refresh();
  await vi.waitFor(() => expect(young.log.filter((l) => l.startsWith('online'))).toHaveLength(2), { timeout: 4000 });
});
