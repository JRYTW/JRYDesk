import { parseInput, type InputMessage } from '@jrydesk/protocol';
import { describe, expect, it } from 'vitest';
import { GestureRecognizer } from '../src/input/gestures.ts';
import { PointerController, pointerGain, type PointerMode } from '../src/input/pointer.ts';
import { InputSender } from '../src/input/sender.ts';
import { ViewTransform } from '../src/input/view.ts';

function rig(mode: PointerMode = 'touch', mods: string[] = []) {
  const sent: InputMessage[] = [];
  const frames: ((t: number) => void)[] = [];
  let congested = false;
  const sender = new InputSender(
    {
      send: (m) => {
        expect(parseInput(m)).toEqual(m);
        sent.push(JSON.parse(JSON.stringify(m)));
        return true;
      },
      congested: () => congested,
    },
    (cb) => frames.push(cb),
  );
  const view = new ViewTransform();
  view.setStage(960, 540, { top: 0, right: 0, bottom: 0, left: 0 }, 0);
  view.setVideo(1920, 1080);
  const p = new PointerController({
    sender, view, displaySize: () => ({ width: 1920, height: 1080 }),
    takeModifiers: () => mods, raf: (cb) => frames.push(cb), cancelRaf: () => frames.splice(0),
  });
  p.mode = mode;
  let now = 0;
  const frame = (dt = 16) => {
    now += dt;
    for (const f of frames.splice(0)) f(now);
  };
  const g = new GestureRecognizer();
  const run = (as: ReturnType<typeof g.tick>, t: number) => as.forEach((a) => p.handle(a, t));
  return { sent, sender, view, p, g, run, frame, frames, setCongested: (v: boolean) => (congested = v), take: () => sent.splice(0) };
}

