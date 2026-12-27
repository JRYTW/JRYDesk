import { t } from '@jrydesk/i18n';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '../app.ts';
import { GestureRecognizer, type GestureAction } from '../input/gestures.ts';
import { PointerController } from '../input/pointer.ts';
import { InputSender } from '../input/sender.ts';
import { ViewTransform } from '../input/view.ts';
import { isCalm } from '../lib/look.ts';
import { Fab, type FanItem } from './Fab.tsx';
import { Icon } from './icons.tsx';
import { Btn, Cut, Hand } from './paper.tsx';
import { DESK_WIDTH, LIST_TRAVEL, STEPS, THING, ZOOM_GOAL, over, play, sceneOf, stepText, stepTitle, type Scene, type StepId } from './practice.ts';
import { useModal } from './Sheet.tsx';

type Point = [x: number, y: number];
interface GhostHand {
  fingers: 1 | 2 | 3;
  x: number;
  y: number;
  spread: number;
  down: boolean;
}

const REPLAY_MS = 9000;
const PRAISE_MS = 1300;

/**
 * The gestures, shown by a paper hand and then tried out. The recogniser, the pointer and the zoom are the real
 * ones, but what they send only ever reaches the paper desktop of this page and never the session.
 */
class Practice {
  readonly view = new ViewTransform();
  readonly pointer: PointerController;
  private readonly gestures = new GestureRecognizer();
  private readonly sender: InputSender;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private run = 0;
  scene: Scene;
  hand: GhostHand | null = null;
  step: StepId = 'move';
  height = 400;
  onChange = () => {};

  constructor() {
    this.scene = sceneOf('move', this.height);
    this.sender = new InputSender({
      send: (m) => {
        const next = play(this.step, this.scene, m, this.height);
        if (next !== this.scene) this.set({ scene: next });
        return true;
      },
      congested: () => false,
    });
    this.pointer = new PointerController({
      sender: this.sender, view: this.view, displaySize: () => ({ width: DESK_WIDTH, height: this.height }), takeModifiers: () => [],
    });
    this.view.onChange = () => {
      this.onChange();
      if (this.step === 'zoom' && this.view.zoom >= ZOOM_GOAL) this.finish();
    };
  }

  private set(o: Partial<Pick<Practice, 'scene' | 'hand'>>): void {
    Object.assign(this, o);
    this.onChange();
  }

  size(w: number, h: number): void {
    if (!w || !h) return;
    const height = Math.round(Math.min(1000, Math.max(330, (DESK_WIDTH * h) / w)));
    if (height !== this.height) {
      this.height = height;
      this.scene = sceneOf(this.step, height);
    }
    this.view.setVideo(DESK_WIDTH, height);
    this.view.setStage(w, h, { top: 0, right: 0, bottom: 0, left: 0 }, 0);
  }

  reset(step: StepId): void {
    this.stop();
    this.step = step;
    this.view.restore({ zoom: 1, left: 0, top: 0 });
    this.set({ scene: sceneOf(step, this.height) });
  }

  finish(): void {
    if (!this.scene.done) this.set({ scene: { ...this.scene, done: true } });
  }

  /** Ends the demonstration and every gesture. */
  stop(): void {
    this.run++;
    clearTimeout(this.timer);
    this.gestures.cancel();
    this.pointer.reset();
    this.set({ hand: null });
  }

  down = (id: number, [x, y]: Point, t = performance.now()) => {
    this.pointer.stopFling();
    this.feed(this.gestures.down(id, x, y, t), t);
  };
  move = (points: { id: number; x: number; y: number }[], t = performance.now()) => this.feed(this.gestures.move(points, t), t);
  up = (id: number, t = performance.now()) => this.feed(this.gestures.up(id, t), t);
  cancel = () => {
    clearTimeout(this.timer);
    this.gestures.cancel();
    this.pointer.reset();
  };

