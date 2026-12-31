// node vectors/gestures.mjs → vectors/gestures.json: touches, and what the recogniser and the pointer controller of
// apps/client make of them. The Kotlin and Swift clients must come to the same results.
//
// A trace is a list of steps [op, time, …, actions]:
//   ['down', t, id, x, y, actions]   ['move', t, [[id, x, y], …], actions]   ['up', t, id, actions]
//   ['cancel', t, actions]           ['timer', t, actions]: tick(t) at the time nextDeadline() gave
//   ['frame', t]: one display frame; first the fling moves on, then the sender flushes
// Every trace runs in both input modes on the same stage; `sent` is what went over the wire and `view` where the
// picture ended. Whole numbers in `sent` are exact, everything else to 1e-6.
import { writeFileSync } from 'node:fs';
import { DEFAULT_GESTURES, GestureRecognizer } from '../../../apps/client/src/input/gestures.ts';
import { PointerController } from '../../../apps/client/src/input/pointer.ts';
import { InputSender } from '../../../apps/client/src/input/sender.ts';
import { ViewTransform } from '../../../apps/client/src/input/view.ts';

const stage = { width: 390, height: 844, safe: { top: 47, right: 0, bottom: 34, left: 0 }, video: [2560, 1440], zoom: [195, 422, 2] };
const round = (n) => Math.round(n * 1e6) / 1e6 || 0;
const tidy = (v) => (typeof v === 'number' ? round(v) : Array.isArray(v) ? v.map(tidy) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tidy(x)])) : v);

/** Finger movements with their times → steps in order, with timers and display frames in between. */
class Hand {
  events = [];
  constructor(seed = 0) {
    this.seed = seed;
  }
  /** -1 … 1, always 0 without a seed. */
  shake() {
    if (!this.seed) return 0;
    this.seed = (this.seed * 48271) % 2147483647;
    return (this.seed / 2147483647) * 2 - 1;
  }
  add(t, ...e) {
    this.events.push({ t: Math.round(t), e });
    return this;
  }
  down(t, id, x, y) { return this.add(t, 'down', id, round(x), round(y)); }
  move(t, ...points) { return this.add(t, 'move', points.map((p) => p.map(round))); }
  up(t, id) { return this.add(t, 'up', id); }
  cancel(t) { return this.add(t, 'cancel'); }
  tap(t, x, y, ms = 60) { return this.down(t, 1, x, y).up(t + ms, 1); }
  /** Fingers from → to: [[id, x, y, x2, y2], …]; they land `gap` ms apart and lift `lift` ms apart. */
  swipe(t, fingers, { ms = 200, gap = 12, lift = 8, noise = 0, rest = 0, hold = 0 } = {}) {
    fingers.forEach(([id, x, y], i) => this.down(t + i * gap, id, x + this.shake() * noise, y + this.shake() * noise));
    const start = t + (fingers.length - 1) * gap + hold;
    for (let at = 16; at <= ms; at += 16) {
      const f = Math.min(1, at / ms);
      this.move(start + at, ...fingers.map(([id, x, y, x2, y2]) => [id, x + (x2 - x) * f + this.shake() * noise, y + (y2 - y) * f + this.shake() * noise]));
    }
    fingers.forEach(([id], i) => this.up(start + ms + rest + i * lift, id));
    return this;
  }
}

const three = (x, y, x2, y2) => [[1, x, y, x2, y2], [2, x + 70, y - 12, x2 + 70, y2 - 12], [3, x + 140, y + 4, x2 + 140, y2 + 4]];
const two = (a, b) => [[1, ...a], [2, ...b]];

