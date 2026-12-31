import { blob, capsule, ellipse, frond, polygon, random, rect, ridge, seedOf, type Point } from './shapes.ts';

/** One sheet of paper. Sheets are listed from the back to the front. */
export interface Sheet {
  d: string;
  /** Index into the palette of the scene. */
  ink: Ink;
  /** 0 is glued to the back, 1 is the sheet nearest to the viewer: how far it moves and how long its shadow is. */
  depth: number;
  /** The path is a frame with a hole in it. */
  hole?: boolean;
  /** Moves with the state of the connection. */
  role?: 'sun';
}

export type Ink = 'sky' | 'halo' | 'sun' | 'far' | 'mid' | 'near' | 'frame1' | 'frame2' | 'frame3' | 'land' | 'trunk' | 'leaf' | 'leaf2' | 'light' | 'pop';
export type Palette = Record<Ink, string>;

/** Water and land in the depth of a light box; every frame in front of it is a darker paper. */
export const PALETTES: readonly Palette[] = [
  // lagoon: the colours of the app itself
  { sky: '#ffe6b8', halo: '#ffd089', sun: '#ff8552', far: '#8fd0bd', mid: '#4bab94', near: '#23806d', frame3: '#bfe5d6', frame2: '#5cb7a0', frame1: '#0f5e4e', land: '#ffd48a', trunk: '#8a4b32', leaf: '#0f6a55', leaf2: '#1f8a6d', light: '#fff8e9', pop: '#ff8552' },
  // plum
  { sky: '#ffdccb', halo: '#ffbfa8', sun: '#f25f5c', far: '#d9a5c7', mid: '#a86aa4', near: '#734580', frame3: '#f0c9d8', frame2: '#a9689f', frame1: '#4c2a5e', land: '#ffc9a0', trunk: '#5d2c3f', leaf: '#4c2a5e', leaf2: '#734580', light: '#fff3ec', pop: '#ffb84c' },
  // harbour
  { sky: '#fdf0cf', halo: '#ffe09a', sun: '#ffb238', far: '#a3cfe6', mid: '#5a9ecb', near: '#2f6fa3', frame3: '#c9e4f0', frame2: '#6aaed3', frame1: '#1c4a75', land: '#f7d9a0', trunk: '#70452f', leaf: '#1d6b63', leaf2: '#2f8d7d', light: '#fffaf0', pop: '#ff7657' },
  // orchard
  { sky: '#fff0c9', halo: '#ffdc8f', sun: '#ff9d3c', far: '#cfd88a', mid: '#94b04e', near: '#5e8234', frame3: '#e6e7ab', frame2: '#a5bb57', frame1: '#3f5c26', land: '#ffd99a', trunk: '#7a4a2a', leaf: '#3f6d2b', leaf2: '#5e8e38', light: '#fffbea', pop: '#e85d4a' },
  // brick
  { sky: '#ffe9d1', halo: '#ffd0a3', sun: '#fff6df', far: '#f3b48b', mid: '#de7f5b', near: '#b4523d', frame3: '#ffd3b5', frame2: '#e28a63', frame1: '#7d2f2a', land: '#ffdfae', trunk: '#5b2620', leaf: '#2f6b5c', leaf2: '#44897a', light: '#fff7ec', pop: '#2f8d7d' },
  // dusk
  { sky: '#d8dcf8', halo: '#c0c6f3', sun: '#ffd166', far: '#9aa4de', mid: '#6673c0', near: '#434c93', frame3: '#c5cbf0', frame2: '#7f8ad0', frame1: '#282f66', land: '#f3cfa4', trunk: '#4a2f45', leaf: '#28506b', leaf2: '#3a6f87', light: '#f7f7ff', pop: '#ff8a5c' },
];

/** The lamp behind the box is off: not connected, or the dark theme. */
export const NIGHT: Palette = {
  sky: '#2c4a63', halo: '#3a5d78', sun: '#f3e3b2', far: '#2a6470', mid: '#1f4f5b', near: '#173e49', frame3: '#23505a', frame2: '#173d46', frame1: '#0c252c',
  land: '#5d6b62', trunk: '#241c22', leaf: '#0f3533', leaf2: '#17483f', light: '#e9f1ea', pop: '#ffb35c',
};

export type Motif = 'palm' | 'boat' | 'peaks' | 'house' | 'balloon' | 'cactus';
const MOTIFS: readonly Motif[] = ['palm', 'boat', 'peaks', 'house', 'balloon', 'cactus'];