describe('pointer', () => {
  it('clicks where touched, position included', () => {
    const r = rig();
    r.p.handle({ t: 'tap', x: 480, y: 135, count: 1 }, 0);
    expect(r.sent).toEqual([
      { t: 'btn', b: 'left', down: true, x: 0.5, y: 0.25 },
      { t: 'btn', b: 'left', down: false, x: 0.5, y: 0.25 },
    ]);
  });
  it('clicks at the cursor in trackpad mode, with held modifiers around it', () => {
    const r = rig('trackpad', ['ControlLeft']);
    r.p.handle({ t: 'longpress', x: 1, y: 1 }, 0);
    expect(r.sent).toEqual([
      { t: 'key', code: 'ControlLeft', down: true },
      { t: 'btn', b: 'right', down: true },
      { t: 'btn', b: 'right', down: false },
      { t: 'key', code: 'ControlLeft', down: false },
    ]);
  });
  it('sends one merged movement per frame and loses nothing to rounding', () => {
    const r = rig();
    for (let i = 0; i < 10; i++) r.sender.moveBy(0.45, -0.45);
    r.frame();
    expect(r.take()).toEqual([{ t: 'rel', dx: 4, dy: -4 }]);
    r.sender.moveBy(0.5, 0);
    r.frame();
    expect(r.take()).toEqual([{ t: 'rel', dx: 1, dy: 0 }]);
    r.sender.move(0.1, 0.1);
    r.sender.move(0.2, 0.2);
    r.frame();
    expect(r.take()).toEqual([{ t: 'move', x: 0.2, y: 0.2 }]);
  });
  it('holds movement back on a slow link but not before a click', () => {
    const r = rig('trackpad');
    r.setCongested(true);
    r.sender.moveBy(50, 0);
    r.frame();
    r.sender.moveBy(50, 0);
    r.frame();
    expect(r.take()).toEqual([]);
    r.sender.click('left');
    expect(r.take().map((m) => m.t)).toEqual(['rel', 'btn', 'btn']);
  });
  it('does not leap when the finger begins to move, and stays even when the finger is measured unevenly', () => {
    const r = rig('trackpad');
    r.run(r.g.down(1, 100, 100, 0), 0);
    r.run(r.g.move([{ id: 1, x: 109, y: 100 }], 200), 200);
    r.frame();
    expect(r.take()).toEqual([]);
    r.run(r.g.move([{ id: 1, x: 111, y: 100 }], 220), 220);
    r.frame();
    expect((r.take()[0] as { dx: number }).dx).toBeLessThan(5);
    const aims: ({ x: number; y: number } | null)[] = [];
    r.p.onAim = (p) => aims.push(p);
    r.p.onHostCursor(0.5, 0.5, true);
    r.run(r.g.up(1, 240), 240);
    r.run([{ t: 'move', x: 0, y: 0, dx: 30, dy: 0, dt: 16 }, { t: 'move-end' }], 300);
    expect(aims.at(-1)).toBeNull();
    expect(aims.at(-2)!.x).toBeGreaterThan(0.5);
  });
  it('accelerates with speed', () => {
    expect(pointerGain(0.05, 1)).toBeLessThan(1);
    expect(pointerGain(2, 1)).toBeGreaterThan(3 * pointerGain(0.1, 1));
    expect(pointerGain(100, 1)).toBeLessThanOrEqual(5);
  });
  it('three fingers click the middle button: at the cursor, or where they touched', () => {
    const r = rig('trackpad');
    r.p.handle({ t: 'three-tap', x: 480, y: 270 }, 0);
    expect(r.take()).toEqual([{ t: 'btn', b: 'middle', down: true }, { t: 'btn', b: 'middle', down: false }]);
    r.p.mode = 'touch';
    r.p.handle({ t: 'three-tap', x: 480, y: 270 }, 0);
    expect(r.take()[0]).toEqual({ t: 'btn', b: 'middle', down: true, x: 0.5, y: 0.5 });
  });
  it('pans with the cursor while the finger moves it, without waiting for the host', () => {
    const r = rig('trackpad');
    r.view.zoomAt(r.view.width / 2, r.view.height / 2, 3);
    r.p.onHostCursor(0.5, 0.5, true);
    const left = r.view.left;
    for (let i = 0; i < 60; i++) r.p.handle({ t: 'move', x: 100, y: 100, dx: 20, dy: 0, dt: 16 }, i * 16);
    // All the way to the right edge of the display, and no further.
    expect(r.view.left + r.view.contentWidth).toBeCloseTo(r.view.width);
    expect(r.view.left).toBeLessThan(left);
    // What the host says about a moment ago does not pull the picture back; another display does.
    const edge = r.view.left;
    r.p.onHostCursor(0.85, 0.5, true);
    expect(r.view.left).toBe(edge);
    r.p.onHostCursor(0.02, 0.5, true);
    expect(r.view.left).toBeCloseTo(0);
  });

  it('is a trackpad unless told otherwise', () => {
    expect(new PointerController({} as never).mode).toBe('trackpad');
  });
  it('one finger moves the cursor and presses nothing, zoomed or not', () => {
    const r = rig();
    r.p.handle({ t: 'move', x: 480, y: 270, dx: 9, dy: 0, dt: 16 }, 0);
    r.frame();
    expect(r.take()).toEqual([{ t: 'move', x: 0.5, y: 0.5 }]);
    r.view.zoomAt(480, 270, 2);
    const { left } = r.view;
    r.p.handle({ t: 'move', x: 480, y: 270, dx: 9, dy: 0, dt: 16 }, 0);
    r.frame();
    expect(r.take()).toEqual([{ t: 'move', x: 0.5, y: 0.5 }]);
    expect(r.view.left).toBe(left);
  });
  it('two fingers zoom and pan the view and send nothing', () => {
    const r = rig();
    r.run(r.g.down(1, 400, 270, 0), 0);
    r.run(r.g.down(2, 560, 270, 10), 10);
    r.run(r.g.move([{ id: 1, x: 380, y: 270 }, { id: 2, x: 580, y: 270 }], 100), 100);
    r.run(r.g.move([{ id: 1, x: 280, y: 270 }, { id: 2, x: 680, y: 270 }], 120), 120);
    expect(r.view.zoom).toBe(2);
    r.run(r.g.move([{ id: 1, x: 300, y: 280 }, { id: 2, x: 700, y: 280 }], 140), 140);
    expect([r.view.left, r.view.top]).toEqual([-460, -260]);
    r.run([...r.g.up(1, 160), ...r.g.up(2, 170)], 170);
    r.frame();
    expect(r.sent).toEqual([]);
  });
  it('gives the view back when the zoom turns out to be a three-finger scroll', () => {
    const r = rig('trackpad');
    r.view.zoomAt(480, 270, 2);
    const before = r.view.state;
    r.run(r.g.down(1, 400, 200, 0), 0);
    r.run(r.g.down(2, 500, 200, 10), 10);
    r.run(r.g.move([{ id: 1, x: 380, y: 240 }, { id: 2, x: 520, y: 240 }], 100), 100);
    r.run(r.g.move([{ id: 1, x: 360, y: 260 }, { id: 2, x: 540, y: 260 }], 120), 120);
    expect(r.view.state).not.toEqual(before);
    r.run(r.g.down(3, 600, 260, 140), 140);
    expect(r.view.state).toEqual(before);
    r.run(r.g.move([{ id: 1, x: 360, y: 300 }, { id: 2, x: 540, y: 300 }, { id: 3, x: 600, y: 300 }], 160), 160);
    r.frame();
    expect(r.sent).toEqual([{ t: 'wheel', dx: 0, dy: expect.any(Number) }]);
    expect(r.view.state).toEqual(before);
  });
  it('scrolls with the fingers and glides to a stop', () => {
    const r = rig('trackpad');
    r.p.handle({ t: 'scroll-start', x: 1, y: 1 }, 0);
    r.p.handle({ t: 'scroll', dx: 2, dy: -30 }, 0);
    r.p.handle({ t: 'scroll-end', vx: 0, vy: -1 }, 0);
    for (let i = 0; i < 300 && (r.frames.length || r.p.flinging); i++) r.frame();
    const wheel = r.sent.filter((m) => m.t === 'wheel');
    expect(wheel.length).toBeGreaterThan(20);
    expect(wheel.every((m) => m.dy > 0)).toBe(true);
    expect(wheel.at(-1)!.dy).toBeLessThan(wheel[2]!.dy);
    expect(r.p.flinging).toBe(false);
  });
  it.each(['touch', 'trackpad'] as const)('a drag after a tap is not a double click for Windows (%s)', (mode) => {
    const r = rig(mode);
    r.run(r.g.down(1, 480, 270, 0), 0);
    r.run(r.g.up(1, 50), 50);
    r.take();
    r.run(r.g.down(1, 480, 270, 150), 150);
    r.run(r.g.move([{ id: 1, x: 500, y: 270 }], 170), 170);
    const [first, second] = r.sent;
    if (mode === 'touch') expect(first).toEqual({ t: 'btn', b: 'left', down: true, x: 0.5 + 6 / 1920, y: 0.5 });
    else {
      expect(first).toEqual({ t: 'rel', dx: 6, dy: 0 });
      expect(second).toEqual({ t: 'btn', b: 'left', down: true });
    }
  });
  it.each(['cancel', 'reset', 'permission'] as const)('leaves nothing pressed after %s in the middle of a drag', (how) => {
    const r = rig('touch', ['ShiftLeft']);
    r.run(r.g.down(1, 480, 270, 0), 0);
    r.run(r.g.up(1, 50), 50);
    r.run(r.g.down(1, 480, 270, 150), 150);
    r.run(r.g.move([{ id: 1, x: 520, y: 270 }], 170), 170);
    expect(r.sender.holding).toBe(true);
    if (how === 'permission') r.sender.enabled = false;
    if (how === 'reset') r.p.reset();
    else r.run(r.g.cancel(), 200);
    expect(r.sender.holding).toBe(false);
    const downs = r.sent.filter((m) => 'down' in m && m.down).length;
    expect(r.sent.filter((m) => 'down' in m && !m.down)).toHaveLength(downs);
  });
  it('splits long text without breaking emoji', () => {
    const r = rig();
    r.sender.text('😀'.repeat(3000));
    expect(r.sent).toHaveLength(2);
    expect(r.sent.map((m) => (m.t === 'text' ? m.s : '')).join('')).toBe('😀'.repeat(3000));
    expect(r.sent.every((m) => m.t === 'text' && !/^[\udc00-\udfff]/.test(m.s))).toBe(true);
  });
});