  private feed(actions: GestureAction[], now: number): void {
    for (const a of actions) this.pointer.handle(a, now);
    clearTimeout(this.timer);
    const deadline = this.gestures.nextDeadline();
    if (deadline === null) return;
    this.timer = setTimeout(() => {
      const t = Math.max(deadline, performance.now());
      this.feed(this.gestures.tick(t), t);
    }, Math.max(0, deadline - performance.now()));
  }

  /** Plays the gesture of this step with made-up contacts. Resolves to false when something else interrupted it. */
  async show(): Promise<boolean> {
    this.reset(this.step);
    const run = this.run;
    const { view } = this;
    const gone = () => run !== this.run;
    const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
    const wait = async (ms: number) => {
      const end = performance.now() + ms;
      while (!gone() && performance.now() < end) await frame();
    };
    const touch = this.pointer.mode === 'touch';
    const place = (p: { x: number; y: number }): Point => [view.left + (p.x / DESK_WIDTH) * view.contentWidth, view.top + (p.y / this.height) * view.contentHeight];
    const rest: Point = touch ? place(this.scene.thing) : [view.width * 0.6, view.height * 0.6];
    let hand: GhostHand = { fingers: 1, x: rest[0], y: rest[1], spread: 0, down: false };
    const paint = (o: Partial<GhostHand>) => {
      hand = { ...hand, ...o };
      if (!gone()) this.set({ hand });
    };
    const contacts = () =>
      Array.from({ length: hand.fingers }, (_, i) => {
        const side = i - (hand.fingers - 1) / 2;
        const reach = hand.fingers === 2 ? 26 + hand.spread * 2.4 : 34;
        return { id: 900 + i, x: hand.x + side * reach * (hand.fingers === 2 ? 1.6 : 1), y: hand.y };
      });
    const press = () => {
      if (gone()) return;
      paint({ down: true });
      for (const c of contacts()) this.down(c.id, [c.x, c.y]);
    };
    const lift = () => {
      if (gone()) return;
      const ids = contacts();
      paint({ down: false });
      for (const c of ids) this.up(c.id);
    };
    const glide = async (to: { x?: number; y?: number; spread?: number }, ms: number, until = () => false) => {
      const from = hand;
      const t0 = performance.now();
      for (;;) {
        await frame();
        if (gone() || until()) return;
        const k = Math.min(1, (performance.now() - t0) / ms);
        const mix = (a: number, b: number | undefined) => a + ((b ?? a) - a) * k;
        paint({ x: mix(from.x, to.x), y: mix(from.y, to.y), spread: mix(from.spread, to.spread) });
        this.move(contacts());
        if (k === 1) return;
      }
    };

    switch (this.step) {
      case 'move': {
        const [tx, ty] = place(this.scene.thing);
        if (touch) {
          const [x, y] = place(this.scene.cursor);
          paint({ x, y });
          await wait(600);
          press();
          await wait(120);
          await glide({ x: tx, y: ty }, 1400);
          break;
        }
        // Several strokes, each from the same place: where the finger lies does not matter.
        for (let i = 0; i < 5 && !this.scene.done && !gone(); i++) {
          if (i) lift();
          const [cx, cy] = place(this.scene.cursor);
          const reach = Math.min(1, (view.width * 0.42) / Math.hypot(tx - cx, ty - cy));
          paint({ x: view.width * 0.74, y: view.height * 0.68 });
          await wait(i ? 260 : 600);
          press();
          await wait(80);
          await glide({ x: hand.x + (tx - cx) * reach, y: hand.y + (ty - cy) * reach }, 520, () => this.scene.done);
        }
        break;
      }
      case 'tap':
        paint({});
        await wait(700);
        press();
        await wait(90);
        break;
      case 'drag': {
        paint({});
        await wait(700);
        press();
        await wait(80);
        lift();
        await wait(130);
        press();
        await wait(60);
        await glide({ x: hand.x - view.width * 0.2, y: hand.y - view.height * 0.16 }, 1100);
        await wait(200);
        break;
      }
      case 'right':
        paint({});
        await wait(700);
        press();
        await wait(850);
        break;
      case 'zoom':
        paint({ fingers: 2, x: view.width * 0.5, y: view.height * 0.56 });
        await wait(700);
        press();
        await wait(130);
        await glide({ spread: 26 }, 1200);
        await wait(300);
        break;
      case 'scroll':
        paint({ fingers: 3, x: view.width * 0.55, y: view.height * 0.72 });
        await wait(700);
        press();
        await wait(110);
        await glide({ y: view.height * 0.3 }, 700);
        break;
      case 'menu':
        return !gone();
    }
    lift();
    await wait(1100);
    if (gone()) return false;
    this.reset(this.step);
    return true;
  }
}

