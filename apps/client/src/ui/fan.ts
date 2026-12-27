export interface Area {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const LEAF = { length: 138, width: 73, step: 40, label: 94 };
export const LEAVES = 5;
/** How far the outermost leaves reach above and below the button. */
const REACH = 139;
/** Below this the labels cannot be read. */
export const MIN_SCALE = 0.72;

export interface FanPlace {
  /** Where the button sits while the fan is open: it slides along its edge until every leaf has room. */
  x: number;
  y: number;
  scale: number;
  leaves: { angle: number; x: number; y: number }[];
}

/** `at` is the centre of the button, `area` what is free of notches and keyboards. The first leaf is always on top. */
export function fanPlace(at: { x: number; y: number }, right: boolean, area: Area): FanPlace {
  const height = area.y1 - area.y0;
  const scale = Math.min(1, Math.max(MIN_SCALE, height / (2 * REACH)));
  const reach = REACH * scale;
  const y = height < 2 * reach ? (area.y0 + area.y1) / 2 : Math.min(area.y1 - reach, Math.max(area.y0 + reach, at.y));
  const leaves = Array.from({ length: LEAVES }, (_, i) => {
    const turn = (i - (LEAVES - 1) / 2) * LEAF.step;
    const angle = right ? 180 - turn : turn;
    const a = (angle * Math.PI) / 180;
    return { angle, x: Math.cos(a) * LEAF.label * scale, y: Math.sin(a) * LEAF.label * scale };
  });
  return { x: at.x, y, scale, leaves };
}

/** Whether the fan would have to shrink too far, so that the keyboard should make room first. */
export const fanCrowded = (area: Area): boolean => area.y1 - area.y0 < 2 * REACH * MIN_SCALE;

/** Sooner than this, letting go again only leaves the fan open. */
const FLICK_MS = 220;
const LEAST_MOVE = 24;

/** The finger that held the button until the fan opened goes on to a leaf, and picks it by letting go. */
export class FanDrag {
  private moved = false;
  constructor(private readonly x: number, private readonly y: number, private readonly since: number) {}

  /** The leaf that letting go would pick. */
  move(fan: FanPlace, x: number, y: number, now: number): number | null {
    this.moved ||= Math.hypot(x - this.x, y - this.y) >= LEAST_MOVE;
    return this.moved && now - this.since >= FLICK_MS ? leafAt(fan, x, y) : null;
  }
}

/** The leaf in the direction of a finger. */
export function leafAt(fan: FanPlace, x: number, y: number): number | null {
  const dx = x - fan.x;
  const dy = y - fan.y;
  const far = Math.hypot(dx, dy) / (LEAF.length * fan.scale);
  if (far < 0.28 || far > 1.35) return null;
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const off = fan.leaves.map((l) => Math.abs(((l.angle - angle + 540) % 360 + 360) % 360 - 180));
  const least = Math.min(...off);
  return least <= LEAF.step / 2 + 12 ? off.indexOf(least) : null;
}