export interface SceneOptions {
  w: number;
  h: number;
  seed: number;
  motif?: Motif;
  /** How much of the picture the opening leaves free. */
  open?: number;
}

/** A light box: frames with hand-cut openings, and behind them a small landscape. */
export function scene({ w, h, seed, motif = MOTIFS[seed % MOTIFS.length]!, open = 1 }: SceneOptions): Sheet[] {
  const rnd = random(seed);
  const u = Math.min(w, h);
  const [cx, cy] = [w / 2, h / 2];
  const sunX = cx + (rnd() - 0.5) * w * 0.24;
  const sunY = h * 0.4;
  const out: Sheet[] = [
    { d: rect(-60, -60, w + 120, h + 120), ink: 'sky', depth: 0 },
    { d: blob(sunX, sunY, u * 0.42, u * 0.42, 0.05, 11, rnd), ink: 'halo', depth: 0.06, role: 'sun' },
    { d: ellipse(sunX, sunY, u * 0.23), ink: 'sun', depth: 0.12, role: 'sun' },
    { d: ridge(w, h, h * 0.6, u * 0.055, 5, rnd), ink: 'far', depth: 0.2 },
  ];
  out.push(...draw(motif, w, h, u, rnd));
  out.push({ d: ridge(w, h, h * 0.82, u * 0.04, 6, rnd), ink: 'near', depth: 0.55 });
  const frame = (ink: Ink, size: number, wobble: number, points: number, depth: number) => {
    out.push({ d: rect(-80, -80, w + 160, h + 160) + blob(cx, cy, w * size * open, h * size * open, wobble, points, rnd), ink, depth, hole: true });
  };
  frame('frame3', 0.475, 0.055, 13, 0.68);
  frame('frame2', 0.52, 0.06, 12, 0.82);
  frame('frame1', 0.57, 0.065, 11, 1);
  return out;
}

