import { describe, expect, it } from 'vitest';
import { compareVersions, normalizeServer, parseDeskAddress, parseEnvelope, parseToServer, parseUpdate } from '../src/index.ts';

describe('desk addresses', () => {
  it.each([
    ['482 915 037', { hostId: '482915037', server: null }],
    ['482-915-037@desk.example.com', { hostId: '482915037', server: 'https://desk.example.com' }],
    ['482915037@192.168.1.5', { hostId: '482915037', server: 'http://192.168.1.5:8470' }],
    ['482915037@192.168.1.5:9000', { hostId: '482915037', server: 'http://192.168.1.5:9000' }],
    ['https://desk.example.com/#id=482915037&pw=Ab%2B1', { hostId: '482915037', server: 'https://desk.example.com', password: 'Ab+1' }],
  ])('%s', (text, want) => expect(parseDeskAddress(text)).toEqual(want));
  it.each(['', '123', '082915037', '482915037@', '482915037@a b', '482915037@http://evil.example', 'https://desk.example.com', 'javascript:alert(1)'])(
    'refuses %j', (text) => expect(parseDeskAddress(text)).toBeNull());
  it('never sends a password over plain http to a public server', () => {
    expect(normalizeServer('http://desk.example.com')).toBeNull();
    expect(normalizeServer('http://8.8.8.8:8470')).toBeNull();
    expect(normalizeServer('http://user:pw@192.168.1.5')).toBeNull();
    expect(normalizeServer('http://10.0.0.2:8470/x')).toBe('http://10.0.0.2:8470');
  });
});

describe('server key', () => {
  const base = { t: 'host:register', v: 1, hostSecret: 'a'.repeat(43), name: 'PC' };
  it('is optional and bounded', () => {
    expect(parseToServer(JSON.stringify(base))).toEqual(base);
    expect(parseToServer(JSON.stringify({ ...base, serverKey: 'k' }))).toEqual({ ...base, serverKey: 'k' });
    for (const serverKey of ['', 'k'.repeat(129), 5]) expect(parseToServer(JSON.stringify({ ...base, serverKey }))).toBeNull();
  });
});

describe('updates', () => {
  const f = { file: 'JRYDesk-Setup-2.0.0.exe', size: 10, sha256: 'a'.repeat(64) };
  const good = { schema: 1, publishedAt: 1, windows: { version: '2.0.0', notes: ['x'], setup: f }, ios: { version: '2.0.0', build: '7', notes: [], minOS: '16.0', ipa: { ...f, file: 'JRYDesk-2.0.0.ipa' } } };
  it('reads a complete file', () => expect(parseUpdate(JSON.stringify(good))).toEqual(good));
  it.each([['../x.exe'], ['a/b.exe'], ['C:\\x.exe'], ['a..exe'], ['']])('refuses the file name %j', (file) =>
    expect(parseUpdate(JSON.stringify({ ...good, windows: { ...good.windows, setup: { ...f, file } } }))).toBeNull());
  it('refuses odd versions, sizes and hashes', () => {
    const w = (patch: object, setup: object = {}) => parseUpdate(JSON.stringify({ ...good, windows: { ...good.windows, ...patch, setup: { ...f, ...setup } } }));
    expect(w({ version: '2.0' })).toBeNull();
    expect(w({ version: '2.0.0-beta' })).toBeNull();
    expect(w({}, { size: 0 })).toBeNull();
    expect(w({}, { size: 1e12 })).toBeNull();
    expect(w({}, { sha256: 'A'.repeat(64) })).toBeNull();
  });
  it('reads the envelope', () => {
    expect(parseEnvelope('{"payload":"YQ==","signature":"Yg=="}')).toEqual({ payload: 'YQ==', signature: 'Yg==' });
    for (const bad of ['', '[]', '{"payload":"*","signature":"a"}', '{"payload":1}']) expect(parseEnvelope(bad)).toBeNull();
  });
  it('compares numerically', () => {
    expect(compareVersions('2.10.0', '2.9.9')).toBeGreaterThan(0);
    expect(compareVersions('2.0.0', '2.0.0')).toBe(0);
    expect(compareVersions('junk', '0.0.0')).toBeLessThan(0);
  });
});