const hands = {
  'tap': (h) => h.tap(0, 200, 400),
  'tap with a trembling finger': (h) => h.down(0, 1, 200, 400).move(20, [1, 204, 403]).move(40, [1, 207, 406]).up(70, 1),
  'tap outside the picture': (h) => h.tap(0, 200, 90),
  'tap a little beside the picture': (h) => h.tap(0, 200, 196),
  'double tap': (h) => h.tap(0, 200, 400).tap(180, 208, 406),
  'triple tap': (h) => h.tap(0, 200, 400).tap(150, 204, 402).tap(300, 198, 399),
  'second tap too late': (h) => h.tap(0, 200, 400).tap(400, 200, 400),
  'second tap at the last moment': (h) => h.tap(0, 200, 400).tap(360, 200, 400),
  'second tap too far away': (h) => h.tap(0, 200, 400).tap(180, 241, 400),
  'long press': (h) => h.down(0, 1, 150, 420).up(800, 1),
  'long press, then the finger moves': (h) => h.down(0, 1, 150, 420).move(620, [1, 190, 440]).up(700, 1),
  'long press without its timer': (h) => h.down(0, 1, 150, 420).add(499, 'move', [[1, 152, 421]]).up(900, 1),
  'lifted just before a long press': (h) => h.down(0, 1, 150, 420).up(499, 1),
  'slow movement': (h) => h.swipe(0, [[1, 100, 400, 160, 420]], { ms: 600 }),
  'fast movement': (h) => h.swipe(0, [[1, 60, 300, 330, 600]], { ms: 130 }),
  'movement with pauses': (h) => h.swipe(0, [[1, 100, 400, 160, 420]]).swipe(900, [[1, 160, 420, 100, 500]]),
  'exactly the slop is no movement': (h) => h.down(0, 1, 100, 400).move(30, [1, 110, 400]).up(60, 1),
  'an event in which nothing moved': (h) => h.down(0, 1, 100, 400).move(16, [1, 130, 400]).move(32, [1, 130, 400]).move(48, [1, 140, 400]).up(60, 1),
  'drag after a tap': (h) => h.tap(0, 200, 400).swipe(150, [[1, 202, 401, 300, 460]]),
  'drag after a tap elsewhere is a movement': (h) => h.tap(0, 200, 400).swipe(150, [[1, 260, 401, 300, 460]]),
  'drag that starts by holding still': (h) => h.tap(0, 200, 400).down(150, 1, 200, 402).move(760, [1, 240, 420]).move(776, [1, 260, 430]).up(800, 1),
  'drag after a double tap': (h) => h.tap(0, 200, 400).tap(150, 201, 400).swipe(300, [[1, 200, 400, 260, 400]]),
  'drag with another finger touching': (h) =>
    h.tap(0, 200, 400).down(150, 1, 200, 400).move(180, [1, 230, 400]).down(200, 2, 300, 600).move(216, [1, 250, 400], [2, 310, 620]).up(230, 2).move(246, [1, 270, 410]).up(260, 1),
  'drag whose first finger lifts first': (h) => h.tap(0, 200, 400).down(150, 1, 200, 400).move(180, [1, 230, 400]).down(200, 2, 300, 600).up(220, 1).move(240, [2, 200, 500]).up(260, 2),
  'drag that is cancelled': (h) => h.tap(0, 200, 400).down(150, 1, 200, 400).move(180, [1, 230, 400]).cancel(200),
  'drag whose touch-up was lost': (h) => h.tap(0, 200, 400).down(150, 1, 200, 400).move(180, [1, 230, 400]).down(900, 1, 100, 500).up(950, 1),
  'two fingers tap': (h) => h.down(0, 1, 150, 400).down(20, 2, 230, 400).up(90, 1).up(100, 2),
  'two fingers tap, and then a tap': (h) => h.down(0, 1, 150, 400).down(20, 2, 230, 400).up(90, 1).up(100, 2).tap(200, 150, 400),
  'two fingers rest': (h) => h.down(0, 1, 150, 400).down(20, 2, 230, 400).up(2000, 1).up(2010, 2),
  'zoom in': (h) => h.swipe(0, two([170, 420, 60, 420], [220, 420, 330, 420])),
  'zoom out': (h) => h.swipe(0, two([60, 420, 170, 420], [330, 420, 220, 420])),
  'zoom in slowly, starting with a rest': (h) => h.swipe(0, two([170, 420, 90, 380], [220, 420, 300, 470]), { ms: 700, hold: 300 }),
  'zoom beyond the limit and back': (h) => h.swipe(0, two([190, 420, 10, 420], [200, 420, 380, 420])).swipe(900, two([10, 420, 190, 420], [380, 420, 200, 420])),
  'pan with two fingers': (h) => h.swipe(0, two([120, 420, 180, 520], [200, 420, 260, 520])),
  'pan while zooming': (h) => h.swipe(0, two([120, 420, 100, 520], [200, 420, 320, 520])),
  'pan, then zoom without lifting': (h) => {
    h.swipe(0, two([120, 420, 180, 420], [200, 420, 260, 420])).events.splice(-2);
    return h.move(260, [1, 170, 420], [2, 270, 420]).move(276, [1, 140, 420], [2, 300, 420]).up(300, 2).up(310, 1);
  },
  'zoom, one finger lifts and the other goes on': (h) => {
    h.swipe(0, two([170, 420, 60, 420], [220, 420, 330, 420])).events.pop();
    return h.move(260, [2, 200, 300]).up(300, 2);
  },
  'zoom only by the second finger': (h) => h.down(0, 1, 100, 420).down(15, 2, 180, 420).move(100, [2, 210, 420]).move(116, [2, 260, 420]).up(140, 2).up(150, 1),
  'zoom with a finger that lands far too late': (h) =>
    h.down(0, 1, 170, 420).down(20, 2, 220, 420).move(120, [1, 140, 420], [2, 250, 420]).down(500, 3, 300, 600).move(516, [1, 120, 420], [2, 270, 420], [3, 300, 640]).up(530, 3).move(546, [1, 100, 420]).up(560, 1).up(570, 2),
  'zoom interrupted by the system': (h) => h.down(0, 1, 170, 420).down(20, 2, 220, 420).move(120, [1, 140, 420], [2, 250, 420]).cancel(140),
  'fingers that move while they may still become three': (h) => h.down(0, 1, 170, 420).down(20, 2, 220, 420).move(50, [1, 140, 420], [2, 250, 420]).up(80, 1).up(90, 2),
  'cursor movement that becomes a zoom': (h) => h.down(0, 1, 100, 420).move(20, [1, 130, 420]).down(40, 2, 230, 420).move(130, [1, 100, 420], [2, 280, 420]).up(150, 1).up(160, 2),
  'three fingers tap': (h) => h.down(0, 1, 120, 420).down(10, 2, 190, 410).down(22, 3, 260, 424).up(100, 2).up(104, 1).up(120, 3),
  'three fingers tap, landing in another order': (h) => h.down(0, 3, 260, 424).down(60, 1, 120, 420).down(130, 2, 190, 410).up(200, 1).up(230, 3).up(240, 2),
  'three fingers tap with trembling': (h) => h.down(0, 1, 120, 420).down(10, 2, 190, 410).down(22, 3, 260, 424).move(60, [1, 124, 423], [3, 262, 420]).up(100, 2).up(104, 1).up(120, 3),
  'three fingers rest too long': (h) => h.down(0, 1, 120, 420).down(10, 2, 190, 410).down(22, 3, 260, 424).up(700, 2).up(704, 1).up(720, 3),
  'three fingers, one leaves before the third lands': (h) => h.down(0, 1, 120, 420).down(10, 2, 190, 410).up(40, 1).down(60, 3, 260, 424).move(200, [2, 190, 300], [3, 260, 310]).up(220, 2).up(230, 3),
  'three fingers right after a tap': (h) => h.tap(0, 190, 420).swipe(150, three(120, 420, 120, 320)),
  'four fingers': (h) => h.swipe(0, [...three(80, 500, 80, 300), [4, 300, 500, 300, 300]]),
  'scroll down': (h) => h.swipe(0, three(120, 600, 120, 400)),
  'scroll up fast': (h) => h.swipe(0, three(120, 300, 120, 640), { ms: 100 }),
  'scroll sideways': (h) => h.swipe(0, three(60, 500, 200, 506)),
  'scroll diagonally': (h) => h.swipe(0, three(60, 500, 180, 600)),
  'scroll slowly and stop before lifting': (h) => h.swipe(0, three(120, 600, 120, 480), { ms: 500, rest: 120 }),
  'scroll with a fourth finger resting': (h) => {
    h.swipe(0, three(120, 600, 120, 500)).events.splice(-3);
    return h.down(230, 4, 350, 700).move(246, [1, 120, 480], [2, 190, 468], [3, 260, 484], [4, 350, 640]).up(262, 4).move(278, [1, 120, 460], [2, 190, 448], [3, 260, 464]).up(290, 3).up(300, 2).up(306, 1);
  },
  'scroll whose first finger lifts first': (h) => h.swipe(0, three(120, 600, 120, 400), { lift: 40 }),
  'scroll that is cancelled': (h) => {
    h.swipe(0, three(120, 600, 120, 400)).events.splice(-3);
    return h.cancel(240);
  },
  'scroll, and a tap stops the gliding': (h) => h.swipe(0, three(120, 600, 120, 400), { ms: 100 }).tap(400, 200, 400),
  'scroll twice': (h) => h.swipe(0, three(120, 600, 120, 450), { ms: 120 }).swipe(420, three(120, 600, 120, 450), { ms: 120 }),
  'third finger lands after the zoom began': (h) =>
    h.down(0, 1, 120, 600).down(12, 2, 190, 588).move(90, [1, 120, 570], [2, 190, 556]).move(106, [1, 112, 560], [2, 214, 546]).down(180, 3, 260, 560).move(196, [1, 112, 530], [2, 214, 516], [3, 260, 530]).move(212, [1, 112, 500], [2, 214, 486], [3, 260, 500]).up(228, 1).up(230, 2).up(236, 3),
  'third finger lands at the last moment': (h) =>
    h.down(0, 1, 120, 600).down(12, 2, 190, 588).move(90, [1, 120, 570], [2, 190, 556]).down(272, 3, 260, 560).move(290, [1, 120, 530], [2, 190, 516], [3, 260, 520]).up(300, 1).up(304, 2).up(310, 3),
  'third finger lands a moment too late': (h) =>
    h.down(0, 1, 120, 600).down(12, 2, 190, 588).move(90, [1, 120, 570], [2, 190, 556]).down(273, 3, 260, 560).move(290, [1, 120, 530], [2, 190, 516], [3, 260, 520]).up(300, 1).up(304, 2).up(310, 3),
  'three fingers that land while they already move': (h) =>
    h.down(0, 1, 120, 600).move(16, [1, 120, 593]).down(30, 2, 190, 580).move(46, [1, 121, 578], [2, 191, 566]).down(70, 3, 260, 570).move(86, [1, 121, 550], [2, 191, 538], [3, 260, 545]).move(102, [1, 121, 520], [2, 191, 508], [3, 260, 515]).up(118, 1).up(122, 3).up(126, 2),
  'a moving finger is joined by two others': (h) =>
    h.down(0, 1, 120, 600).move(16, [1, 120, 580]).down(40, 2, 190, 560).down(60, 3, 260, 570).move(90, [1, 120, 540], [2, 190, 520], [3, 260, 530]).up(110, 1).up(112, 2).up(114, 3),
  'nothing but a cancel': (h) => h.cancel(0).tap(100, 200, 400),
};
// The same intentions from fingers that shake, land and lift irregularly.
for (let i = 1; i <= 12; i++) {
  const noise = 1 + (i % 4) * 0.7;
  const o = { noise, gap: (i * 17) % 60, lift: (i * 11) % 30, ms: 120 + i * 30 };
  Object.assign(hands, {
    [`shaking tap ${i}`]: (h) => h.down(0, 1, 200, 400).move(20, [1, 200 + h.shake() * 5, 400 + h.shake() * 5]).move(45, [1, 200 + h.shake() * 5, 400 + h.shake() * 5]).up(50 + i * 12, 1),
    [`shaking movement ${i}`]: (h) => h.swipe(0, [[1, 100, 400, 100 + i * 20, 460]], o),
    [`shaking drag ${i}`]: (h) => h.tap(0, 200, 400).swipe(110 + i * 14, [[1, 203, 398, 260, 380 + i * 9]], o),
    [`shaking zoom ${i}`]: (h) => h.swipe(0, two([170, 420, 170 - i * 9, 440], [230, 420, 230 + i * 9, 430]), o),
    [`shaking pan ${i}`]: (h) => h.swipe(0, two([120, 420, 180, 400 + i * 12], [200, 420, 262, 402 + i * 12]), o),
    [`shaking scroll ${i}`]: (h) => h.swipe(0, three(120, 600, 124, 540 - i * 14), o),
  });
}