function draw(motif: Motif, w: number, h: number, u: number, rnd: () => number): Sheet[] {
  const mid: Sheet = { d: ridge(w, h, h * 0.71, u * 0.045, 5, rnd), ink: 'mid', depth: 0.32 };
  const x = w * (0.42 + rnd() * 0.16);
  const base = h * 0.75;
  switch (motif) {
    case 'palm':
      return [mid, ...palm(x - u * 0.12, base, u * 0.5, 0.45)];
    case 'boat': {
      const s = u * 0.2;
      return [
        { d: polygon([[x, base - s * 1.75], [x, base - s * 0.28], [x - s * 0.85, base - s * 0.28]]), ink: 'light', depth: 0.38 },
        { d: polygon([[x + s * 0.1, base - s * 1.5], [x + s * 0.1, base - s * 0.28], [x + s * 0.8, base - s * 0.28]]), ink: 'pop', depth: 0.42 },
        { d: polygon([[x - s, base - s * 0.16], [x + s, base - s * 0.16], [x + s * 0.62, base + s * 0.34], [x - s * 0.66, base + s * 0.34]]), ink: 'trunk', depth: 0.44 },
        { ...mid, depth: 0.48 },
      ];
    }
    case 'peaks': {
      const p = (px: number, top: number, half: number): Point[] => [[px - half, base + u * 0.1], [px, top], [px + half, base + u * 0.1]];
      const cap = (px: number, top: number, s: number): Point[] => [[px, top], [px + s * 0.5, top + s * 0.72], [px + s * 0.18, top + s * 0.55], [px - s * 0.06, top + s * 0.8], [px - s * 0.24, top + s * 0.55], [px - s * 0.5, top + s * 0.72]];
      return [
        { d: polygon(p(x + u * 0.2, h * 0.42, u * 0.3)), ink: 'mid', depth: 0.28 },
        { d: polygon(cap(x + u * 0.2, h * 0.42, u * 0.16)), ink: 'light', depth: 0.3 },
        { d: polygon(p(x - u * 0.1, h * 0.3, u * 0.38)), ink: 'near', depth: 0.36 },
        { d: polygon(cap(x - u * 0.1, h * 0.3, u * 0.22)), ink: 'light', depth: 0.38 },
        { ...mid, depth: 0.46 },
      ];
    }
    case 'house': {
      const s = u * 0.17;
      return [
        mid,
        { d: rect(x + s * 0.42, base - s * 1.9, s * 0.3, s * 0.7), ink: 'trunk', depth: 0.38 },
        { d: rect(x - s, base - s * 1.05, s * 2, s * 1.4), ink: 'light', depth: 0.4 },
        { d: rect(x - s * 0.2, base - s * 0.55, s * 0.45, s * 0.9), ink: 'near', depth: 0.42 },
        { d: rect(x - s * 0.75, base - s * 0.65, s * 0.36, s * 0.36), ink: 'sun', depth: 0.42 },
        { d: polygon([[x - s * 1.35, base - s * 0.98], [x, base - s * 2.05], [x + s * 1.35, base - s * 0.98]]), ink: 'pop', depth: 0.46 },
        ...palm(x + s * 2.1, base + s * 0.3, u * 0.32, 0.5),
      ];
    }
    case 'balloon': {
      const r = u * 0.17;
      const y = h * 0.36;
      return [
        mid,
        { d: polygon([[x - r * 0.55, y + r * 0.8], [x + r * 0.55, y + r * 0.8], [x + r * 0.22, y + r * 1.55], [x - r * 0.22, y + r * 1.55]]), ink: 'trunk', depth: 0.4 },
        { d: rect(x - r * 0.26, y + r * 1.5, r * 0.52, r * 0.42), ink: 'land', depth: 0.42 },
        { d: ellipse(x, y, r, r * 1.08), ink: 'pop', depth: 0.46 },
        { d: ellipse(x, y, r * 0.62, r * 1.08), ink: 'light', depth: 0.48 },
        { d: ellipse(x, y, r * 0.26, r * 1.08), ink: 'pop', depth: 0.5 },
      ];
    }
    case 'cactus': {
      const s = u * 0.2;
      return [
        mid,
        { d: capsule(x - s * 0.62, base - s * 0.55, x - s * 0.62, base - s * 1.1, s * 0.17), ink: 'leaf2', depth: 0.4 },
        { d: capsule(x - s * 0.62, base - s * 0.55, x, base - s * 0.45, s * 0.17), ink: 'leaf2', depth: 0.4 },
        { d: capsule(x + s * 0.62, base - s * 0.85, x + s * 0.62, base - s * 1.45, s * 0.16), ink: 'leaf2', depth: 0.4 },
        { d: capsule(x + s * 0.62, base - s * 0.85, x, base - s * 0.75, s * 0.16), ink: 'leaf2', depth: 0.4 },
        { d: capsule(x, base + s * 0.4, x, base - s * 1.75, s * 0.27), ink: 'leaf', depth: 0.45 },
        { d: ellipse(x + s * 0.05, base - s * 2.02, s * 0.17, s * 0.13), ink: 'pop', depth: 0.5 },
      ];
    }
  }
}

/** The palm of the logo: a leaning trunk and seven fronds. */
export function palm(x: number, base: number, size: number, depth: number): Sheet[] {
  const top: Point = [x + size * 0.17, base - size * 0.72];
  const trunk = polygon([
    [x - size * 0.055, base + size * 0.12], [x - size * 0.02, base - size * 0.3], [top[0] - size * 0.028, top[1]],
    [top[0] + size * 0.028, top[1]], [x + size * 0.05, base - size * 0.28], [x + size * 0.06, base + size * 0.12],
  ]);
  const f = (deg: number, len: number, ink: Ink, dz: number): Sheet => {
    const a = (deg * Math.PI) / 180;
    return { d: frond(top[0], top[1], size * len, size * 0.105, a, Math.cos(a) >= 0 ? 0.5 : -0.5, 7), ink, depth: depth + dz };
  };
  return [
    f(-118, 0.44, 'leaf2', 0), f(-62, 0.44, 'leaf2', 0),
    { d: trunk, ink: 'trunk', depth: depth + 0.02 },
    f(-172, 0.5, 'leaf', 0.04), f(-8, 0.5, 'leaf', 0.04), f(-146, 0.52, 'leaf2', 0.06), f(-34, 0.52, 'leaf2', 0.06), f(-90, 0.4, 'leaf', 0.07),
    { d: ellipse(top[0], top[1] + size * 0.02, size * 0.045), ink: 'pop', depth: depth + 0.09 },
  ];
}

/** Every computer gets a picture of its own that never changes. */
export function sceneFor(id: string, w: number, h: number): { sheets: Sheet[]; palette: Palette } {
  const seed = seedOf(id);
  return { sheets: scene({ w, h, seed }), palette: PALETTES[(seed >>> 8) % PALETTES.length]! };
}
