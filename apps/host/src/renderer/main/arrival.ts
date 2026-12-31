import { t } from '@jrydesk/i18n';
import type { AppState } from '../../shared/ipc.ts';
import { $, face, setText } from './dom.ts';

const VERIFY_MS = 4000;
const OPENING_MS = 5000;
const SOFT = 'cubic-bezier(.22, 1, .36, 1)';
const LAND = 'cubic-bezier(.3, 1.45, .5, 1)';

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(`#arrival ${selector}`)];
const calm = () => document.documentElement.hasAttribute('data-calm');

/** What moves at the moment, so that one click ends it. */
let running: Animation[] = [];
let left: (() => void) | null = null;

/** `at` and `ms` in milliseconds. It keeps its first picture before and its last one after. */
function move(what: Element | Element[], frames: Keyframe[], at: number, ms: number, easing = SOFT, stagger = 0): void {
  [what].flat().forEach((el, i) => running.push(el.animate(frames, { delay: at + i * stagger, duration: ms, easing, fill: 'both' })));
}
const wait = (ms: number) => new Promise<void>((r) => void setTimeout(r, ms));

/** Four seconds: the ring closes around the face of whoever comes, which is there already. */
async function verify(): Promise<void> {
  move($('arrival-ring'), [{ strokeDashoffset: 1 }, { strokeDashoffset: 0.62, offset: 0.38 }, { strokeDashoffset: 0.5, offset: 0.55 }, { strokeDashoffset: 0 }], 200, 3000, 'ease-in-out');
  move($('arrival-spark'), [{ transform: 'rotate(0deg)', opacity: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 1, offset: 0.85 }, { transform: 'rotate(1080deg)', opacity: 0 }], 200, 3000, 'ease-in-out');
  move($('arrival-badge'), [{ opacity: 0, transform: 'scale(.2)' }, { opacity: 1, transform: 'none' }], 3150, 450, LAND);
  await wait(1700);
  if (left) setText('arrival-text', t('驗證中…'));
  await wait(1450);
  if (left) setText('arrival-text', t('登入成功'));
  await wait(VERIFY_MS - 3150);
}

/** Five seconds: the face becomes the orange square, the logo comes together around it and at last goes to its place in the window. */
async function open(): Promise<void> {
  const [bar, foot, step, dot] = all('.a-logo i') as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
  const logo = $('arrival-logo');
  move($('arrival-text'), [{ opacity: 1 }, { opacity: 0 }], 0, 250);
  move($('arrival-who'), [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.12)' }], 0, 480, 'cubic-bezier(.6, 0, .8, .4)');
  // From the middle of the logo, where the face was.
  move(dot, [{ opacity: 0, transform: 'translate(30px, 42px) scale(.2)' }, { opacity: 1, transform: 'translate(30px, 42px) scale(1.25)', offset: 0.45 }, { opacity: 1, transform: 'none' }], 340, 900, SOFT);
  move(bar, [{ opacity: 0, transform: 'translateY(-46vh)' }, { opacity: 1, offset: 0.3 }, { opacity: 1, transform: 'none' }], 880, 720, LAND);
  move(foot, [{ opacity: 0, transform: 'translateX(-46vw)' }, { opacity: 1, offset: 0.3 }, { opacity: 1, transform: 'none' }], 1020, 720, LAND);
  move(step, [{ opacity: 0, transform: 'translateY(46vh)' }, { opacity: 1, offset: 0.3 }, { opacity: 1, transform: 'none' }], 1160, 720, LAND);
  // What the landing sets off.
  move(all('.a-waves i'), [{ opacity: 0, transform: 'scale(.5)' }, { opacity: 0.55, offset: 0.12 }, { opacity: 0, transform: 'scale(5.500)' }], 1500, 1900, 'cubic-bezier(.15, .6, .4, 1)', 210);
  move($('arrival-glow'), [{ opacity: 0, transform: 'scale(.4)' }, { opacity: 1, transform: 'scale(1.05)', offset: 0.4 }, { opacity: 0.6, transform: 'none' }], 1350, 2400);
  move($('arrival-dots'), [{ opacity: 0, transform: 'scale(1.250)' }, { opacity: 1, transform: 'none' }], 1300, 2200);
  move(logo, [{ transform: 'none' }, { transform: 'translateY(-64px) scale(.8)' }], 1950, 750);
  move(all('.a-word b'), [{ transform: 'translateY(110%)' }, { transform: 'none' }], 2080, 650, SOFT, 45);
  move($('arrival-hello'), [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], 2600, 600);

  // Into the window, where the same logo is waiting.
  const [here, there] = [logo.getBoundingClientRect(), document.querySelector('.brand .logo')!.getBoundingClientRect()];
  const small = (there.height * 10) / 16 / here.height;
  const to = `translate(${there.x + there.width / 2 - here.x - here.width / 2}px, ${there.y + there.height / 2 - here.y - here.height / 2}px) scale(${small})`;
  await wait(4200);
  if (!left) return;
  move([$('arrival-word'), $('arrival-hello')], [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-12px)' }], 0, 300, 'ease-in');
  move(logo, [{ transform: 'translateY(-64px) scale(.8)' }, { transform: to }], 60, OPENING_MS - 4260, 'cubic-bezier(.65, 0, .2, 1)');
  move($('arrival-back'), [{ opacity: 1 }, { opacity: 0 }], 260, OPENING_MS - 4460, 'ease-out');
  await wait(OPENING_MS - 4200);
}

/** The first picture of it, standing still over the whole window: nobody sees the program before they came back to it. */
export function awaitArrival({ account: { me } }: AppState): void {
  const dialog = $<HTMLDialogElement>('arrival');
  if (dialog.open) return;
  const name = me?.account?.name || me?.account?.email || '';
  $('arrival-face').removeAttribute('data-key');
  face($('arrival-face'), me?.account?.picture ?? '', name);
  setText('arrival-hello', name ? t('歡迎，{name}', { name }) : t('歡迎'));
  setText('arrival-text', t('登入中…'));
  dialog.classList.add('held');
  dialog.showModal();
}

/** It was for nothing: nobody is signed in any more. */
export function dropArrival(): void {
  const dialog = $<HTMLDialogElement>('arrival');
  if (!dialog.classList.contains('held')) return;
  dialog.classList.remove('held');
  dialog.close();
}

/** Goes on from there. Resolves when it is over; a click on 跳過 or Esc ends it at once. */
export async function arrive(): Promise<void> {
  const dialog = $<HTMLDialogElement>('arrival');
  if (!dialog.classList.contains('held')) return;
  dialog.classList.remove('held');
  const skipped = new Promise<void>((r) => (left = r));
  if (calm()) {
    // No movement: says the same and is gone soon.
    dialog.classList.add('still');
    setText('arrival-text', t('登入成功'));
    await Promise.race([wait(1500), skipped]);
  } else {
    await Promise.race([verify().then(() => (left ? open() : undefined)), skipped]);
  }
  left = null;
  for (const a of running) a.cancel();
  running = [];
  dialog.classList.remove('still');
  dialog.close();
}

/** Ends it at once. */
export const skip = (): void => {
  const r = left;
  left = null;
  r?.();
};
$('arrival-skip').addEventListener('click', skip);
$('arrival').addEventListener('cancel', (e) => {
  e.preventDefault();
  skip();
});
