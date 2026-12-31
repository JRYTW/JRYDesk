// Writes Tests/JRYDeskCoreTests/Fixtures/vectors3.json: the good messages of packages/protocol/vectors/v3.json with every
// field spoilt in turn, and what the TypeScript original makes of each. Run: node scripts/vectors3.mjs
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

if (!process.execArgv.includes('--experimental-strip-types')) {
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', import.meta.filename], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
const root = path.resolve(import.meta.dirname, '..');
const protocol = new URL('../../../packages/protocol/', import.meta.url);
const p = await import(new URL('src/index.ts', protocol).href);
const { good } = JSON.parse(readFileSync(new URL('vectors/v3.json', protocol), 'utf8'));
const parsers = {
  toServer: p.parseToServer, fromServer: p.parseFromServer, peerFromClient: p.parsePeerFromClient, peerFromHost: p.parsePeerFromHost,
  controlFromHost: p.parseControlFromHost, controlFromClient: p.parseControlFromClient, fileFromClient: p.parseFileFromClient, fileFromHost: p.parseFileFromHost,
};
const token = 'A'.repeat(22);
const mac = 'A'.repeat(43);
const net = { macs: ['0a:1b:2c:3d:4e:5f'], broadcasts: [], key: mac };
good.toServer.push({ t: 'host:register', v: 1, hostSecret: mac, name: 'PC', wake: { macs: net.macs, net: mac, proof: mac } });
good.fromServer.push({ t: 'host:wake', macs: net.macs });
good.controlFromHost.push({
  t: 'welcome', hostName: 'PC', permissions: { input: true, clipboard: true, files: true, audio: true, system: true, draw: true, tunnel: false },
  displays: [], activeDisplayId: '', quality: 'auto', features: ['sas', 'code', 'later'],
});
good.fileFromClient.push(
  { t: 'mkdir', req: 1, rel: 'a/b', batch: token, dir: 'C:\\', clip: token },
  { t: 'upload', id: 1, name: 'a', size: 3, dir: 'C:\\', rel: 'x/a', batch: token, key: token, clip: token },
  { t: 'download', id: 1, path: '', offset: 5, stamp: '5-1', offer: { id: token, index: 499 } },
);
good.fileFromHost.push(
  { t: 'made', req: 4 }, { t: 'upload-ready', id: 1, offset: 7 }, { t: 'file-start', id: 1, name: 'a', size: 9, offset: 9, stamp: 's' },
);

const poison = [
  '__delete__', null, true, false, 0, 1, -1, 1.5, 0.0004, 0.11, 500, 1001, 4294967296, 9007199254740992, '', ' ', 'x', 'x'.repeat(65), '😀'.repeat(33),
  'A'.repeat(7), 'A'.repeat(8), 'A'.repeat(42), 'A'.repeat(65), `${'A'.repeat(42)}=`, [], [null], [1], [0.5, 0.5], [0.5, 1.5], {}, ['code', 'nope', 5, 'code'], 'print', 'image', 'secure',
  '#FF8552', '#ff855', '#ff8552', 'red', '../a', 'a/../b', '/a', 'a/', 'a//b', 'a\\b', 'C:a', 'a\u001fb', 'a\u007fb', '.', '...', 'x/y z', 'é/日本', 'x'.repeat(2049),
  ['0A:1b:2c:3d:4e:5f'], ['0a:1b:2c:3d:4e:5f\n'], ['0a:1b:2c:3d:4e'], ['0a-1b-2c-3d-4e-5f'], Array(5).fill('0a:1b:2c:3d:4e:5f'), Array(4).fill('0a:1b:2c:3d:4e:5f'),
  ['1.2.3.4'], ['1.2.3.256'], ['1.2.3'], ['01.002.003.4'], ['1.2.3.4.5'], ['::1'], Array(9).fill('1.2.3.4'), net, { ...net, macs: [] }, JSON.stringify(net),
  { id: token, index: 500 }, { id: token, index: -1 }, { id: 'short', index: 0 }, { id: token }, Array(33).fill({ id: 'a', name: 'b', input: true, recording: false }),
];
const paths = (v, at = []) => (v && typeof v === 'object' ? Object.keys(v).flatMap((k) => [[...at, k], ...paths(v[k], [...at, k])]) : []);
const samples = new Map();
const add = (kind, message) => {
  const text = JSON.stringify(message);
  const out = parsers[kind](text);
  samples.set(kind + text, [kind, text, out === null ? null : JSON.stringify(out)]);
  return out;
};
for (const [kind, list] of Object.entries(good)) {
  for (const m of list) {
    if (add(kind, m) === null) throw new Error(`refused: ${kind} ${JSON.stringify(m)}`);
    for (const at of paths(m)) {
      for (const bad of poison) {
        const copy = structuredClone(m);
        const last = at.at(-1);
        const holder = at.slice(0, -1).reduce((o, k) => o[k], copy);
        if (bad === '__delete__') Array.isArray(holder) ? holder.splice(Number(last), 1) : delete holder[last];
        else holder[last] = bad;
        add(kind, copy);
      }
    }
  }
}
const list = [...samples.values()];
writeFileSync(path.join(root, 'Tests', 'JRYDeskCoreTests', 'Fixtures', 'vectors3.json'), JSON.stringify({ samples: list }));
console.log(`${list.length} messages, ${list.filter((s) => s[2] !== null).length} of them valid`);
