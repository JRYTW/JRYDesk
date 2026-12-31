import { describe, expect, it } from 'vitest';
import { FanDrag, LEAF, TWIG, fanCrowded, fanPlace, leafAt, twigAt, twigs, type Area } from '../src/ui/fan.ts';

describe('fan menu', () => {
  const screens: [string, Area][] = [
    ['375×667', { x0: 8, y0: 28, x1: 367, y1: 659 }],
    ['393×852', { x0: 8, y0: 67, x1: 385, y1: 810 }],
    ['852×393', { x0: 67, y0: 8, x1: 785, y1: 364 }],
    ['667×375', { x0: 8, y0: 8, x1: 659, y1: 367 }],
    ['568×320', { x0: 8, y0: 8, x1: 560, y1: 312 }],
  ];
  /** Outline of a leaf, as drawn. */
  const outline = (angle: number, k: number) =>
    Array.from({ length: 21 }, (_, i) => i / 20).flatMap((t) => {
      const half = Math.sin(Math.PI * Math.min(1, t * 0.8 + 0.02)) * (LEAF.width / 2);
      const a = (angle * Math.PI) / 180;
      return [-1, 1].map((s) => [(Math.cos(a) * t * LEAF.length - Math.sin(a) * s * half) * k, (Math.sin(a) * t * LEAF.length + Math.cos(a) * s * half) * k] as const);
    });
  it.each(screens)('fits on %s wherever the button is', (_n, area) => {
    for (const right of [true, false]) {
      for (let y = area.y0 + 28; y <= area.y1 - 28; y += 20) {
        const at = { x: right ? area.x1 - 28 : area.x0 + 28, y };
        const f = fanPlace(at, right, area);
        expect(f.x).toBe(at.x);
        for (const l of f.leaves) {
          for (const [dx, dy] of outline(l.angle, f.scale)) {
            expect(f.y + dy).toBeGreaterThan(area.y0 - 7);
            expect(f.y + dy).toBeLessThan(area.y1 + 7);
            expect(f.x + dx).toBeGreaterThan(area.x0 - 7);
            expect(f.x + dx).toBeLessThan(area.x1 + 7);
          }
        }
        expect(f.leaves[0]!.y).toBeLessThan(f.leaves[4]!.y);
        for (let i = 1; i < 5; i++) expect(Math.hypot(f.leaves[i]!.x - f.leaves[i - 1]!.x, f.leaves[i]!.y - f.leaves[i - 1]!.y)).toBeGreaterThan(39);
      }
    }
  });
  it('finds the leaf that a finger is on', () => {
    for (const right of [true, false]) {
      const f = fanPlace({ x: right ? 340 : 36, y: 300 }, right, screens[0]![1]);
      f.leaves.forEach((l, i) => {
        const at = (far: number, turn = 0) => {
          const a = ((l.angle + turn) * Math.PI) / 180;
          return leafAt(f, f.x + Math.cos(a) * LEAF.length * far, f.y + Math.sin(a) * LEAF.length * far);
        };
        expect([at(0.4), at(0.7), at(1.2), at(0.7, 18), at(0.7, -18)]).toEqual([i, i, i, i, i]);
        expect([at(0.2), at(1.5)]).toEqual([null, null]);
      });
      expect(leafAt(f, f.x + (right ? 60 : -60), f.y)).toBeNull();
    }
  });
  it('picks nothing for a flick or a finger that never left', () => {
    const f = fanPlace({ x: 340, y: 300 }, true, screens[0]![1]);
    for (const n of [2, 3, 6]) {
      const all = twigs(f, 2, n, true);
      expect(all[0]!.y).toBeLessThan(all[n - 1]!.y);
      all.forEach((t, i) => {
        expect(f.x + t.x - TWIG.size / 2).toBeGreaterThan(0);
        expect(twigAt(f, all, f.x + t.x + 6, f.y + t.y - 6)).toBe(i);
      });
      expect(twigAt(f, all, f.x, f.y)).toBeNull();
    }
    const [x, y] = [f.x + f.leaves[2]!.x, f.y + f.leaves[2]!.y];
    const drag = new FanDrag(f.x, f.y, 0);
    expect([drag.move(f, f.x - 10, f.y, 500), drag.move(f, x, y, 100), drag.move(f, x, y, 600)]).toEqual([null, null, 2]);
  });
  it('asks the keyboard to go only when it leaves no room', () => {
    expect(fanCrowded({ x0: 0, y0: 0, x1: 390, y1: 440 })).toBe(false);
    expect(fanCrowded({ x0: 0, y0: 0, x1: 800, y1: 160 })).toBe(true);
  });
});
