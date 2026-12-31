import type { Insets } from '../input/view.ts';
import { isStandalone } from './env.ts';

let keyboard = 0;
const listeners = new Set<() => void>();

/** Height covered by the on-screen keyboard. iOS overlays it: only the visual viewport shrinks. */
export const keyboardInset = (): number => keyboard;

export function onViewportChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Publishes --kb (keyboard height) and --vh (visible height) and undoes the scrolling iOS does on focus. */
export function watchViewport(): void {
  // An icon from the time when the page reached below the clock: iOS takes the clock off 100%, which left a bare strip at the bottom.
  if (isStandalone()) document.documentElement.style.height = '100vh';
  const vv = window.visualViewport;
  const update = () => {
    const height = vv?.height ?? innerHeight;
    keyboard = vv ? Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop)) : 0;
    const s = document.documentElement.style;
    s.setProperty('--kb', `${keyboard}px`);
    s.setProperty('--vh', `${Math.round(height)}px`);
    for (const fn of listeners) fn();
  };
  vv?.addEventListener('resize', update);
  vv?.addEventListener('scroll', () => {
    if (window.scrollY || window.scrollX) window.scrollTo(0, 0);
    update();
  });
  window.addEventListener('resize', update);
  update();
}

/** env(safe-area-inset-*) in pixels, measured through a hidden element. */
export function safeInsets(): Insets {
  let probe = document.getElementById('safe-probe');
  if (!probe) {
    probe = document.createElement('div');
    probe.id = 'safe-probe';
    document.body.append(probe);
  }
  const s = getComputedStyle(probe);
  const px = (v: string) => parseFloat(v) || 0;
  return { top: px(s.paddingTop), right: px(s.paddingRight), bottom: px(s.paddingBottom), left: px(s.paddingLeft) };
}