export function Tutorial({ onClose }: { onClose(): void }) {
  const { prefs } = useApp();
  const box = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [practice] = useState(() => new Practice());
  const [index, setIndex] = useState(0);
  const [stamped, setStamped] = useState<ReadonlySet<StepId>>(new Set());
  const [showing, setShowing] = useState(false);
  const [fan, setFan] = useState(false);
  const [finished, setFinished] = useState(false);
  const [, redraw] = useState(0);
  const demo = useRef(false);
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const step = STEPS[index]!;
  useModal(box);

  const show = useCallback(async () => {
    clearTimeout(idle.current);
    if (practice.step === 'menu' || isCalm()) return;
    demo.current = true;
    setShowing(true);
    const whole = await practice.show();
    // Interrupted: whoever did it has taken over.
    if (!whole) return;
    demo.current = false;
    setShowing(false);
    idle.current = setTimeout(() => void show(), REPLAY_MS);
  }, [practice]);

  const takeOver = useCallback(() => {
    clearTimeout(idle.current);
    if (!demo.current) return;
    demo.current = false;
    setShowing(false);
    practice.reset(practice.step);
  }, [practice]);

  useLayoutEffect(() => {
    let frame = 0;
    practice.onChange = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        redraw((n) => n + 1);
      });
    };
    const el = stage.current!;
    const observer = new ResizeObserver(() => practice.size(el.clientWidth, el.clientHeight));
    observer.observe(el);
    practice.size(el.clientWidth, el.clientHeight);
    return () => {
      observer.disconnect();
      practice.onChange = () => {};
      practice.stop();
      cancelAnimationFrame(frame);
      clearTimeout(idle.current);
    };
  }, [practice]);

  useEffect(() => {
    practice.pointer.mode = prefs.mode;
    practice.pointer.speed = prefs.speed;
  }, [practice, prefs.mode, prefs.speed]);
  useEffect(() => {
    if (finished) return;
    practice.reset(step);
    demo.current = false;
    setShowing(false);
    setFan(false);
    void show();
    return () => {
      clearTimeout(idle.current);
      practice.stop();
    };
  }, [practice, step, show, finished]);

  // Right after a change of step the practice is still at the previous one.
  const done = !showing && !demo.current && practice.step === step && practice.scene.done;
  const astray = prefs.mode === 'trackpad' && ((step === 'tap' && !practice.scene.opened) || step === 'drag') && !practice.scene.held && !over(practice.scene);
  const go = useCallback((to: number) => (to >= STEPS.length ? setFinished(true) : (setFinished(false), setIndex(Math.max(0, to)))), []);
  useEffect(() => {
    if (!done) return;
    clearTimeout(idle.current);
    setStamped((s) => new Set(s).add(step));
    const t = setTimeout(() => go(index + 1), step === 'menu' ? PRAISE_MS * 1.6 : PRAISE_MS);
    return () => clearTimeout(t);
  }, [done, step, index, go]);

  // Real touches, with the same rules as on the remote screen.
  useEffect(() => {
    const el = stage.current!;
    const abort = new AbortController();
    const opts = { passive: false, signal: abort.signal };
    const at = (e: { clientX: number; clientY: number }): Point => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const start = () => {
      takeOver();
      clearTimeout(idle.current);
    };
    const end = () => {
      clearTimeout(idle.current);
      if (!practice.scene.done) idle.current = setTimeout(() => void show(), REPLAY_MS);
    };
    el.addEventListener('touchstart', (e) => {
      e.preventDefault();
      start();
      for (const t of e.changedTouches) practice.down(t.identifier, at(t));
    }, opts);
    el.addEventListener('touchmove', (e) => {
      e.preventDefault();
      practice.move([...e.changedTouches].map((t) => ({ id: t.identifier, x: at(t)[0], y: at(t)[1] })));
    }, opts);
    el.addEventListener('touchend', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) practice.up(t.identifier);
      if (!e.touches.length) end();
    }, opts);
    el.addEventListener('touchcancel', () => practice.cancel(), opts);
    // A mouse is one finger here.
    let held = false;
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      held = true;
      el.setPointerCapture(e.pointerId);
      start();
      practice.down(-1, at(e));
    }, opts);
    el.addEventListener('pointermove', (e) => {
      if (held && e.pointerType === 'mouse') practice.move([{ id: -1, x: at(e)[0], y: at(e)[1] }]);
    }, opts);
    el.addEventListener('lostpointercapture', () => {
      if (!held) return;
      held = false;
      practice.up(-1);
      end();
    }, opts);
    el.addEventListener('contextmenu', (e) => e.preventDefault(), opts);
    return () => abort.abort();
  }, [practice, show, takeOver]);

  const items = useMemo<FanItem[]>(() => {
    const close = () => setFan(false);
    return [
      { icon: 'keyboard', label: t('鍵盤'), onPick: close },
      { icon: prefs.mode === 'touch' ? 'touch' : 'mouse', label: t('輸入模式'), onPick: close },
      { icon: 'display', label: t('螢幕'), onPick: close },
      { icon: 'bolt', label: t('動作'), onPick: close },
      { icon: 'exit', label: t('中斷連線'), onPick: close },
    ];
  }, [prefs.mode]);

  const { view, scene, hand, height } = practice;
  return createPortal(
    <div
      className="tutorial" ref={box} role="dialog" aria-modal="true" aria-label={t('練習手勢')} tabIndex={-1}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <div className="practice" ref={stage} data-step={step}>
        <div
          className="practice-desk"
          style={{ width: DESK_WIDTH, height, transform: `translate3d(${view.left}px, ${view.top}px, 0) scale(${view.fit * view.zoom})` }}
          aria-hidden="true"
        >
          <PaperDesk step={step} scene={scene} />
        </div>
        {hand && (
          <span className={`ghost${hand.down ? ' down' : ''}`} style={{ transform: `translate3d(${hand.x}px, ${hand.y}px, 0)` }}>
            <Hand fingers={hand.fingers} spread={hand.spread} />
          </span>
        )}
        {done && (
          <span className="stamp" key={step} aria-hidden="true">
            <Icon name="check" />
          </span>
        )}
      </div>
      <section className="lesson sheeted">
        <Cut round={20} />
        <ol className="lesson-steps" aria-hidden="true">
          {STEPS.map((s, i) => (
            <li key={s} className={`${stamped.has(s) ? 'stamped' : ''}${i === index && !finished ? ' now' : ''}`} />
          ))}
        </ol>
        {finished ? (
          <div className="lesson-text">
            <h2>{t('可以上手了')}</h2>
            <p>{t('忘記的時候，從浮球的「更多」打開「手勢」，隨時能再練一次。')}</p>
          </div>
        ) : (
          <div className="lesson-text" aria-live="polite">
            <h2>{stepTitle(step)}</h2>
            <p>{stepText(step, prefs.mode)}</p>
            <p className="lesson-turn">{done ? t('做對了。') : showing ? t('先看示範，也可以直接動手。') : astray ? step === 'tap' ? t('先把游標移回信封上。') : t('先把游標移回卡片上。') : t('換你試試。')}</p>
          </div>
        )}
        <div className="lesson-nav">
          {finished ? (
            <span />
          ) : (
            <button className="link" onClick={onClose}>
              {t('跳過')}
            </button>
          )}
          <Btn className="square" aria-label={t('上一步')} disabled={index === 0 && !finished} onClick={() => go(finished ? STEPS.length - 1 : index - 1)}>
            <Icon name="back" />
          </Btn>
          {finished ? (
            <Btn kind="main" onClick={onClose}>
              {t('開始使用')}
            </Btn>
          ) : (
            <Btn kind="go" onClick={() => go(index + 1)}>
              {t('下一步')}
            </Btn>
          )}
        </div>
      </section>
      {step === 'menu' && !finished && <Fab items={items} open={fan} onOpen={(on) => {
        setFan(on);
        if (on) practice.finish();
      }} onMore={() => setFan(false)} />}
    </div>,
    document.getElementById('overlays')!,
  );
}

