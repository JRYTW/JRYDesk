import { describe, expect, it } from 'vitest';
import { AutoQuality, FrameCap, type Sample } from '../src/renderer/rtc/auto-quality.ts';

/** Feeds seconds of a connection, and says what it chose after each. Its first seconds, which count more, are over unless it is `fresh`. */
function run(screen = 1920, fresh = false) {
  const auto = new AutoQuality(() => screen);
  let at = 0;
  const step = (seconds: number, patch: Partial<Sample>): string[] =>
    Array.from({ length: seconds }, () => {
      const estimateKbps = patch.estimateKbps ?? 8000;
      const l = auto.add({ at: (at += 1000), estimateKbps, kbps: estimateKbps * 0.95, rttMs: 20, loss: 0, screenFps: 60, fps: 60, qp: 40, ...patch });
      return `${l.longSide}@${l.maxFramerate}`;
    });
  if (!fresh) step(14, screen > 1920 ? { estimateKbps: 20_000 } : {});
  return step;
}

describe('automatic quality', () => {
  it('begins with a small picture, and takes at once what the line turns out to carry', () => {
    const step = run(1920, true);
    expect(new Set(step(3, { estimateKbps: 0, kbps: 0 }))).toEqual(new Set(['1280@15']));
    expect(step(1, { kbps: 1000 })).toEqual(['1920@60']);
    expect(run(1920, true)(1, { estimateKbps: 2000, kbps: 1000, qp: 20 })).toEqual(['1920@30']);
  });

  it('gives way in the first second in which packets pile up, and does not blame the client for it', () => {
    const auto = new AutoQuality(() => 1920);
    const s = { estimateKbps: 700, kbps: 1500, rttMs: 60, sendMs: 900, loss: 0, screenFps: 60, fps: 20, qp: 40 };
    expect(auto.add({ ...s, at: 1000 })).toMatchObject({ longSide: 960, maxFramerate: 15, hint: 'motion' });
    expect([auto.jammed(2000), auto.jammed(5900), auto.jammed(6100)]).toEqual([true, true, false]);
  });

  it('starts with a full picture and keeps it on a good connection', () => {
    expect(new Set(run()(30, {}))).toEqual(new Set(['1920@60']));
  });

  it('is at the right level two seconds after the bandwidth falls', () => {
    const after = (estimateKbps: number) => {
      const step = run();
      step(10, {});
      return step(2, { estimateKbps }).at(-1);
    };
    expect([3000, 1000, 400, 200].map(after)).toEqual(['1920@30', '1920@15', '1280@15', '960@15']);
  });

  it('ignores a single bad second', () => {
    const step = run();
    for (let i = 0; i < 5; i++) expect([...step(1, { estimateKbps: 300 }), ...step(1, {})]).toEqual(['1920@60', '1920@60']);
  });

  it('goes up only after eight steady seconds, and no further than was possible all that time', () => {
    const step = run();
    step(3, { estimateKbps: 200 });
    expect(step(8, { estimateKbps: 8000 })).not.toContain('1920@60');
    expect(step(1, { estimateKbps: 8000 })).toEqual(['1920@60']);
    step(20, {});
    step(3, { estimateKbps: 200 });
    step(5, { estimateKbps: 8000 });
    step(1, { estimateKbps: 700 });
    expect(step(3, { estimateKbps: 8000 }).at(-1)).toBe('1280@15');
  });

  it('starts counting again after a setback', () => {
    const step = run();
    step(3, { estimateKbps: 200 });
    step(7, { estimateKbps: 8000 });
    step(1, { estimateKbps: 200 });
    expect(new Set(step(8, { estimateKbps: 8000 }))).toEqual(new Set(['960@15']));
  });

  it('does not take a low estimate for a slow connection while little is sent', () => {
    expect(new Set(run()(20, { estimateKbps: 1500, kbps: 200 }))).toEqual(new Set(['1920@60']));
  });

  it('keeps a picture that is good enough on a slow connection, but not one that stutters or is coarse', () => {
    expect(new Set(run()(20, { estimateKbps: 900, qp: 28 }))).toEqual(new Set(['1920@60']));
    expect(run()(2, { estimateKbps: 1000, qp: 28, fps: 12 }).at(-1)).toBe('1920@15');
    expect(run()(2, { estimateKbps: 1000, qp: null }).at(-1)).toBe('1920@15');
  });

  it('tries the next level when there is bandwidth to spare, ever less often if that fails', () => {
    const step = run();
    step(3, { estimateKbps: 1500 });
    const ups: number[] = [];
    for (let t = 0, last = '1920@30'; t < 200; t++) {
      const [now] = step(1, last === '1920@30' ? { estimateKbps: 1500, kbps: 800 } : { estimateKbps: 1500 });
      if (last === '1920@30' && now === '1920@60') ups.push(t);
      last = now!;
    }
    const gaps = ups.slice(1).map((t, i) => t - ups[i]!);
    expect(gaps[0]).toBeGreaterThanOrEqual(16);
    expect(gaps.at(-1)).toBeGreaterThanOrEqual(64);
  });

  it('gives way to a queue and to heavy loss, not to a long way or to a few lost packets', () => {
    expect(run()(2, { loss: 0.2 }).at(-1)).toBe('1920@30');
    expect(new Set(run()(20, { loss: 0.05 }))).toEqual(new Set(['1920@60']));
    expect(new Set(run(1920, true)(20, { rttMs: 600, qp: 20 }).slice(3))).toEqual(new Set(['1920@60']));
    const step = run();
    step(5, { rttMs: 40 });
    expect(step(6, { rttMs: 500 }).at(-1)).toBe('1280@15');
  });

  it('is sharp while nothing moves, and small again as soon as something does', () => {
    const step = run(2560);
    step(3, { estimateKbps: 5000 });
    expect(step(2, { estimateKbps: 5000, screenFps: 1 }).at(-1)).toMatch(/^Infinity/);
    expect(step(1, { estimateKbps: 5000, screenFps: 30 })[0]).toMatch(/^2560/);
  });

  it('stays small on a slow line while someone works, and is sharp once nothing happens', () => {
    const step = run(2560);
    step(3, { estimateKbps: 1000 });
    const click = { estimateKbps: 1000, kbps: 300, screenFps: 4, fps: 4, qp: 34, sendMs: 300 };
    expect(new Set(step(40, click).slice(4))).toEqual(new Set(['1280@15']));
    const calm = { estimateKbps: 1000, kbps: 5, screenFps: 2, fps: 2, qp: 34 };
    expect(step(3, calm)).not.toContain('Infinity@15');
    expect(step(2, calm).at(-1)).toBe('Infinity@15');
    // The sharp picture itself takes all of the bandwidth for a moment.
    expect(step(2, { ...calm, kbps: 950 }).at(-1)).toBe('Infinity@15');
    expect(step(3, calm).at(-1)).toBe('Infinity@15');
    expect(step(1, click)).toEqual(['1280@15']);
  });

  it('tries the full size again when the small one is no effort, though the estimate does not grow', () => {
    const step = run();
    step(3, { estimateKbps: 300 });
    expect(step(30, { estimateKbps: 475, kbps: 150, qp: 16, screenFps: 60, fps: 15 })).toContain('1920@15');
  });

  it('keeps the full size of a pause when something moves again, unless that is too much', () => {
    const step = run(2560);
    step(3, { estimateKbps: 300 });
    step(12, { estimateKbps: 1000, kbps: 5, screenFps: 2, fps: 2, qp: 34 });
    const moving = { estimateKbps: 1000, kbps: 600, qp: 30, screenFps: 60, fps: 15 };
    expect(step(3, moving)).toEqual(['2560@15', '2560@15', '2560@15']);
    expect(step(2, { ...moving, rttMs: 600 }).at(-1)).toBe('1280@15');
  });

  it('does not go back to the full size on a slow line without a pause', () => {
    const step = run(2560);
    step(3, { estimateKbps: 300 });
    expect(step(120, { estimateKbps: 1500, kbps: 300, qp: 30 }).every((l) => Number.parseInt(l) <= 1280)).toBe(true);
  });

  it('keeps a laptop display at its own size, halves a larger one, and sends that whole only over a fast line', () => {
    expect(run(2560)(9, { estimateKbps: 20_000 }).at(-1)).toBe('2560@60');
    expect(run(2560)(3, { estimateKbps: 3000 }).at(-1)).toBe('2560@30');
    expect(run(3840)(9, { estimateKbps: 20_000 }).at(-1)).toBe('Infinity@60');
    expect(run(3840)(3, { estimateKbps: 8000 }).at(-1)).toBe('1920@60');
    expect(run(1920)(30, { estimateKbps: 20_000 }).at(-1)).toBe('1920@60');
  });

  it('waits for a first estimate', () => {
    expect(new Set(run(1920, true)(5, { estimateKbps: 0, kbps: 0 }))).toEqual(new Set(['1280@15']));
  });

  it('makes a film smaller, and tries the full size again after a pause or a while', () => {
    const film = { estimateKbps: 2000, qp: 48 };
    const step = run();
    expect(step(8, film).at(-1)).toBe('1600@30');
    // Good enough at this size, so it stays for a while.
    expect(new Set(step(6, { ...film, qp: 30 }))).toEqual(new Set(['1600@30']));
    expect(step(20, { ...film, qp: 36 })).toContain('1920@30');
    const other = run();
    other(8, film);
    other(4, { ...film, screenFps: 0, fps: 0, kbps: 0 });
    expect(other(2, { ...film, qp: 18 }).every((l) => l.startsWith('1920@'))).toBe(true);
  });
});

