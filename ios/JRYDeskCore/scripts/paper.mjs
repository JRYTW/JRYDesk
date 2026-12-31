// Writes Tests/JRYDeskCoreTests/Fixtures/paper.json from packages/paper, so that the phone draws the same pictures as
// Windows and the web. Run: node scripts/paper.mjs
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

if (!process.execArgv.includes('--experimental-strip-types')) {
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', import.meta.filename], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
const src = (f) => new URL(`../../../packages/paper/src/${f}.ts`, import.meta.url).href;
const [shapes, art, { hand }] = await Promise.all([import(src('shapes')), import(src('scene')), import(src('hand'))]);

const sheets = (list) => list.map(({ d, ink, depth, hole, role }) => ({ d, ink, depth, hole: !!hole, sun: role === 'sun' }));
const ids = ['482915037', '731204886', '265590413', '100200300', '915482037', '555123456', '672910834', '318274650', '999999999'];
const seeds = ids.map((id) => {
  const r = shapes.random(shapes.seedOf(id));
  return { id, seed: shapes.seedOf(id), random: [r(), r(), r(), r()] };
});
const hosts = ids.map((id) => {
  const s = art.sceneFor(id, 240, 150);
  return { id, w: 240, h: 150, sheets: sheets(s.sheets), palette: s.palette };
});
const scenes = ['palm', 'boat', 'peaks', 'house', 'balloon', 'cactus'].flatMap((motif) => [[300, 180, 5, 1], [380, 380, 11, 0.93], [393, 310, 4_000_000_007, 1]]
  .map(([w, h, seed, open]) => ({ w, h, seed, open, motif, sheets: sheets(art.scene({ w, h, seed, motif, open })) })));
writeFileSync(path.resolve(import.meta.dirname, '..', 'Tests/JRYDeskCoreTests/Fixtures/paper.json'), JSON.stringify({
  seeds, hosts, scenes, palettes: art.PALETTES, night: art.NIGHT,
  hands: [1, 2, 3].map(hand), leaf: shapes.leaf(158, 80), capsule: shapes.capsule(3, 4, 3, 4, 5),
}));
console.log(`${hosts.length} computers, ${scenes.length} scenes`);