const letter = () => [t('到家了，風很大。'), t('信箱裡有三張明信片，'), t('其中一張是你寄的。'), t('院子的棕櫚長高了，'), t('葉子快碰到二樓的窗。'), t('傍晚的海是橘色的，'), t('燈塔七點準時亮起來。'), t('下次來的時候，'), t('記得帶那把舊剪刀，'), t('我們再裁一片風景。')];

function PaperDesk({ step, scene }: { step: StepId; scene: Scene }) {
  const { thing, cursor, menu } = scene;
  const at = { left: thing.x - THING.w / 2, top: thing.y - THING.h / 2, width: THING.w, height: THING.h };
  return (
    <>
      <div className="desk-land">
        <i className="land-sun" />
        <i className="land-hill" />
        <i className="land-sea" />
      </div>
      <div className="desk-bar sheeted">
        <Cut round={6} />
        <i />
        <i />
        <i />
      </div>
      {(step === 'move' || step === 'tap' || step === 'right' || step === 'menu') && (
        <div className={`envelope${scene.opened ? ' opened' : ''}${step === 'move' && scene.done ? ' hot' : ''}`} style={at}>
          <span className="envelope-letter sheeted">
            <Cut round={5} />
            {t('你好！')}
          </span>
          <span className="envelope-body sheeted">
            <Cut round={9} />
          </span>
          <span className="envelope-flap" />
        </div>
      )}
      {step === 'drag' && (
        <>
          <div className="card-home" style={{ width: THING.w, height: THING.h }} />
          <div className={`card sheeted${scene.held ? ' held' : ''}`} style={at}>
            <Cut round={10} />
            <i />
            <i />
            <i />
          </div>
        </>
      )}
      {step === 'zoom' && (
        <div className="tiny sheeted">
          <Cut round={8} />
          <b>{t('看得到嗎？')}</b>
          <span>{t('兩指張開，這行小字就會變大。')}</span>
        </div>
      )}
      {step === 'scroll' && (
        <div className="letter sheeted">
          <Cut round={10} />
          <div className="letter-clip">
            <div style={{ transform: `translateY(${-Math.min(LIST_TRAVEL, scene.scroll * 0.7)}px)` }}>
              {letter().map((l) => (
                <p key={l}>{l}</p>
              ))}
            </div>
          </div>
        </div>
      )}
      {menu && (
        <div className="paper-menu sheeted unfold" style={{ left: Math.min(menu.x + 14, DESK_WIDTH - 170), top: menu.y + 12 }}>
          <Cut round={8} />
          <span>{t('開啟')}</span>
          <span>{t('重新命名')}</span>
          <span>{t('刪除')}</span>
        </div>
      )}
      <svg className="paper-cursor" viewBox="-3 -3 34 40" style={{ transform: `translate(${cursor.x}px, ${cursor.y}px)` }}>
        <path d="M0 0L0.500 27L7.500 20.500L12.500 31L17.500 28.500L12.700 18.500L22 17.500Z" />
      </svg>
    </>
  );
}
