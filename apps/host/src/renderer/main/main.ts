import '../look.ts';
import { t } from '@jrydesk/i18n';
import { picture, sceneFor } from '@jrydesk/paper';
import type { AppState, DeskView } from '../../shared/ipc.ts';
import { showAccess } from './access.ts';
import { holdWelcome, openAccount, showAccount, signingText, signInLabel } from './account.ts';
import { showNews } from './news.ts';
import { $, ago, api, formatTime, icon, make, message, setText } from './dom.ts';
import { showPeople, tickPeople } from './people.ts';
import { showSettings } from './settings.ts';
import { arrive, awaitArrival, dropArrival, skip } from './arrival.ts';
import { endTour, tour } from './tour.ts';

const STATUS = {
  starting: t('正在連上伺服器…'), connecting: t('正在連上伺服器…'), online: '', replaced: t('已在別處使用這個 ID'), standby: t('暫停接受連線'), error: t('連不上伺服器'),
};
const formatId = (id: string) => id.replace(/(\d{3})(?=\d)/g, '$1 ');
let state: AppState | null = null;

// ------------------------------------------------------------------- covers

/** Pictures that arrived once, by computer and edition. */
const covers = new Map<string, Promise<string | null>>();

/** The desktop background of a computer; a drawn landscape until it is known. */
function cover(into: HTMLElement, hostId: string, key: string | null, edition: number): void {
  const { sheets, palette } = sceneFor(hostId || '1', 240, 150);
  into.replaceChildren(picture(sheets, palette, 240, 150));
  const name = `${edition} ${key}`;
  let coming = covers.get(name);
  if (!coming) covers.set(name, (coming = api.cover(key).catch(() => null)));
  void coming.then((src) => {
    if (src) into.replaceChildren(Object.assign(new Image(), { src, alt: '' }));
  });
}

let ownCover = '';
function showOwnCover(s: AppState, again = false): void {
  if (!s.hostId || (ownCover === s.hostId && !again)) return;
  if (again) covers.delete('0 null');
  ownCover = s.hostId;
  cover($('own-cover'), s.hostId, null, 0);
}

// ---------------------------------------------------------- the address book

let filter: 'recent' | 'favorite' | 'near' = 'recent';
/** Keys of the computers that are to be opened together; null: a click opens one. */
let picked: Set<string> | null = null;
let desksKey = '';
let editing: DeskView | null = null;

function deskTile(d: DeskView): HTMLLIElement {
  const li = make('li');
  const open = make('button', 'desk');
  const pic = make('span', 'cover');
  cover(pic, d.hostId, d.key, d.cover);
  const label = d.alias || d.name;
  const name = make('strong');
  name.append(make('span', '', label));
  if (d.favorite) name.append(icon('star'));
  const about = make('small', d.online === null ? '' : d.online ? 'online' : 'offline');
  about.append([d.online === null ? '' : d.online ? t('上線') : t('離線'), d.lastAt ? ago(d.lastAt) : formatId(d.hostId)].filter(Boolean).join(' · '));
  open.append(pic, name, about);
  open.classList.toggle('away', d.online === false);
  open.title = formatId(d.hostId);
  open.addEventListener('click', () => {
    if (!picked) return void connect(() => api.openKnownDesk(d.key));
    if (!picked.delete(d.key)) picked.add(d.key);
    open.setAttribute('aria-pressed', String(picked.has(d.key)));
    showPicked();
  });
  if (picked) {
    open.setAttribute('aria-pressed', String(picked.has(d.key)));
    const mark = make('span', 'mark');
    mark.append(icon('check'));
    open.append(mark);
  }
  const more = make('button', 'tool desk-menu');
  more.append(icon('more'));
  more.setAttribute('aria-label', t('{name} 的選項', { name: label }));
  more.addEventListener('click', () => editDesk(d));
  li.append(open);
  if (!picked) li.append(more);
  if (d.open) li.append(make('span', 'tag', t('連線中')));
  return li;
}

/** A device that was found on this network. */
function foundTile(f: AppState['found'][number], known: DeskView | undefined): HTMLLIElement {
  const li = make('li');
  const open = make('button', 'desk');
  const pic = make('span', 'cover');
  cover(pic, f.hostId, known?.key ?? '', known?.cover ?? 0);
  const name = make('strong');
  name.append(make('span', '', known?.alias || f.name));
  const about = make('small');
  about.append(icon(f.system === 'android' ? 'phone' : 'monitor'), `${f.system === 'android' ? 'Android' : 'Windows'} · ${formatId(f.hostId)}`);
  open.append(pic, name, about);
  open.addEventListener('click', () => void connect(() => api.openFound(f.hostId)));
  li.append(open);
  return li;
}