describe('frame rate for a slow client', () => {
  /** A client that decodes `speed` frames per second, for some seconds. Says at which seconds it fell behind. */
  function play(cap: FrameCap, speed: number, seconds: number, from = 0): number[] {
    const late: number[] = [];
    let queue = 0;
    let slow = 0;
    for (let s = from; s < from + seconds; s++) {
      queue = Math.max(0, queue + Math.min(60, cap.value) - speed);
      slow = queue > speed / 2 ? slow + 1 : 0;
      if (slow > 0 && slow % 2 === 0) {
        cap.behind(speed, s * 1000);
        queue = 0;
        late.push(s);
      }
      cap.tick(s * 1000);
    }
    return late;
  }
  it('does nothing while the client keeps up', () => {
    const cap = new FrameCap();
    expect([play(cap, 60, 300), cap.value]).toEqual([[], Infinity]);
  });
  it('goes below what the client manages at once, and tries more ever less often', () => {
    const cap = new FrameCap();
    expect(play(cap, 15, 5).length).toBe(1);
    expect(cap.value).toBe(12);
    const late = play(cap, 15, 1200, 5);
    expect(late.length).toBeLessThan(12);
    expect(late.at(-1)! - late.at(-2)!).toBeGreaterThan(200);
  });
  it('comes back to the full rate when the client was only busy', () => {
    const cap = new FrameCap();
    play(cap, 15, 5);
    play(cap, 60, 90, 5);
    expect(cap.value).toBe(Infinity);
  });
  it('never stops altogether, and listens once to one trouble', () => {
    const cap = new FrameCap();
    cap.behind(0.5, 0);
    cap.behind(0.5, 1000);
    expect(cap.value).toBe(5);
  });
  it('sends whole pictures ever less often when they do not help', () => {
    const cap = new FrameCap();
    const sent: number[] = [];
    for (let s = 0; s < 200; s += 2) if (cap.behind(2, s * 1000)) sent.push(s);
    expect(sent.slice(0, 4)).toEqual([0, 2, 6, 12]);
    expect(sent.length).toBeLessThan(10);
    // Long after, it is a trouble of its own.
    expect([cap.behind(2, 900_000), cap.behind(2, 902_000)]).toEqual([true, true]);
  });
  it('is no sign of a slow connection', () => {
    const auto = new AutoQuality(() => 1920);
    for (let at = 1000; at < 16_000; at += 1000) auto.add({ at, estimateKbps: 8000, kbps: 4000, rttMs: 20, loss: 0, screenFps: 60, fps: 60, qp: 20 });
    for (let at = 16_000; at < 24_000; at += 1000) auto.add({ at, estimateKbps: 2000, kbps: 1900, rttMs: 20, loss: 0, screenFps: 60, fps: 12, qp: 20, cap: 12 });
    expect(auto.level).toMatchObject({ longSide: 1920, maxFramerate: 60 });
  });
});
