/** Every path uses absolute M, L, C and Z only, so that the Swift side needs no full SVG parser. */

export type Point = readonly [number, number];

const n = (v: number) => String(Math.round(v * 10) / 10);

/** mulberry32: tiny, and gives the same numbers in Swift. */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a over the characters of an id. */
export function seedOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/** A smooth closed curve through the points (Catmull-Rom turned into Béziers). */
export function closed(points: readonly Point[]): string {
  const at = (i: number) => points[(i + points.length) % points.length]!;
  let d = `M${n(at(0)[0])} ${n(at(0)[1])}`;
  for (let i = 0; i < points.length; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d += `C${n(p1[0] + (p2[0] - p0[0]) / 6)} ${n(p1[1] + (p2[1] - p0[1]) / 6)} ${n(p2[0] - (p3[0] - p1[0]) / 6)} ${n(p2[1] - (p3[1] - p1[1]) / 6)} ${n(p2[0])} ${n(p2[1])}`;
  }
  return `${d}Z`;
}

export function polygon(points: readonly Point[]): string {
  return `M${points.map((p) => `${n(p[0])} ${n(p[1])}`).join('L')}Z`;
}

export function rect(x: number, y: number, w: number, h: number): string {
  return polygon([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
}

const K = 0.5523;
export function ellipse(cx: number, cy: number, rx: number, ry = rx): string {
  return `M${n(cx - rx)} ${n(cy)}` +
    `C${n(cx - rx)} ${n(cy - ry * K)} ${n(cx - rx * K)} ${n(cy - ry)} ${n(cx)} ${n(cy - ry)}` +
    `C${n(cx + rx * K)} ${n(cy - ry)} ${n(cx + rx)} ${n(cy - ry * K)} ${n(cx + rx)} ${n(cy)}` +
    `C${n(cx + rx)} ${n(cy + ry * K)} ${n(cx + rx * K)} ${n(cy + ry)} ${n(cx)} ${n(cy + ry)}` +
    `C${n(cx - rx * K)} ${n(cy + ry)} ${n(cx - rx)} ${n(cy + ry * K)} ${n(cx - rx)} ${n(cy)}Z`;
}

/** Hand-cut opening: an ellipse whose edge wanders. */
export function blob(cx: number, cy: number, rx: number, ry: number, wobble: number, points: number, rnd: () => number): string {
  const start = rnd() * Math.PI * 2;
  return closed(Array.from({ length: points }, (_, i): Point => {
    const a = start + (i / points) * Math.PI * 2;
    const r = 1 + (rnd() * 2 - 1) * wobble;
    return [cx + Math.cos(a) * rx * r, cy + Math.sin(a) * ry * r];
  }));
}

/** Land or water: a wavy upper edge, straight down to the bottom. */
export function ridge(w: number, h: number, top: number, swing: number, bumps: number, rnd: () => number): string {
  const pts: Point[] = Array.from({ length: bumps + 3 }, (_, i): Point => [((i - 1) / bumps) * w, top + (rnd() * 2 - 1) * swing]);
  let d = `M${n(pts[0]![0])} ${n(h + 40)}L${n(pts[0]![0])} ${n(pts[0]![1])}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!, p1 = pts[i]!, p2 = pts[i + 1]!, p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    d += `C${n(p1[0] + (p2[0] - p0[0]) / 6)} ${n(p1[1] + (p2[1] - p0[1]) / 6)} ${n(p2[0] - (p3[0] - p1[0]) / 6)} ${n(p2[1] - (p3[1] - p1[1]) / 6)} ${n(p2[0])} ${n(p2[1])}`;
  }
  return `${d}L${n(pts.at(-1)![0])} ${n(h + 40)}Z`;
}

/** A thick line with round ends: fingers, trunks, bars. */
export function capsule(x1: number, y1: number, x2: number, y2: number, r1: number, r2 = r1): string {
  const len = Math.hypot(x2 - x1, y2 - y1) || 1;
  const [ux, uy] = [(x2 - x1) / len, (y2 - y1) / len];
  const [px, py] = [-uy, ux];
  const c = 4 / 3;
  return `M${n(x1 + px * r1)} ${n(y1 + py * r1)}` +
    `C${n(x1 + px * r1 - ux * r1 * c)} ${n(y1 + py * r1 - uy * r1 * c)} ${n(x1 - px * r1 - ux * r1 * c)} ${n(y1 - py * r1 - uy * r1 * c)} ${n(x1 - px * r1)} ${n(y1 - py * r1)}` +
    `L${n(x2 - px * r2)} ${n(y2 - py * r2)}` +
    `C${n(x2 - px * r2 + ux * r2 * c)} ${n(y2 - py * r2 + uy * r2 * c)} ${n(x2 + px * r2 + ux * r2 * c)} ${n(y2 + py * r2 + uy * r2 * c)} ${n(x2 + px * r2)} ${n(y2 + py * r2)}Z`;
}

/** Palm frond with cut notches: from the root (x, y), `angle` in radians, drooping by `bend`. */
export function frond(x: number, y: number, length: number, width: number, angle: number, bend: number, notches = 6): string {
  const spine = (t: number): Point => {
    const a = angle + bend * t;
    return [x + Math.cos(a) * length * t, y + Math.sin(a) * length * t];
  };
  const side = (s: 1 | -1): Point[] => {
    const out: Point[] = [];
    for (let i = 1; i <= notches; i++) {
      const t = i / (notches + 1);
      const half = Math.sin(Math.PI * Math.min(1, t * 0.92 + 0.08)) * width;
      const a = angle + bend * t * 1.6;
      const [cx, cy] = spine(t);
      const [px, py] = [-Math.sin(a) * s, Math.cos(a) * s];
      // Out to the tip of the leaflet, then back towards the rib.
      out.push([cx + px * half + Math.cos(a) * width * 0.35, cy + py * half + Math.sin(a) * width * 0.35]);
      out.push([cx + px * half * 0.42 + Math.cos(a) * width * 0.3, cy + py * half * 0.42 + Math.sin(a) * width * 0.3]);
    }
    return out;
  };
  return polygon([[x, y], ...side(-1), spine(1), ...side(1).reverse()]);
}

/** One leaf of the fan menu: root at (0, 0), pointing up. */
export function leaf(length: number, width: number): string {
  const w = width / 2;
  return `M0 0C${n(-w * 0.5)} ${n(-length * 0.16)} ${n(-w)} ${n(-length * 0.36)} ${n(-w)} ${n(-length * 0.62)}` +
    `C${n(-w)} ${n(-length * 0.86)} ${n(-w * 0.5)} ${n(-length)} 0 ${n(-length)}` +
    `C${n(w * 0.5)} ${n(-length)} ${n(w)} ${n(-length * 0.86)} ${n(w)} ${n(-length * 0.62)}` +
    `C${n(w)} ${n(-length * 0.36)} ${n(w * 0.5)} ${n(-length * 0.16)} 0 0Z`;
}