function play(hand, mode, mods) {
  const g = new GestureRecognizer();
  const sent = [];
  let frames = [];
  const sender = new InputSender({ send: (m) => sent.push(m) > 0, congested: () => false }, (cb) => frames.push(cb));
  const view = new ViewTransform();
  view.setStage(stage.width, stage.height, stage.safe, 0);
  view.setVideo(...stage.video);
  view.zoomAt(...stage.zoom);
  let fling = null;
  const p = new PointerController({
    sender, view, displaySize: () => ({ width: stage.video[0], height: stage.video[1] }), takeModifiers: () => mods,
    raf: (cb) => ((fling = cb), 1), cancelRaf: () => (fling = null),
  });
  p.mode = mode;
  const steps = [];
  const run = (t, step, actions) => {
    actions.forEach((a) => p.handle(a, t));
    steps.push([...step, tidy(actions)]);
  };
  const frame = (t) => {
    const glide = fling;
    fling = null;
    glide?.(t);
    const flush = frames;
    frames = [];
    flush.forEach((f) => f());
    steps.push(['frame', t]);
  };
  // Touches come right before the frame of their time; frames are only noted where something waits for one.
  let next = 16;
  const waitUntil = (t) => {
    for (;;) {
      const due = g.nextDeadline();
      const wanted = fling || frames.length ? next : Infinity;
      const at = Math.min(wanted, due ?? Infinity);
      if (at >= t && !(due !== null && due <= t && due === at)) break;
      if (due !== null && due <= wanted) run(due, ['timer', due], g.tick(due));
      else {
        frame(next);
        next += 16;
      }
    }
    while (next < t) next += 16;
  };
  for (const { t, e } of hand.events) {
    // One trace plays without timers, as when the main thread was busy.
    if (!hand.lazy) waitUntil(t);
    const [op, ...a] = e;
    const actions = op === 'down' ? g.down(...a, t) : op === 'up' ? g.up(...a, t) : op === 'cancel' ? g.cancel() : g.move(a[0].map(([id, x, y]) => ({ id, x, y })), t);
    run(t, [op, t, ...a], actions);
  }
  for (let i = 0; i < 400 && (fling || frames.length); i++, next += 16) frame(next);
  return { steps, sent: tidy(sent), view: tidy({ zoom: view.zoom, left: view.left, top: view.top }) };
}

const traces = Object.entries(hands).map(([name, make], i) => {
  const mods = name.startsWith('shaking') || i % 5 ? [] : ['ControlLeft', 'ShiftLeft'];
  const build = () => Object.assign(make(new Hand(name.startsWith('shaking') ? 7919 + i * 31 : 0)), { lazy: name.endsWith('without its timer') });
  const touch = play(build(), 'touch', mods);
  const trackpad = play(build(), 'trackpad', mods);
  return { name, mods, touch, trackpad };
});
writeFileSync(new URL('gestures.json', import.meta.url), `{"config":${JSON.stringify(DEFAULT_GESTURES)},\n"stage":${JSON.stringify(stage)},\n"traces":[\n${traces.map((t) => JSON.stringify(t)).join(',\n')}\n]}\n`);