function showDesks(s: AppState): void {
  const near = filter === 'near';
  const list = near ? [] : s.desks.filter((d) => filter === 'recent' || d.favorite);
  if (picked) picked = new Set([...picked].filter((k) => list.some((d) => d.key === k)));
  $('desks-pick').hidden = near || (list.length < 2 && !picked);
  const known = (id: string) => s.desks.find((d) => d.hostId === id && d.server === null);
  const key = JSON.stringify([filter, picked !== null, near ? s.found.map((f) => [f, known(f.hostId)?.alias, known(f.hostId)?.cover]) : list]);
  if (key === desksKey) return;
  desksKey = key;
  $('desks').replaceChildren(...(near ? s.found.map((f) => foundTile(f, known(f.hostId))) : list.map(deskTile)));
  $('desks-empty').hidden = list.length > 0 || (near && s.found.length > 0);
  setText('desks-empty', near ? t('正在尋找同一個區域網路的裝置…') : filter === 'favorite' ? t('還沒有最愛的電腦') : t('連線過的電腦會出現在這裡'));
}

/** How many are chosen, and the button that opens them. */
function showPicked(): void {
  setText('desks-pick', picked ? t('取消') : t('選取'));
  $('desks-go').hidden = !picked?.size;
  setText('desks-go', t('連線 {n} 台', { n: picked?.size ?? 0 }));
}

function pick(on: boolean): void {
  picked = on ? new Set() : null;
  showPicked();
  if (state) showDesks(state);
}

let windowsKey = '';
/** The windows in which other computers are controlled. */
function showWindows({ windows }: AppState): void {
  const key = JSON.stringify(windows);
  if (key === windowsKey) return;
  windowsKey = key;
  $('out').hidden = windows.length === 0;
  $('windows').replaceChildren(...windows.map((w) => {
    const li = make('li');
    const name = w.name || (w.hostId ? formatId(w.hostId) : t('新視窗'));
    const show = make('button', 'show');
    show.append(icon(w.hostId ? 'monitor' : 'window'), make('span', '', name));
    show.addEventListener('click', () => void api.focusWindow(w.key));
    const close = make('button', 'tool');
    close.append(icon('close'));
    close.title = t('中斷');
    close.setAttribute('aria-label', t('中斷「{name}」', { name }));
    close.addEventListener('click', () => void api.closeWindow(w.key));
    li.append(show, close);
    return li;
  }));
}

function editDesk(d: DeskView): void {
  editing = d;
  cover($('desk-art'), d.hostId, d.key, d.cover);
  setText('desk-title', d.alias || d.name);
  setText('desk-address', formatId(d.hostId));
  const alias = $<HTMLInputElement>('desk-alias');
  alias.value = d.alias;
  alias.placeholder = d.name;
  $<HTMLInputElement>('desk-favorite').checked = d.favorite;
  $('desk-forget').hidden = !d.remembered;
  $<HTMLDialogElement>('desk-dialog').showModal();
}

let goTimer = 0;
async function connect(open: () => Promise<string | null>): Promise<boolean> {
  const error = await open().catch(() => t('無法開啟連線視窗（PD-824）'));
  setText('go-msg', error ?? '');
  $('go-msg').hidden = !error;
  clearTimeout(goTimer);
  if (error) goTimer = window.setTimeout(() => ($('go-msg').hidden = true), 8000);
  return !error;
}

// -------------------------------------------------------------------- state

let joinProblem = '';
function showJoin(s: AppState): void {
  if (!s.needsCode) joinProblem = '';
  $('join').hidden = !s.needsCode;
  $('enter').hidden = !s.needsSignIn;
  const { account: a } = s;
  $<HTMLButtonElement>('enter-go').disabled = a.busy;
  setText('enter-go', signInLabel(a));
  $('enter-cancel').hidden = a.state !== 'signing';
  message('enter-msg', a.error || null, a.state === 'signing' ? signingText(a) : t('也可以在程式設定啟用授權碼'));
  message('join-msg', joinProblem || null, t('在已加入的電腦：程式設定 → 新增電腦'));
}

/** Once for each version; afterwards the offer stays in the settings. */
function showUpdate({ update: u }: AppState): void {
  const dialog = $<HTMLDialogElement>('update-dialog');
  $('update-later').hidden = u.forced;
  $('update-forced').hidden = !u.forced;
  if (!u.ask && dialog.open) return dialog.close();
  if (!u.ask || dialog.open || (!u.forced && document.querySelector('dialog[open]'))) return;
  setText('update-title', t('JRYDesk 有新版本'));
  $('update-notes').replaceChildren(...u.notes.slice(0, 6).map((n) => make('li', '', n)));
  setText('update-now', u.state === 'manual' ? t('下載') : t('重新啟動並更新'));
  dialog.returnValue = '';
  dialog.showModal();
}

