// node vectors/make.mjs → vectors/v3.json. The Kotlin and Swift clients check themselves against the same file.
import { writeFileSync } from 'node:fs';
import * as p from '../src/index.ts';

const key = Uint8Array.from({ length: 20 }, (_, i) => i * 11 + 3);
const session = new Uint8Array(32).fill(9);
const wakeKey = p.toBase64Url(new Uint8Array(32).fill(5));
const wake = { macs: ['0a:1b:2c:3d:4e:5f'], broadcasts: ['192.168.1.255'], key: wakeKey };
const item = (hostId, editedAt, more = {}) => ({ hostId, server: 'https://desk.example.com', name: '書房電腦', alias: '', favorite: false, editedAt, ...more });
const items = [item('482915037', 1000, { wake, favorite: true }), item('123456789', 2000, { alias: '客廳 🌴' })];
const nonce = Uint8Array.from({ length: 12 }, (_, i) => 200 - i);
const sha = new TextEncoder().encode('12345678901234567890');
const lan = { addresses: ['192.168.1.20', '10.0.0.5'], port: 8470, key: wakeKey };
const id = p.toBase64Url(new Uint8Array(16).fill(4));
const mac = p.wakeProof('x');
const A = [item('111111111', 5, { alias: 'a' }), item('222222222', 7), item('333333333', 9)];
const B = [item('111111111', 5, { alias: 'b' }), item('222222222', 7, { deleted: true }), item('444444444', 1)];

const plan = { plan: 'paid', limits: true, badgeKey: mac, signedIn: true };
const badge = `${id}xxxx.${'A'.repeat(86)}`;

const good = {
  peerFromHost: [{ t: 'auth-code', mac, retry: true }],
  peerFromClient: [
    { t: 'code', mac },
    { t: 'hello', clientNonce: 'c'.repeat(22), clientName: '手機', deviceId: 'd'.repeat(22), features: ['code', 'clip'] },
  ],
  fromServer: [{ t: 'client:woken', helpers: 2 }, { t: 'client:proof', mac }, { t: 'host:registered', hostId: '482915037', iceServers: [], plan }, { t: 'host:plan', plan }, { t: 'error', code: 'no-helper' }],
  toServer: [{ t: 'client:wake', v: 1, hostId: '482915037', key: wakeKey }, { t: 'client:prove', v: 1, hostId: '482915037', nonce: 'c'.repeat(22) }],
  controlFromHost: [
    { t: 'people', you: 'a', people: [{ id: 'a', name: '手機', input: true, recording: false }] },
    { t: 'desk', where: 'secure', service: true }, { t: 'desk', where: 'login', service: true },
    { t: 'privacy', on: true }, { t: 'offer-gone', id }, { t: 'clip-done', id, ok: false }, { t: 'wake', wake },
    { t: 'offer', offer: { id, kind: 'files', name: '相片', size: 5, items: [{ rel: '相片', size: 0, dir: true }, { rel: '相片/a.jpg', size: 5, dir: false }] } },
    { t: 'wallpaper', image: `/9j/${'Ab+/'.repeat(30)}Zg==` }, { t: 'wallpaper', image: '' }, { t: 'lan', lan }, { t: 'lan', lan: { ...lan, addresses: [] } }, { t: 'quality', quality: 'auto' }, { t: 'bye', reason: 'handoff' }, { t: 'bye', reason: 'time-limit' },
    { t: 'presence', key: wakeKey }, { t: 'limit', leftMs: 1_800_000 }, { t: 'limit', leftMs: null },
  ],
  controlFromClient: [
    { t: 'privacy', on: false }, { t: 'recording', on: true }, { t: 'behind', fps: 14.5 }, { t: 'draw-undo' }, { t: 'draw-clear' }, { t: 'system', action: 'sas' }, { t: 'nav', key: 'back' }, { t: 'nav', key: 'volume-up' },
    { t: 'draw', id: 7, color: '#ff8552', width: 0.005, points: [0, 0, 0.5, 1], end: true }, { t: 'clip-set', id, kind: 'image' }, { t: 'badge', badge },
  ],
  fileFromHost: [
    { t: 'made', req: 1 }, { t: 'tree', req: 2, entries: [{ rel: 'a/b.txt', path: 'C:\\x\\a\\b.txt', size: 3, dir: false }], last: true, skipped: 0 },
    { t: 'file-start', id: 1, name: 'a', size: 9, offset: 4, stamp: 's1' }, { t: 'upload-ready', id: 1, offset: 32768 },
  ],
  fileFromClient: [
    { t: 'tree', req: 2, path: 'C:\\x' }, { t: 'mkdir', req: 3, rel: 'a/空', batch: id },
    { t: 'download', id: 1, path: 'C:\\x', offset: 4, stamp: 's1' }, { t: 'download', id: 1, path: '', offer: { id, index: 0 } },
    { t: 'upload', id: 1, name: 'b.txt', size: 3, dir: 'C:\\x', rel: 'a/b.txt', batch: id, key: id }, { t: 'upload', id: 1, name: 'b.png', size: 3, clip: id },
  ],
};
const bad = {
  peerFromHost: [{ t: 'auth-code', mac: '', retry: true }],
  controlFromHost: [
    { t: 'offer', offer: { id, kind: 'files', name: 'x', size: 1, items: [{ rel: '../x', size: 1, dir: false }] } },
    { t: 'offer', offer: { id, kind: 'files', name: 'x', size: 1, items: [{ rel: 'a\\x', size: 1, dir: false }] } },
    { t: 'offer', offer: { id, kind: 'files', name: 'x', size: 1, items: [] } },
    { t: 'wallpaper', image: `iVBO${'Ab+/'.repeat(30)}` }, { t: 'wallpaper', image: `/9j/${'Ab-_'.repeat(30)}` }, { t: 'wallpaper', image: `/9j/${'Abcd'.repeat(23_000)}` },
    { t: 'desk', where: 'elsewhere', service: true }, { t: 'wake', wake: { ...wake, macs: ['0A:1b:2c:3d:4e:5f'] } },
    { t: 'lan', lan: { ...lan, port: 0 } }, { t: 'lan', lan: { ...lan, addresses: ['evil.example.com'] } },
  ],
  fileFromHost: [{ t: 'tree', req: 2, entries: [{ rel: '/etc', path: 'x', size: 3, dir: false }], last: true, skipped: 0 }],
};
const permissions = {
  from: { input: true, clipboard: true, files: false, audio: true, system: false, draw: true, someday: true },
  to: { input: true, clipboard: true, files: false, audio: true, system: false, draw: true, record: false, print: false, privacy: false, tunnel: false },
};

