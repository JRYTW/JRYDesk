import { t } from '@jrydesk/i18n';
import { $, api, setText } from './dom.ts';

type Tab = 'home' | 'access' | 'settings';
interface Stop { at: string; tab: Tab; title: string; text: string }

const stops = (): Stop[] => [
  { at: '#here', tab: 'home', title: t('這台電腦的 ID 與密碼'), text: t('把 ID 與密碼告訴對方，對方就能連到這台電腦') },
  { at: '#qr-open', tab: 'home', title: t('用手機掃描'), text: t('用手機 App 掃描 QR code，就能直接連線') },
  { at: '#go', tab: 'home', title: t('控制另一台裝置'), text: t('輸入對方的 ID，再按「連線」') },
  { at: '#desks-box', tab: 'home', title: t('遠端裝置'), text: t('連線過的裝置會留在這裡，點一下就能再次連線') },
  { at: '#tab-access', tab: 'access', title: t('存取權限'), text: t('設定自己的密碼，不在電腦前也能連回來') },
  { at: '#tour-again', tab: 'settings', title: t('教學'), text: t('想再看一次時，到程式設定就找得到') },
];

const PAD = 8;
const GAP = 14;
const dialog = $<HTMLDialogElement>('tour');
let list: Stop[] = [];
let n = 0;
let go: (tab: Tab) => void = () => {};
let over: () => void = () => {};

/** The light around what this is about, and the card where there is room next to it. */
function place(): void {
  if (!dialog.open) return;
  const target = document.querySelector(list[n]!.at)!;
  const r = target.getBoundingClientRect();
  const [width, height] = [innerWidth, innerHeight];
  const box = { x: Math.max(4, r.x - PAD), y: Math.max(4, r.y - PAD), right: Math.min(width - 4, r.right + PAD), bottom: Math.min(height - 4, r.bottom + PAD) };
  const hole = $('tour-hole').style;
  hole.transform = `translate(${box.x}px, ${box.y}px)`;
  hole.width = `${box.right - box.x}px`;
  hole.height = `${Math.max(0, box.bottom - box.y)}px`;
  const card = $('tour-card');
  const [w, h] = [card.offsetWidth, card.offsetHeight];
  const fit = (v: number, size: number, room: number) => Math.min(Math.max(12, v), Math.max(12, room - size - 12));
  const middle = (box.x + box.right - w) / 2;
  const spots: [number, number][] = [[middle, box.bottom + GAP], [middle, box.y - GAP - h], [box.right + GAP, box.y], [box.x - GAP - w, box.y]];
  const fits = ([x, y]: [number, number], i: number) => (i < 2 ? y >= 12 && y + h <= height - 12 : x >= 12 && x + w <= width - 12);
  const [x, y] = spots.find(fits) ?? [middle, height - h - 24];
  card.style.transform = `translate(${fit(x, w, width)}px, ${fit(y, h, height)}px)`;
}

function show(to: number): void {
  n = to;
  const stop = list[n]!;
  go(stop.tab);
  document.querySelector(stop.at)!.scrollIntoView({ block: 'center' });
  setText('tour-count', `${n + 1} / ${list.length}`);
  setText('tour-title', stop.title);
  setText('tour-text', stop.text);
  $('tour-back').hidden = n === 0;
  $('tour-skip').hidden = n === list.length - 1;
  setText('tour-next', n === list.length - 1 ? t('完成') : t('下一步'));
  place();
}

/** Goes through the window with whoever is new to it. Resolves when it is over or was left. */
export function tour(showTab: (tab: Tab) => void): Promise<void> {
  if (dialog.open) return Promise.resolve();
  list = stops();
  go = showTab;
  return new Promise((resolve) => {
    over = resolve;
    // The first one is there at once; the others are gone to.
    dialog.classList.add('first');
    dialog.showModal();
    show(0);
    void dialog.offsetWidth;
    dialog.classList.remove('first');
    $('tour-next').focus();
  });
}

/** Not with the event of the dialog alone: a window that is out of sight gets it only when it is seen again. */
export function endTour(): void {
  if (dialog.open) dialog.close();
  if (!list.length) return;
  list = [];
  go('home');
  void api.setToured();
  over();
}
const step = (by: number) => (n + by >= list.length ? endTour() : n + by >= 0 && show(n + by));
$('tour-next').addEventListener('click', () => step(1));
$('tour-back').addEventListener('click', () => step(-1));
$('tour-skip').addEventListener('click', endTour);
dialog.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight') step(1);
  else if (e.key === 'ArrowLeft') step(-1);
});
dialog.addEventListener('close', endTour);
addEventListener('resize', place);
