// Writes Tests/JRYDeskCoreTests/Fixtures/vectors.json from packages/protocol, so that the Swift port is checked
// against the TypeScript original. Run: node scripts/vectors.mjs
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

// Node 22 needs a flag to import .ts files directly.
if (!process.execArgv.includes('--experimental-strip-types')) {
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', import.meta.filename], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
const root = path.resolve(import.meta.dirname, '..');
const p = await import(new URL('../../../packages/protocol/src/index.ts', import.meta.url).href);

const b64 = (n, fill) => p.toBase64Url(new Uint8Array(n).fill(fill));
const mac43 = 'A'.repeat(43);
const n32 = 'n'.repeat(32);

// ---------------------------------------------------------------- strings and crypto

const strings = [
  '', 'abc', '密碼', '😀👨‍👩‍👧', 'a/b\\c"d', '\b\f\n\r\t', '\u0000\u0001\u001f\u007f\u0080\u009f', '\u2028\u2029\ufeff', "'<>&", 'é', 'e\u0301',
  'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\na=fingerprint:sha-256 AA:BB\r\n', '\uffff\ufffe', '\r\n', '\u200b\u202e',
];
const escapes = strings.map((s) => ({ s: [...Buffer.from(s, 'utf8')], json: JSON.stringify(s) }));

const pbkdf2 = [];
for (const [password, salt, iterations] of [
  ['密碼abc', b64(16, 7), 50_000], ['correct horse', b64(24, 255), 1000], ['', b64(16, 0), 1000], ['ﬁＡ①㌔ｶﾞ', b64(16, 9), 1000],
  ['e\u0301\u212b', b64(17, 3), 1000], ['x'.repeat(200), b64(32, 1), 1000], ['😀/"\\', b64(16, 200), 2],
]) pbkdf2.push({ password, salt, iterations, key: p.toBase64Url(await p.deriveKey(password, salt, iterations)) });

const contexts = [];
for (const method of ['password', 'token', 'prompt']) {
  for (const [i, c] of [
    { hostId: '123456789', clientNonce: 'c'.repeat(32), hostNonce: 'h'.repeat(32), deviceId: 'd'.repeat(32) },
    { hostId: '987654321', clientNonce: 'a/"\\\n', hostNonce: '😀\u2028', deviceId: '裝置\u0001' },
  ].entries()) {
    const key = new Uint8Array(32).map((_, k) => (k * 37 + i) & 255);
    const ctx = { ...c, method };
    const session = p.sessionKey(key, ctx);
    contexts.push({
      ...ctx, key: p.toBase64Url(key), clientProof: p.clientProof(key, ctx), hostProof: p.hostProof(key, ctx), sessionKey: p.toBase64Url(session),
      sdp: strings.map((s) => ({ s, offer: p.sdpMac(session, 'offer', s), answer: p.sdpMac(session, 'answer', s) })),
    });
  }
}
const base64url = [0, 1, 2, 3, 31, 32, 33].map((n) => ({ hex: Buffer.from(new Uint8Array(n).map((_, i) => 250 - i * 7)).toString('hex') }))
  .map((v) => ({ ...v, text: p.toBase64Url(Buffer.from(v.hex, 'hex')) }));
const badBase64url = ['a', 'ab=', 'a+b/', 'abcde', 'ab c', 'ab\n', '密'].map((text) => {
  let ok = true;
  try { p.fromBase64Url(text); } catch { ok = false; }
  if (ok) throw new Error(`expected ${text} to be refused`);
  return text;
});

// ------------------------------------------------------------------------ messages

const perms = { input: true, clipboard: true, files: false, audio: true, system: false };
const display = { id: '1', name: 'DELL 27"', width: 2560, height: 1440, primary: true };
const entry = { name: '照片.jpg', path: 'C:\\照片.jpg', kind: 'file', size: 123456789012, modified: 1766400000123 };
const ice = [{ urls: ['stun:a:3478', 'turns:b'], username: 'u', credential: 'c' }, { urls: [] }];
const cand = { candidate: 'candidate:1 1 udp 1 10.0.0.1 5 typ host', sdpMid: '0', sdpMLineIndex: 0 };

const valid = {
  toServer: [
    { t: 'host:register', v: 1, hostId: '123456789', hostSecret: mac43, name: '書房' }, { t: 'host:register', v: 1, hostSecret: mac43, name: '' },
    { t: 'host:register', v: 1, hostSecret: mac43, name: 'PC', serverKey: '金鑰' },
    { t: 'client:connect', v: 1, hostId: '123456789' }, { t: 'relay', sessionId: 's', data: { a: [1, 2.5, null, 'x/y'] } }, { t: 'relay', sessionId: 's', data: null },
    { t: 'session:end', sessionId: 's', reason: 'client-left' },
  ],
  fromServer: [
    { t: 'host:registered', hostId: '123456789', iceServers: ice }, { t: 'client:connected', sessionId: 's', iceServers: [] },
    { t: 'session:new', sessionId: 's', ip: '::1', iceServers: ice }, { t: 'relay', sessionId: 's', data: 'x' }, { t: 'session:end', sessionId: 's', reason: 'closed-by-host' },
    { t: 'error', code: 'host-offline' }, { t: 'error', code: 'rate-limited', message: '慢一點' }, { t: 'error', code: 'server-key' },
  ],
  peerFromClient: [
    { t: 'hello', clientNonce: n32, clientName: '我的 iPhone', deviceId: n32 }, { t: 'auth', method: 'password', mac: mac43 }, { t: 'auth', method: 'prompt', mac: '' },
    { t: 'sdp', type: 'answer', sdp: 'v=0\r\n', mac: mac43 }, { t: 'ice', candidate: cand }, { t: 'ice', candidate: null },
    { t: 'ice', candidate: { candidate: '', sdpMid: null, sdpMLineIndex: null } },
  ],
  peerFromHost: [
    { t: 'challenge', hostNonce: n32, salt: n32, iterations: 100000, hostName: 'PC', methods: ['password', 'token', 'prompt'] }, { t: 'auth-pending' },
    { t: 'auth-ok', mac: mac43, permissions: perms }, { t: 'auth-ok', mac: '', permissions: perms }, { t: 'auth-ok', mac: mac43, permissions: perms, iceServers: ice }, { t: 'auth-fail', reason: 'locked', retryAfterMs: 60000 },
    { t: 'auth-fail', reason: 'wrong-credentials' }, { t: 'sdp', type: 'offer', sdp: 'v=0', mac: '' }, { t: 'ice', candidate: cand }, { t: 'ice', candidate: null },
  ],
  input: [
    { t: 'move', x: 0.5, y: 1 }, { t: 'move', x: 0.000001, y: 0.1 }, { t: 'rel', dx: -4, dy: 10000 }, { t: 'btn', b: 'left', down: true }, { t: 'btn', b: 'middle', down: false, x: 0.25, y: 0 },
    { t: 'wheel', dx: 0, dy: -120 }, { t: 'key', code: 'ControlLeft', down: true }, { t: 'text', s: '你好😀' }, { t: 'text', s: 'x'.repeat(4000) },
    { t: 'combo', codes: ['ControlLeft', 'KeyC'] }, { t: 'release' },
  ],
  controlFromHost: [
    { t: 'welcome', hostName: 'PC', permissions: perms, displays: [display], activeDisplayId: '1', quality: 'balanced' }, { t: 'displays', displays: [], activeDisplayId: '' },
    { t: 'permissions', permissions: perms }, { t: 'quality', quality: 'sharp' }, { t: 'cursor', x: 0, y: 1, inside: false }, { t: 'clipboard', text: '' }, { t: 'clipboard', text: '字'.repeat(60000) },
    { t: 'chat', text: 'hi', at: 1766400000123 }, { t: 'token', token: mac43, expiresAt: null, persistent: true }, { t: 'token', token: mac43, expiresAt: 5, persistent: false },
    { t: 'pong', id: 7 }, { t: 'notice', code: 'permission-denied', detail: 'input' }, { t: 'notice', code: 'action-failed' }, { t: 'bye', reason: 'host-quit' },
  ],
  controlFromClient: [
    { t: 'set-display', id: 'a' }, { t: 'set-quality', quality: 'smooth' }, { t: 'set-audio', enabled: true }, { t: 'clipboard', text: 'a\nb' }, { t: 'chat', text: '嗨', at: 1 },
    { t: 'system', action: 'lock' }, { t: 'trust' }, { t: 'ping', id: 0 }, { t: 'bye' },
  ],
  fileFromClient: [
    { t: 'list', req: 1, path: '' }, { t: 'download', id: 4294967295, path: 'C:\\a' }, { t: 'upload', id: 0, name: 'a', size: 0 }, { t: 'upload', id: 1, name: 'a', size: 9007199254740991, dir: 'C:\\' },
    { t: 'upload-end', id: 1 }, { t: 'file-cancel', id: 1 },
  ],
  fileFromHost: [
    { t: 'listing', req: 1, path: 'C:\\', parent: '', entries: [entry, { ...entry, kind: 'dir', size: 0 }], truncated: true }, { t: 'listing', req: 1, path: '', parent: null, entries: [], truncated: false },
    { t: 'list-error', req: 1, code: 'denied' }, { t: 'file-start', id: 1, name: 'a', size: 5 }, { t: 'file-end', id: 1 }, { t: 'upload-ready', id: 1 }, { t: 'upload-done', id: 1, path: 'C:\\a' },
    { t: 'file-error', id: 1, code: 'too-large' }, { t: 'file-cancel', id: 1 },
  ],
};
const parsers = {
  toServer: p.parseToServer, fromServer: p.parseFromServer, peerFromClient: p.parsePeerFromClient, peerFromHost: p.parsePeerFromHost, input: p.parseInput,
  controlFromHost: p.parseControlFromHost, controlFromClient: p.parseControlFromClient, fileFromClient: p.parseFileFromClient, fileFromHost: p.parseFileFromHost,
};

// Every field of every valid message is replaced by each of these; the original decides which results are valid.
const poison = [
  '__delete__', null, true, false, 0, 1, -1, 2, 1.5, -0.5, 65, 65535, 65536, 4294967296, 9007199254740992, 1e300, '', ' ', '1', 'x', 'true', 'x'.repeat(65), 'x'.repeat(129), 'x'.repeat(4097),
  '😀'.repeat(32), '😀'.repeat(33), 'A'.repeat(42), 'A'.repeat(44), `${'A'.repeat(42)}\n`, `${'A'.repeat(42)}=`, '012345678', '1234567890', '１２３４５６７８９', [], [null], ['password'], ['KeyA', 'KeyB', 'KeyC', 'KeyD', 'KeyE', 'KeyF'],
  Array(7).fill('KeyA'), {}, { t: 'x' }, JSON.stringify(perms), JSON.stringify(cand), Array(33).fill(display), Array(17).fill({ urls: [] }), [{ urls: ['http://x'] }], 'Password', 'LEFT',
];
const paths = (v, at = []) => (v && typeof v === 'object' ? Object.keys(v).flatMap((k) => [[...at, k], ...paths(v[k], [...at, k])]) : []);
const samples = [];
const seen = new Set();
const add = (kind, text) => {
  const key = kind + text;
  if (seen.has(key)) return;
  seen.add(key);
  const out = parsers[kind](text);
  samples.push([kind, text, out === null ? null : JSON.stringify(out)]);
};
for (const [kind, list] of Object.entries(valid)) {
  for (const m of list) {
    add(kind, JSON.stringify(m));
    if (parsers[kind](JSON.stringify(m)) === null) throw new Error(`refused: ${kind} ${JSON.stringify(m).slice(0, 100)}`);
    add(kind, JSON.stringify({ evil: { a: 1 }, ...m, zzz: [1] }));
    add(kind, JSON.stringify(JSON.stringify(m)));
    if (JSON.stringify(m).length > 3000) continue;
    for (const at of paths(m)) {
      for (const bad of poison) {
        const copy = structuredClone(m);
        const last = at.at(-1);
        const holder = at.slice(0, -1).reduce((o, k) => o[k], copy);
        if (bad === '__delete__') Array.isArray(holder) ? holder.splice(Number(last), 1) : delete holder[last];
        else holder[last] = bad;
        add(kind, JSON.stringify(copy));
      }
    }
  }
  for (const raw of ['', ' ', 'null', '1', '[]', '{}', '{bad', '"x"', '{"t":null}', '{"t":1}', '{"t":["bye"]}', '{"t":"nope"}', '{"t":"__proto__"}']) add(kind, raw);
}
for (const raw of [
  '{"t":"move","x":0.5,"y":1} ', '\t\r\n{ "t" : "move" , "x" : 5e-1 , "y" : 1E0 }', '{"t":"move","x":0.5,"y":1}x', '{"t":"move","x":0.5,"y":1,}', '{"t":"move","x":.5,"y":1}', '{"t":"move","x":0.5,"y":01}',
  '{"t":"move","x":+0.5,"y":1}', '{"t":"move","x":1.,"y":1}', '{"t":"move","x":1e999,"y":1}', '{"t":"move","x":-1e999,"y":1}', '{"t":"move","x":1e-999,"y":1}', '{"t":"move","x":-0,"y":1}', '{"t":"move","x":NaN,"y":1}',
  '{"t":"move","x":0.5,"x":0.25,"y":1}', '{"t":"move","t":"release"}', '{"\\u0074":"\\u0072elease"}', '{"t":"text","s":"\\ud83d\\ude00\\/\\u0000"}', '{"t":"text","s":"a\nb"}', '{"t":"text","s":"\\x41"}', '{"t":"text","s":"\\u00g0"}',
  '{"t":"text","s":"abc', '{"t":"text","s":"\\', '{"t":"text","s":"\\u12', "{'t':'release'}", '{"t":"release"}\u00a0', '\ufeff{"t":"release"}', '{"t":"release"/**/}', '{"t":"key","code":"\u212aeyA","down":true}', '{"t":"key","code":"KeyA\u0301","down":true}',
  `{"t":"move","x":0.${'1'.repeat(400)},"y":1}`, `{"t":"rel","dx":${'9'.repeat(400)},"dy":0}`,
]) add('input', raw);

const dir = path.join(root, 'Tests', 'JRYDeskCoreTests', 'Fixtures');
writeFileSync(path.join(dir, 'vectors.json'), JSON.stringify({ escapes, pbkdf2, contexts, base64url, badBase64url, samples }));
console.log(`${samples.length} messages, ${samples.filter((s) => s[2] !== null).length} of them valid`);
