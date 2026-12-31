import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LOOK, LOOK_PALETTES, TABLES, applyLook, readLook } from '../src/look.ts';

const css = readFileSync(new URL('../paper.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
type Theme = 'light' | 'dark';

/** Declarations of the rule with exactly this selector, as they are for one theme. */
function tokens(selector: string, theme: Theme): Record<string, string> {
  const body = [...css.matchAll(/(?:^|\n)(:root[^{\n]*) \{([^}]*)\}/g)].filter((m) => m[1] === selector && !m[2]!.includes('color-scheme')).map((m) => m[2]).join(';');
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+)/g)].map(([, name, value]) => {
    const both = /^var\(--light, ([^)]+)\) var\(--dark, ([^)]+)\)$/.exec(value!.trim());
    return [name!, both ? both[theme === 'light' ? 1 : 2]! : value!.trim()];
  }));
}
function look(palette: string, theme: Theme, contrast: boolean): Record<string, string> {
  const all = { ...tokens(':root', theme), ...tokens(`:root[data-palette='${palette}']`, theme), ...(contrast ? tokens(':root[data-contrast]', theme) : {}) };
  const resolve = (v: string): string => (/^var\((--[\w-]+)\)$/.test(v) ? resolve(all[v.slice(4, -1)]!) : v);
  return Object.fromEntries(Object.entries(all).map(([k, v]) => [k, resolve(v)]));
}

const rgb = (hex: string): number[] => {
  if (!/^#[0-9a-f]{6}$/.test(hex)) throw new Error(`no colour: ${hex}`);
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
};
const luminance = (hex: string): number => {
  const [r, g, b] = rgb(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
const hue = (hex: string): number => {
  const [r, g, b] = rgb(hex) as [number, number, number];
  return (Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180) / Math.PI;
};
const chroma = (hex: string): number => Math.max(...rgb(hex)) - Math.min(...rgb(hex));

/** Every text of the web client, the program and its dialogs is one of these on one of those. */
const PAIRS: [text: string, on: string[]][] = [
  ['--ink', ['--table', '--sheet', '--sheet-2', '--danger-sheet', '--warn-sheet']],
  ['--ink-2', ['--table', '--sheet', '--sheet-2']],
  ['--lagoon', ['--table', '--sheet', '--sheet-2']],
  ['--danger', ['--table', '--sheet', '--sheet-2', '--danger-sheet']],
  ['--on-lagoon', ['--lagoon']], ['--on-coral', ['--coral']], ['--on-sun', ['--sun']],
];
const looks = LOOK_PALETTES.flatMap((p) => (['light', 'dark'] as const).flatMap((t) => [false, true].map((c) => [p, t, c] as const)));

describe('looks', () => {
  it.each(looks)('%s, %s, high contrast %s: every text can be read', (palette, theme, contrast) => {
    const c = look(palette, theme, contrast);
    const weak = PAIRS.flatMap(([text, on]) => on.map((s) => [text, s, ratio(c[text]!, c[s]!)] as const)).filter(([, , r]) => r < (contrast ? 7 : 4.5));
    expect(weak).toEqual([]);
  });
  it.each(looks)('%s, %s, high contrast %s: what is live does not look like an action', (palette, theme, contrast) => {
    const c = look(palette, theme, contrast);
    const turn = Math.abs(((hue(c['--coral']!) - hue(c['--lagoon']!) + 540) % 360) - 180);
    expect(turn > 40 || Math.abs(chroma(c['--coral']!) - chroma(c['--lagoon']!)) > 0.35).toBe(true);
  });
  it('edges can be seen in high contrast', () => {
    for (const [p, t] of looks) for (const s of ['--table', '--sheet', '--sheet-2']) expect(ratio(look(p, t, true)['--edge']!, look(p, t, true)[s]!)).toBeGreaterThan(3);
  });
  it('every palette has colours of its own', () => {
    for (const t of ['light', 'dark'] as const) for (const token of ['--table', '--sheet-2', '--ink', '--lagoon']) expect(new Set(LOOK_PALETTES.map((p) => look(p, t, false)[token])).size).toBe(LOOK_PALETTES.length);
  });
  it('windows have the colour of their page before it is there', () => {
    for (const p of LOOK_PALETTES) {
      expect(TABLES[p]).toEqual((['light', 'dark'] as const).map((t) => look(p, t, false)['--table']));
      expect(look(p, 'light', false)['--stage']).toBe(TABLES[p][1]);
    }
  });
  it('reads whatever was stored', () => {
    expect(readLook(null)).toEqual(DEFAULT_LOOK);
    expect(readLook({ theme: 'x', palette: '__proto__', size: 1000, contrast: 1, calm: 'yes', language: '<b>' })).toEqual(DEFAULT_LOOK);
    const mine = { theme: 'dark', palette: 'plum', size: 130, contrast: true, calm: true, language: 'ja' };
    expect(readLook({ ...mine, more: 1 })).toEqual(mine);
  });
  it('writes the attributes that the style sheet looks for', () => {
    const set = new Map<string, unknown>();
    const root = { dataset: {} as Record<string, string>, toggleAttribute: (n: string, on: boolean) => void set.set(n, on) };
    applyLook(root as unknown as HTMLElement, { ...DEFAULT_LOOK, theme: 'dark', palette: 'ocean', calm: true });
    expect(root.dataset).toEqual({ theme: 'dark', palette: 'ocean' });
    expect([...set]).toEqual([['data-contrast', false], ['data-calm', true]]);
    for (const a of ['data-theme', 'data-palette', ...set.keys()]) expect(css).toContain(`:root[${a}`);
  });
});
