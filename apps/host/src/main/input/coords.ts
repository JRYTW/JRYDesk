export interface Rect { x: number; y: number; width: number; height: number }
export interface Point { x: number; y: number }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 0..1 on a display → physical pixel. Both edges are reachable (hot corners, scroll bars). */
export function toPhysical(nx: number, ny: number, b: Rect): Point {
  return {
    x: b.x + Math.round(clamp(nx, 0, 1) * (b.width - 1)),
    y: b.y + Math.round(clamp(ny, 0, 1) * (b.height - 1)),
  };
}

/** Physical pixel → 0..1 on a display. */
export function toNormalized(p: Point, b: Rect): { x: number; y: number; inside: boolean } {
  return {
    x: clamp((p.x - b.x) / Math.max(1, b.width - 1), 0, 1),
    y: clamp((p.y - b.y) / Math.max(1, b.height - 1), 0, 1),
    inside: contains(b, p),
  };
}

export const contains = (b: Rect, p: Point) =>
  p.x >= b.x && p.y >= b.y && p.x < b.x + b.width && p.y < b.y + b.height;

export function clampTo(p: Point, b: Rect): Point {
  return { x: clamp(p.x, b.x, b.x + b.width - 1), y: clamp(p.y, b.y, b.y + b.height - 1) };
}

/** Moves a rectangle so that it lies fully inside another one. */
export function fitInto(r: Rect, area: Rect): Rect {
  return {
    ...r,
    x: Math.max(area.x, Math.min(r.x, area.x + area.width - r.width)),
    y: Math.max(area.y, Math.min(r.y, area.y + area.height - r.height)),
  };
}

export function union(rects: readonly Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return {
    x,
    y,
    width: Math.max(...rects.map((r) => r.x + r.width)) - x,
    height: Math.max(...rects.map((r) => r.y + r.height)) - y,
  };
}

/**
 * Physical pixel → the 0..65535 range of MOUSEEVENTF_ABSOLUTE | VIRTUALDESK. Windows computes
 * pixel = value * size / 65536 rounded down, so aim at the middle of the pixel.
 */
export function toAbsolute(p: Point, virtual: Rect): Point {
  const axis = (v: number, origin: number, size: number) =>
    clamp(Math.floor(((v - origin + 0.5) * 65536) / size), 0, 65535);
  return { x: axis(p.x, virtual.x, virtual.width), y: axis(p.y, virtual.y, virtual.height) };
}