const TICK = 'M5.8 10.3l2.9 2.9 5.5-6', CROSS = 'M7 7l6 6M13 7l-6 6', WAIT = 'M6 10h.01M10 10h.01M14 10h.01';
/** A tick, a cross, or dots for as long as nothing is decided. */
function showReach(s: AppState): void {
  const on = s.status === 'online';
  const bad = s.status === 'error' || s.status === 'replaced';
  $('reach').className = on ? 'on' : bad ? 'bad' : '';
  document.getElementById('reach-sign')!.setAttribute('d', on ? TICK : bad ? CROSS : WAIT);
  setText('reach-text', s.statusDetail || (on ? (s.link.way === 'internet' ? t('已建立伺服器連線') : t('已建立區域網路連線')) : STATUS[s.status]));
  $('reach').title = on ? s.link.server : '';
  $('reconnect').hidden = !bad;
}

function showQr(s: AppState): void {
  const qr = $<HTMLImageElement>('qr');
  qr.hidden = !s.qr;
  $('qr-empty').hidden = !!s.qr;
  if (s.qr && qr.src !== s.qr) qr.src = s.qr;
  setText('link', s.settings.developer ? (s.url ?? '') : '');
  $('link').parentElement!.hidden = !s.url;
  $('address-row').hidden = s.addresses.length < 2;
  const select = $<HTMLSelectElement>('address');
  const key = JSON.stringify(s.addresses);
  if (select.dataset.key !== key) {
    select.dataset.key = key;
    select.replaceChildren(...s.addresses.map((a) => new Option(a.label + (a.virtual ? t('（虛擬）') : ''), a.address)));
  }
  select.value = s.selectedAddress ?? '';
  $('firewall').hidden = !s.firewallHint;
}

function tick(): void {
  if (!state) return;
  tickPeople();
  const left = (state.lockedUntil ?? 0) - Date.now();
  $('locked').hidden = left <= 0;
  if (left > 0) setText('locked-text', t('密碼錯誤太多次，已鎖定 {time}（PD-202）', { time: formatTime(left) }));
}

/** Somebody just signed in with the browser. It is shown once they are back at this window. */
let arriving: 'no' | 'waiting' | 'shown' = 'no';
async function receive(touched = false): Promise<void> {
  const ready = () => arriving === 'waiting' && document.visibilityState === 'visible' && !(state?.update.forced && $<HTMLDialogElement>('update-dialog').open);
  // The page believes that it has the focus while the browser is still in front of it; Windows knows better.
  if (!ready() || !(touched || (await api.inFront())) || !ready() || !state) return;
  arriving = 'shown';
  void api.arrived();
  await arrive();
  if (!state.settings.toured && state.account.state === 'in') await tour(showTab);
  arriving = 'no';
  holdWelcome(false);
  showAccount(state);
}
addEventListener('focus', () => void receive());
// Not every way to the front is told to the page.
setInterval(() => arriving === 'waiting' && void receive(), 100);
// Whoever clicks on it sees it.
$('arrival').addEventListener('pointerdown', () => void receive(true));
$('arrival').addEventListener('keydown', (e) => {
  if (arriving !== 'waiting') return;
  e.preventDefault();
  void receive(true);
});

function render(s: AppState): void {
  // Only the program knows that somebody signed in just now; an account that is simply there says nothing.
  if (s.account.fresh && arriving === 'no' && s.update.forced && $<HTMLDialogElement>('update-dialog').open) {
    // Nothing may cover the only way on.
    void api.arrived();
  } else if (s.account.fresh && arriving === 'no') {
    arriving = 'waiting';
    holdWelcome(true);
    // Before anything of the account gets on the screen.
    awaitArrival(s);
  } else if (arriving === 'waiting' && !s.account.fresh) {
    arriving = 'no';
    holdWelcome(false);
    dropArrival();
  } else if (arriving === 'shown' && s.account.state !== 'in') {
    // Signed out in the middle of it.
    skip();
    endTour();
  }
  state = s;
  showReach(s);
  setText('host-id', s.hostId ? formatId(s.hostId) : '··· ··· ···');
  setText('password', s.password);
  showOwnCover(s);
  showNews(s);
  showDesks(s);
  showWindows(s);
  showJoin(s);
  showUpdate(s);
  showQr(s);
  showPeople(s);
  showAccess(s);
  showSettings(s);
  showAccount(s);
  if (s.account.state === 'off' && !$('account').hidden) showTab('home');
  tick();
  void receive();
}