export const vectors = {
  code: { session: p.toBase64Url(session), typed: ' 123 456', proof: p.codeProof(session, ' 123 456'), recovery: 'abcd-ef23', recoveryProof: p.codeProof(session, 'abcd-ef23') },
  wake: { key: wakeKey, proof: p.wakeProof(wakeKey) },
  presence: { key: wakeKey, proof: p.presenceProof(wakeKey) },
  account: {
    verifier: wakeKey, challenge: p.challengeOf(wakeKey), url: p.signInUrl('https://desk.example.com', { redirect: 'app', challenge: p.challengeOf(wakeKey), state: id }),
    back: `jrydesk://signin?code=${wakeKey}&state=${id}`, code: wakeKey, state: id,
    licences: [['abcde-fghjk-mnpqr-stuvw', 'ABCDEFGHJKMNPQRSTUVW'], [' ABCDE FGHJK MNPQR STUVW ', 'ABCDEFGHJKMNPQRSTUVW'], ['Shop 2027-vip', 'SHOP2027VIP'], ['ABCDE-FGHJK-MNPQR-STUV_', null], ['A'.repeat(33), null], ['ABCDE', null]],
  },
  lan: { key: wakeKey, hostId: '482915037', nonce: 'c'.repeat(22), proof: p.lanProof(wakeKey, '482915037', 'c'.repeat(22)) },
  totp: { secret: p.toBase32(sha), at: [59_000, 1_111_111_109_000, 20_000_000_000_000].map((ms) => [ms, p.totpCode(sha, p.totpStep(ms))]) },
  book: {
    key: p.formatSyncKey(key), id: p.bookId(key), auth: p.bookAuth(key), link: p.syncLink('https://desk.example.com', key),
    items, sealed: p.toBase64Url(p.sealBook(key, items, nonce)),
    merge: { now: 10_000, a: A, b: B, out: p.mergeBooks(A, B, 10_000) },
  },
  tunnel: { id: 0xfffffffe, op: 2, payload: 'AQID', frame: p.toBase64Url(p.encodeTunnel(0xfffffffe, 2, new Uint8Array([1, 2, 3]))) },
  relative: { good: ['a', 'a/b.txt', '相片/空 白', '...', 'a..b'], bad: ['', '/', 'a/', '/a', '..', 'a/../b', 'a//b', './a', 'C:/x', 'a\\b', 'a\u0000'] },
  permissions, good, bad, codes: p.ERROR_CODES,
};
if (process.argv[1]?.endsWith('make.mjs')) writeFileSync(new URL('v3.json', import.meta.url), `${JSON.stringify(vectors, null, 1)}\n`);
