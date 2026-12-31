import { describe, expect, it } from 'vitest';
import { GestureRecognizer, type GestureAction } from '../src/input/gestures.ts';

const kinds = (a: GestureAction[]) => a.map((x) => x.t);

describe('one finger', () => {
  it('taps immediately on touch-up', () => {
    const g = new GestureRecognizer();
    expect(g.down(1, 100, 50, 0)).toEqual([]);
    expect(g.move([{ id: 1, x: 104, y: 52 }], 30)).toEqual([]);
    expect(g.up(1, 80)).toEqual([{ t: 'tap', x: 100, y: 50, count: 1 }]);
    expect(g.nextDeadline()).toBeNull();
  });
  it('makes a double tap from two taps at the same position', () => {
    const g = new GestureRecognizer();
    g.down(1, 100, 50, 0);
    g.up(1, 60);
    g.down(2, 112, 58, 200);
    expect(g.up(2, 260)).toEqual([{ t: 'tap', x: 100, y: 50, count: 2 }]);
  });
  it.each([
    ['too late', 100, 400],
    ['too far', 200, 200],
  ])('treats a second tap that is %s as a new one', (_n, x, t) => {
    const g = new GestureRecognizer();
    g.down(1, 100, 50, 0);
    g.up(1, 60);
    g.down(1, x, 50, t);
    expect(g.up(1, t + 50)).toEqual([{ t: 'tap', x, y: 50, count: 1 }]);
  });
  it('long press fires while the finger is down, once, with no tap after it', () => {
    const g = new GestureRecognizer();
    g.down(1, 10, 20, 1000);
    expect(g.nextDeadline()).toBe(1500);
    expect(g.tick(1499)).toEqual([]);
    expect(g.tick(1500)).toEqual([{ t: 'longpress', x: 10, y: 20 }]);
    expect(g.move([{ id: 1, x: 90, y: 90 }], 1600)).toEqual([]);
    expect(g.up(1, 1700)).toEqual([]);
  });
  it('recognises a long press even if the timer never ran', () => {
    const g = new GestureRecognizer();
    g.down(1, 10, 20, 0);
    expect(kinds(g.up(1, 900))).toEqual(['longpress']);
  });
  it('moves without tapping', () => {
    const g = new GestureRecognizer();
    g.down(1, 0, 0, 0);
    expect(g.move([{ id: 1, x: 20, y: 0 }], 20)).toEqual([{ t: 'move', x: 20, y: 0, dx: 20, dy: 0, dt: 20 }]);
    expect(g.tick(2000)).toEqual([]);
    expect(g.move([{ id: 1, x: 25, y: 5 }], 30)).toEqual([{ t: 'move', x: 25, y: 5, dx: 5, dy: 5, dt: 10 }]);
    expect(kinds(g.up(1, 40))).toEqual(['move-end']);
  });
});

describe('tap then drag', () => {
  const start = () => {
    const g = new GestureRecognizer();
    g.down(1, 100, 100, 0);
    g.up(1, 50);
    g.down(1, 102, 100, 150);
    return g;
  };
  it('presses at the start, follows, and releases', () => {
    const g = start();
    expect(g.move([{ id: 1, x: 122, y: 100 }], 180)).toEqual([
      { t: 'drag-start', x: 102, y: 100, dx: 20, dy: 0 },
      { t: 'drag-move', x: 122, y: 100, dx: 20, dy: 0, dt: 30 },
    ]);
    expect(kinds(g.move([{ id: 1, x: 130, y: 100 }], 190))).toEqual(['drag-move']);
    expect(g.up(1, 200)).toEqual([{ t: 'drag-end', x: 130, y: 100, cancelled: false }]);
  });
  it('presses when held still', () => {
    const g = start();
    expect(g.tick(650)).toEqual([{ t: 'drag-start', x: 102, y: 100, dx: 0, dy: 0 }]);
    expect(kinds(g.up(1, 700))).toEqual(['drag-end']);
  });
  it('keeps dragging when a finger is added, and ends once when the first lifts', () => {
    const g = start();
    g.move([{ id: 1, x: 130, y: 100 }], 180);
    expect(g.down(2, 300, 300, 200)).toEqual([]);
    expect(g.move([{ id: 2, x: 340, y: 340 }], 210)).toEqual([]);
    expect(kinds(g.move([{ id: 1, x: 140, y: 100 }, { id: 2, x: 350, y: 340 }], 220))).toEqual(['drag-move']);
    expect(kinds(g.up(1, 230))).toEqual(['drag-end']);
    expect(g.move([{ id: 2, x: 0, y: 0 }], 240)).toEqual([]);
    expect(g.up(2, 250)).toEqual([]);
    expect(g.active).toBe(false);
  });
  it('survives the extra finger lifting first', () => {
    const g = start();
    g.move([{ id: 1, x: 130, y: 100 }], 180);
    g.down(2, 300, 300, 200);
    expect(g.up(2, 210)).toEqual([]);
    expect(kinds(g.move([{ id: 1, x: 140, y: 100 }], 220))).toEqual(['drag-move']);
    expect(kinds(g.up(1, 230))).toEqual(['drag-end']);
  });
  it('ends on touchcancel', () => {
    const g = start();
    g.move([{ id: 1, x: 130, y: 100 }], 180);
    expect(g.cancel()).toEqual([{ t: 'drag-end', x: 130, y: 100, cancelled: true }]);
    expect(g.up(1, 200)).toEqual([]);
    expect(g.cancel()).toEqual([]);
  });
  it('ends when the same finger id goes down twice (lost touch-up)', () => {
    const g = start();
    g.move([{ id: 1, x: 130, y: 100 }], 180);
    expect(kinds(g.down(1, 10, 10, 900))).toEqual(['drag-end']);
    expect(kinds(g.up(1, 950))).toEqual(['tap']);
  });
});

