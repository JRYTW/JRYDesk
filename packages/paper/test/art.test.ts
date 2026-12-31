import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hand, leaf, NIGHT, PALETTES, random, scene, sceneFor, seedOf } from '../src/index.ts';

const paths = () => {
  const out = [leaf(100, 50), ...([1, 2, 3] as const).flatMap((f) => hand(f).map((p) => p.d))];
  for (const motif of ['palm', 'boat', 'peaks', 'house', 'balloon', 'cactus'] as const) out.push(...scene({ w: 300, h: 180, seed: 5, motif }).map((s) => s.d));
  return out;
};

describe('paper art', () => {
  it('uses only the path commands that the Swift reader knows', () => {
    for (const d of paths()) expect(d).toMatch(/^(M-?[\d.]+ -?[\d.]+|L-?[\d.]+ -?[\d.]+|C(-?[\d.]+ ){5}-?[\d.]+|Z)+$/);
  });
  it('gives a computer the same picture every time, and others another one', () => {
    const id = (s: string) => createHash('sha256').update(JSON.stringify(sceneFor(s, 300, 180))).digest('hex');
    expect(id('482915037')).toBe(id('482915037'));
    expect(new Set(Array.from({ length: 40 }, (_, i) => id(String(482915037 + i)))).size).toBe(40);
  });
  it('has every colour in every palette', () => {
    for (const p of [...PALETTES, NIGHT]) expect(Object.values(p).every((c) => /^#[0-9a-f]{6}$/.test(c))).toBe(true);
  });
  it('matches the numbers that the Swift port is tested with', () => {
    const r = random(seedOf('482915037'));
    expect([seedOf('482915037'), r(), r(), r()]).toMatchSnapshot();
  });
});