const TABS = ['home', 'access', 'settings', 'account'] as const;
function showTab(name: (typeof TABS)[number]): void {
  for (const id of TABS) {
    $(id).hidden = id !== name;
    const tab = $(`tab-${id}`);
    tab.setAttribute('aria-selected', String(id === name));
    tab.tabIndex = id === name ? 0 : -1;
  }
  if (name === 'account') openAccount();
}
document.querySelector('aside')!.addEventListener('keydown', (e) => {
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const open = TABS.filter((name) => !$(`tab-${name}`).hidden);
  const next = open[(open.findIndex((name) => !$(name).hidden) + step + open.length) % open.length]!;
  showTab(next);
  $(`tab-${next}`).focus();
});
for (const id of TABS) $(`tab-${id}`).addEventListener('click', () => showTab(id));
api.onGoto((where) => showTab(where));

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-filter]')) {
  b.addEventListener('click', () => {
    filter = b.dataset.filter as typeof filter;
    for (const o of document.querySelectorAll('[data-filter]')) o.setAttribute('aria-checked', String(o === b));
    pick(false);
  });
}
$('desks-pick').addEventListener('click', () => pick(!picked));
$('desks-go').addEventListener('click', async () => {
  const keys = [...(picked ?? [])];
  pick(false);
  await connect(() => api.openDesks(keys));
});
$('window-new').addEventListener('click', () => void connect(() => api.openWindow()));
$('go').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('address-input');
  const text = input.value;
  if (!text.trim()) return input.focus();
  if (await connect(() => api.openDesk(text))) input.value = '';
});
$('address-input').addEventListener('input', () => ($('go-msg').hidden = true));
$('desk-dialog').addEventListener('close', () => {
  const d = editing;
  editing = null;
  if (!d || $<HTMLDialogElement>('desk-dialog').returnValue !== 'save') return;
  void api.editDesk(d.key, { alias: $<HTMLInputElement>('desk-alias').value.trim(), favorite: $<HTMLInputElement>('desk-favorite').checked });
});
$('desk-forget').addEventListener('click', () => {
  if (editing) void api.forgetDesk(editing.key);
  $('desk-forget').hidden = true;
});
$('desk-remove').addEventListener('click', () => {
  if (editing) void api.removeDesk(editing.key);
  $<HTMLDialogElement>('desk-dialog').close('cancel');
});
$('qr-open').addEventListener('click', () => $<HTMLDialogElement>('qr-dialog').showModal());
$('join').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('join-code');
  const button = $('join').querySelector('button')!;
  button.disabled = true;
  joinProblem = (await api.join(input.value)) ?? '';
  button.disabled = false;
  if (state) showJoin(state);
  if (joinProblem) input.select();
  else input.value = '';
});
$('tour-again').addEventListener('click', () => void tour(showTab));
$('enter-go').addEventListener('click', () => void api.signIn());
$('enter-cancel').addEventListener('click', () => void api.cancelSignIn());
$('update-dialog').addEventListener('cancel', (e) => state?.update.forced && e.preventDefault());
$('update-dialog').addEventListener('close', () => void ($<HTMLDialogElement>('update-dialog').returnValue === 'now' ? api.installUpdate() : api.updateLater()));
$('rotate').addEventListener('click', () => void api.rotatePassword());
$('reconnect').addEventListener('click', () => void api.reconnect());
$('unlock').addEventListener('click', () => void api.unlock());
$('address').addEventListener('change', (e) => void api.selectAddress((e.target as HTMLSelectElement).value));

// Seven quick clicks on the version show the settings for developers.
let taps: number[] = [];
$('version').addEventListener('click', () => {
  taps = [...taps, Date.now()].slice(-7);
  if (taps.length < 7 || Date.now() - taps[0]! > 4000) return;
  taps = [];
  void api.setDeveloper(true).then(() => showTab('settings'));
  setTimeout(() => $('developer').scrollIntoView({ behavior: 'smooth' }), 200);
});

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-copy]')) {
  b.addEventListener('click', async () => {
    await api.copy(b.dataset.copy as 'id' | 'password' | 'link');
    b.classList.add('done');
    b.replaceChildren(icon('check'));
    setTimeout(() => {
      b.classList.remove('done');
      b.replaceChildren(icon('copy'));
    }, 1200);
  });
}

// The background may have changed while the window was away.
let shownAt = Date.now();
addEventListener('focus', () => {
  if (Date.now() - shownAt < 60_000) return;
  shownAt = Date.now();
  if (state) showOwnCover(state, true);
});
setInterval(tick, 1000);
api.onState(render);
void api.getState().then(render);
