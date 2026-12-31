import { writeFileSync } from 'node:fs';
import { hand, NIGHT, PALETTES, scene, sceneFor, type Palette, type Sheet } from '../src/index.ts';
const svg = (sheets: Sheet[], p: Palette, w: number, h: number, k: number) => `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${sheets.map((s) => `<path d="${s.d}" fill="${p[s.ink]}" ${s.hole ? 'fill-rule="evenodd"' : ''} style="filter:drop-shadow(0 ${(1 + s.depth * 7) * k}px ${(1.5 + s.depth * 9) * k}px #0a2a2a${s.depth ? '66' : '00'})"/>`).join('')}</svg>`;
const ids = ['482915037', '731204886', '265590413', '100200300', '915482037', '555123456', '672910834', '318274650'];
const TONE = { skin: '#fff6e4', shade: '#ead9ba', nail: '#ffd9c4', cuff: '#ff8552', cuff2: '#fff8e9' };
const hands = ([1, 2, 3] as const).map((f) => `<svg viewBox="-70 -40 220 300" width="190">${hand(f).map((p) => `<path d="${p.d}" fill="${TONE[p.tone]}" style="filter:drop-shadow(0 2px 2px #0a2a2a55)"/>`).join('')}</svg>`).join('');
writeFileSync(new URL('./out.html', import.meta.url), `<!doctype html><meta charset=utf-8><style>body{margin:20px;background:#dfeee8;display:flex;flex-wrap:wrap;gap:16px}svg{border-radius:18px}</style>
${svg(scene({ w: 560, h: 360, seed: 7, motif: 'palm' }), PALETTES[0]!, 560, 360, 1)}${svg(scene({ w: 560, h: 360, seed: 7, motif: 'palm' }), NIGHT, 560, 360, 1)}
${ids.map((id) => { const s = sceneFor(id, 270, 160); return svg(s.sheets, s.palette, 270, 160, 0.6); }).join('')}${hands}`);