describe('two fingers', () => {
  const two = () => {
    const g = new GestureRecognizer();
    g.down(1, 100, 100, 0);
    g.down(2, 200, 100, 20);
    return g;
  };
  it('a tap does nothing', () => {
    const g = two();
    expect(g.up(1, 90)).toEqual([]);
    expect(g.up(2, 110)).toEqual([]);
    expect(g.active).toBe(false);
  });
  it('never becomes a long press', () => {
    const g = two();
    expect(g.nextDeadline()).toBeNull();
    expect(g.tick(5000)).toEqual([]);
  });
  it('waits a moment for a third finger, and then loses none of the travel', () => {
    const g = two();
    expect(g.move([{ id: 1, x: 100, y: 130 }, { id: 2, x: 200, y: 130 }], 60)).toEqual([]);
    expect(g.move([{ id: 1, x: 100, y: 150 }, { id: 2, x: 200, y: 150 }], 120)).toEqual([
      { t: 'pinch-start' }, { t: 'pinch', x: 150, y: 150, scale: 1, dx: 0, dy: 50 },
    ]);
  });
  it('pans without zooming while the distance only trembles', () => {
    const g = two();
    g.move([{ id: 1, x: 100, y: 130 }, { id: 2, x: 200, y: 130 }], 100);
    expect(g.move([{ id: 1, x: 95, y: 160 }, { id: 2, x: 205, y: 160 }], 120)).toEqual([{ t: 'pinch', x: 150, y: 160, scale: 1, dx: 0, dy: 30 }]);
  });
  it('zooms and pans at once, without a jump at the start', () => {
    const g = two();
    expect(g.move([{ id: 1, x: 70, y: 100 }, { id: 2, x: 210, y: 100 }], 100)).toEqual([
      { t: 'pinch-start' }, { t: 'pinch', x: 140, y: 100, scale: 1, dx: -10, dy: 0 },
    ]);
    expect(g.move([{ id: 1, x: 20, y: 120 }, { id: 2, x: 300, y: 120 }], 120)).toEqual([{ t: 'pinch', x: 160, y: 120, scale: 2, dx: 20, dy: 20 }]);
    expect(g.up(2, 140)).toEqual([{ t: 'pinch-end', cancelled: false }]);
    expect(g.move([{ id: 1, x: 0, y: 0 }], 150)).toEqual([]);
    expect(g.up(1, 160)).toEqual([]);
  });
  it('goes on zooming when more fingers touch late, or lift again', () => {
    const g = two();
    g.move([{ id: 1, x: 50, y: 100 }, { id: 2, x: 250, y: 100 }], 100);
    expect(g.down(3, 300, 300, 600)).toEqual([]);
    expect(g.up(3, 700)).toEqual([]);
    expect(kinds(g.move([{ id: 1, x: 0, y: 100 }], 710))).toEqual(['pinch']);
  });
  it('takes over from a cursor movement, and never ends in a tap', () => {
    const g = new GestureRecognizer();
    g.down(1, 100, 100, 0);
    g.move([{ id: 1, x: 130, y: 100 }], 20);
    expect(kinds(g.down(2, 230, 100, 40))).toEqual(['move-end']);
    g.up(1, 60);
    expect(g.up(2, 70)).toEqual([]);
  });
});

