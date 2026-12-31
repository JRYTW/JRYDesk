import { t } from '@jrydesk/i18n';
import type { InputMessage } from '@jrydesk/protocol';
import type { PointerMode } from '../input/pointer.ts';

// The pretend desktop of the gesture tutorial. Pure: remote input in, a little paper scene out.

export type StepId = 'move' | 'tap' | 'drag' | 'right' | 'zoom' | 'scroll' | 'menu';
export const STEPS: StepId[] = ['move', 'tap', 'drag', 'right', 'zoom', 'scroll', 'menu'];

export interface Scene {
  cursor: { x: number; y: number };
  /** The envelope, the card or the letter that this step is about. */
  thing: { x: number; y: number };
  opened: boolean;
  held: boolean;
  menu: { x: number; y: number } | null;
  scroll: number;
  done: boolean;
}

export const DESK_WIDTH = 600;
export const THING = { w: 168, h: 116 };
export const LIST_TRAVEL = 225;
const DRAG_GOAL = 110;
const SCROLL_GOAL = 260;
export const ZOOM_GOAL = 1.5;

export function sceneOf(step: StepId, height: number): Scene {
  const thing = { x: step === 'move' ? 170 : 300, y: height * (step === 'move' ? 0.36 : 0.44) };
  const away = step === 'move' || step === 'menu' || step === 'zoom';
  return { cursor: away ? { x: 430, y: height * 0.62 } : { x: thing.x + 18, y: thing.y + 14 }, thing, opened: false, held: false, menu: null, scroll: 0, done: false };
}

export const over = (s: Scene): boolean => Math.abs(s.cursor.x - s.thing.x) < THING.w / 2 && Math.abs(s.cursor.y - s.thing.y) < THING.h / 2;

const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));

export function play(step: StepId, s: Scene, m: InputMessage, height: number): Scene {
  let next = s;
  const at =
    m.t === 'rel' ? { x: s.cursor.x + m.dx, y: s.cursor.y + m.dy }
    : 'x' in m && m.x !== undefined && m.y !== undefined ? { x: m.x * DESK_WIDTH, y: m.y * height }
    : null;
  if (at) {
    const cursor = { x: clamp(at.x, DESK_WIDTH), y: clamp(at.y, height) };
    next = { ...next, cursor };
    if (s.held) next.thing = { x: clamp(s.thing.x + cursor.x - s.cursor.x, DESK_WIDTH), y: clamp(s.thing.y + cursor.y - s.cursor.y, height) };
  }
  if (m.t === 'btn' && m.down) {
    if (m.b === 'left') next = { ...next, menu: null, held: step === 'drag' && over(next), opened: next.opened || (step === 'tap' && over(next)) };
    else if (m.b === 'right' && step === 'right') next = { ...next, menu: next.cursor };
  }
  if ((m.t === 'btn' && !m.down && m.b === 'left') || m.t === 'release') next = { ...next, held: false };
  if (m.t === 'wheel' && step === 'scroll') next = { ...next, scroll: clamp(next.scroll + m.dy, LIST_TRAVEL * 2) };

  const start = sceneOf(step, height).thing;
  const done =
    step === 'move' ? over(next)
    : step === 'tap' ? next.opened
    : step === 'drag' ? !next.held && Math.hypot(next.thing.x - start.x, next.thing.y - start.y) > DRAG_GOAL
    : step === 'right' ? next.menu !== null
    : step === 'scroll' ? next.scroll > SCROLL_GOAL
    : false;
  return done && !next.done ? { ...next, done } : next;
}

const text = (): Record<StepId, { title: string; trackpad: string; touch: string }> => ({
  move: { title: t('單指滑動，移動游標'), trackpad: t('把游標移到信封上。'), touch: t('把游標帶到信封上。') },
  tap: { title: t('點一下，就是左鍵'), trackpad: t('按下的是游標所在的地方。打開信封。'), touch: t('點一下信封，打開它。') },
  drag: { title: t('點一下，再按住拖'), trackpad: t('把卡片拖到別的地方。'), touch: t('把卡片拖到別的地方。') },
  right: { title: t('長按，就是右鍵'), trackpad: t('按住不動，直到選單出現。'), touch: t('在信封上按住，直到選單出現。') },
  zoom: { title: t('雙指開合，縮放畫面'), trackpad: t('放大，把小字看清楚。'), touch: t('放大，把小字看清楚。') },
  scroll: { title: t('三指滑動，捲動內容'), trackpad: t('往上滑，把信讀完。'), touch: t('往上滑，把信讀完。') },
  menu: { title: t('浮球，打開選單'), trackpad: t('鍵盤、螢幕和中斷連線都在裡面。'), touch: t('鍵盤、螢幕和中斷連線都在裡面。') },
});
export const stepTitle = (id: StepId): string => text()[id].title;
export const stepText = (id: StepId, mode: PointerMode): string => text()[id][mode];
