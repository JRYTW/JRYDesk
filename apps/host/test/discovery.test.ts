import { afterEach, describe, expect, it } from 'vitest';
import { believable, Finder, type Presence } from '../src/main/discovery.ts';

const all: Finder[] = [];
afterEach(() => Promise.all(all.splice(0).map((f) => f.close())));
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 30));
  expect(ok()).toBe(true);
};
const port = 18000 + (process.pid % 900);
const device = (hostId: string, name: string, server: string, visible = true) => {
  let me: Presence | null = visible ? { hostId, name, server, cast: null } : null;
  let changes = 0;
  const f = new Finder({ me: () => me, origin: () => 'https://desk.example.com', changed: () => changes++, port, interfaces: () => ['127.0.0.1'] });
  all.push(f);
  f.start();
  return { f, set: (p: Presence | null) => { me = p; f.update(); }, changes: () => changes };
};

describe('devices on the network', () => {
  it('find each other, and notice who hides or leaves', async () => {
    const server = 'https://desk.example.com';
    const a = device('300000001', '客廳.電腦', server);
    const b = device('300000002', 'B', server);
    device('300000003', 'Hidden', server, false);
    a.f.look(true);
    await until(() => a.f.view.length === 1);
    expect(a.f.view[0]).toMatchObject({ hostId: '300000002', name: 'B', system: 'windows', server });
    b.f.look(true);
    await until(() => b.f.view[0]?.name === '客廳.電腦');
    a.set({ hostId: '300000001', name: 'A', server, cast: 5 });
    await until(() => b.f.view[0]?.name === 'A');
    a.set(null);
    await until(() => b.f.view.length === 0);
  });
  it('believes only its own server and that of the device itself', () => {
    expect(believable('https://desk.example.com', 'https://desk.example.com', '192.168.1.9')).toBe(true);
    expect(believable('http://192.168.1.9:7070', null, '192.168.1.9')).toBe(true);
    expect(believable('http://192.168.1.8:7070', null, '192.168.1.9')).toBe(false);
    expect(believable('https://evil.example', 'https://desk.example.com', '192.168.1.9')).toBe(false);
  });
});