describe('three fingers', () => {
  /** Lands one finger after another, `gap` ms apart. */
  const three = (gap = 0) => {
    const g = new GestureRecognizer();
    g.down(1, 100, 100, 0);
    g.down(2, 200, 100, gap);
    g.down(3, 300, 100, gap * 2);
    return g;
  };
  const shift = (dx: number, dy: number) => [1, 2, 3].map((id) => ({ id, x: id * 100 + dx, y: 100 + dy }));

  it.each([0, 40, 120])('a tap is one middle click, whatever the order (%i ms apart)', (gap) => {
    const g = three(gap);
    const t = gap * 2;
    expect(g.up(2, t + 60)).toEqual([]);
    expect(g.up(1, t + 90)).toEqual([]);
    expect(g.up(3, t + 120)).toEqual([{ t: 'three-tap', x: 200, y: 100 }]);
  });
  it('is no tap when held too long, or with a fourth finger', () => {
    const g = three();
    g.up(1, 90);
    g.up(2, 95);
    expect(g.up(3, 900)).toEqual([]);
    for (const id of [1, 2, 3, 4]) g.down(id, id * 80, 100, 2000);
    for (const id of [1, 2, 3]) expect(g.up(id, 2050)).toEqual([]);
    expect(g.up(4, 2060)).toEqual([]);
  });
  it.each([0, 40, 120])('scrolls with their middle (%i ms apart)', (gap) => {
    const g = three(gap);
    const t = gap * 2 + 20;
    expect(g.move(shift(0, 20), t)).toEqual([{ t: 'scroll-start', x: 200, y: 100 }, { t: 'scroll', dx: 0, dy: 20 }]);
    expect(g.move(shift(9, 20), t + 10)).toEqual([{ t: 'scroll', dx: 9, dy: 0 }]);
    expect(kinds(g.up(1, t + 20))).toEqual(['scroll-end']);
    expect([...g.move([{ id: 2, x: 0, y: 0 }], t + 30), ...g.up(2, t + 40), ...g.up(3, t + 600)]).toEqual([]);
  });
  it('leaks nothing while the fingers land in the middle of the swipe', () => {
    const g = new GestureRecognizer();
    const out: GestureAction[] = [];
    out.push(...g.down(1, 100, 100, 0));
    out.push(...g.move([{ id: 1, x: 100, y: 107 }], 20));
    out.push(...g.down(2, 200, 110, 30));
    out.push(...g.move([{ id: 1, x: 104, y: 122 }, { id: 2, x: 200, y: 126 }], 60));
    out.push(...g.down(3, 300, 130, 80));
    expect(out).toEqual([]);
    expect(kinds(g.move([{ id: 1, x: 104, y: 150 }, { id: 2, x: 200, y: 150 }, { id: 3, x: 300, y: 160 }], 100))).toEqual(['scroll-start', 'scroll']);
  });
  it('takes back a zoom that had already begun when the third finger lands late', () => {
    const g = new GestureRecognizer();
    g.down(1, 100, 100, 0);
    g.down(2, 200, 100, 20);
    expect(kinds(g.move([{ id: 1, x: 100, y: 130 }, { id: 2, x: 200, y: 130 }], 100))).toEqual(['pinch-start', 'pinch']);
    expect(g.down(3, 300, 130, 180)).toEqual([{ t: 'pinch-end', cancelled: true }]);
    expect(kinds(g.move([{ id: 1, x: 100, y: 160 }, { id: 2, x: 200, y: 160 }, { id: 3, x: 300, y: 160 }], 200))).toEqual(['scroll-start', 'scroll']);
  });
  it('reports fling velocity, and none after a rest', () => {
    const swipe = (liftAt: number) => {
      const g = three();
      for (let i = 1; i <= 5; i++) g.move(shift(0, -i * 16), 20 + i * 16);
      return g.up(1, liftAt)[0];
    };
    expect(swipe(104)).toEqual({ t: 'scroll-end', vx: 0, vy: -1 });
    expect(swipe(400)).toEqual({ t: 'scroll-end', vx: 0, vy: 0 });
  });
  it('touchcancel ends a scroll without inertia', () => {
    const g = three();
    g.move(shift(0, 30), 40);
    expect(g.cancel()).toEqual([{ t: 'scroll-end', vx: 0, vy: 0 }]);
  });
});

it('random touch sequences always pair starts with ends, and never run two gestures at once', () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const g = new GestureRecognizer();
  let t = 0;
  let drag = 0;
  let scroll = 0;
  let pinch = 0;
  const down = new Set<number>();
  const check = (as: GestureAction[]) => {
    for (const a of as) {
      if (a.t === 'drag-start') drag++;
      if (a.t === 'drag-end') drag--;
      if (a.t === 'scroll-start') scroll++;
      if (a.t === 'scroll-end') scroll--;
      if (a.t === 'pinch-start') pinch++;
      if (a.t === 'pinch-end') pinch--;
      expect(drag === 0 || drag === 1).toBe(true);
      expect(scroll === 0 || scroll === 1).toBe(true);
      expect(pinch === 0 || pinch === 1).toBe(true);
      expect(drag + scroll + pinch).toBeLessThanOrEqual(1);
    }
  };
  for (let i = 0; i < 20_000; i++) {
    t += rnd(i % 50 === 0 ? 800 : 60);
    const id = rnd(4);
    const op = rnd(20);
    if (op === 0) { check(g.cancel()); down.clear(); }
    else if (op < 6) { check(g.down(id, rnd(400), rnd(400), t)); down.add(id); }
    else if (op < 11) { check(g.up(id, t)); down.delete(id); }
    else check(g.move([{ id, x: rnd(400), y: rnd(400) }], t));
    if (down.size === 0) expect([drag, scroll, pinch, g.active]).toEqual([0, 0, 0, false]);
  }
});
