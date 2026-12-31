import { LANGUAGES, t } from '@jrydesk/i18n';
import { LOOK_PALETTES, TEXT_SIZES, type Look, type LookPalette } from '@jrydesk/paper';
import { formatJoinCode } from '@jrydesk/protocol';
import type { AppState } from '../../shared/ipc.ts';
import { $, ago, api, askTwice, make, message, radios, setText } from './dom.ts';

let state: AppState | null = null;
let formsFilled = false;
let joining = false;
/** An answer to what was just clicked; it counts until the next click. */
let bookProblem = '';

function showUpdateLine({ update: u, version }: AppState): void {
  const more = {
    off: '', idle: u.checkedAt ? t('已是最新版本') : '', checking: t('檢查中…'), downloading: t('下載中 {n}%', { n: Math.round(u.progress * 100) }),
    ready: t('有新版本可以安裝'), manual: t('有新版本可以下載'), error: u.detail,
  }[u.state];
  message('update-msg', u.state === 'error' ? more : null, [t('版本 {version}', { version }), more].filter(Boolean).join(' · '));
  $<HTMLButtonElement>('update-check').disabled = u.state === 'off' || u.state === 'checking' || u.state === 'downloading';
  const go = $('update-go');
  go.hidden = u.state !== 'ready' && u.state !== 'manual';
  $('update-check').hidden = !go.hidden;
  go.textContent = u.state === 'manual' ? t('下載') : t('重新啟動並更新');
}

function showService({ service: v }: AppState): void {
  const add = $<HTMLButtonElement>('service-add');
  add.textContent = v.outdated ? t('更新') : t('啟用');
  add.hidden = v.service && !v.outdated;
  add.disabled = $<HTMLButtonElement>('service-remove').disabled = v.busy !== null || !v.available;
  $('service-remove').hidden = !v.service;
  const problem = (of: 'service' | 'printer') => (v.problem?.of === of ? v.problem.text : null);
  const waiting = t('請在 Windows 的確認畫面選「是」');
  message('service-msg', problem('service'), !v.available ? t('安裝版才能使用') : v.busy === 'service' ? waiting : !v.service ? t('未啟用') : v.running ? t('已啟用') : t('沒有在執行（PD-836）'));
  const printer = $<HTMLButtonElement>('printer');
  printer.textContent = v.printer ? t('移除') : t('安裝');
  printer.disabled = v.busy !== null || !v.available;
  message('printer-msg', problem('printer'), v.busy === 'printer' ? waiting : v.printer ? t('已安裝') : t('未安裝'));
}

const PALETTE_NAMES: Record<LookPalette, string> = { ember: t('亮橘'), ocean: t('海洋'), graphite: t('石墨'), terracotta: t('陶土'), plum: t('梅紫') };
$('look-palette').append(...LOOK_PALETTES.map((p) => {
  const b = make('button', `swatch ${p}`);
  b.dataset.value = p;
  b.setAttribute('role', 'radio');
  b.setAttribute('aria-label', PALETTE_NAMES[p]);
  b.title = PALETTE_NAMES[p];
  return b;
}));
$<HTMLSelectElement>('look-size').append(...TEXT_SIZES.map((n) => new Option(`${n}%`, String(n))));
$<HTMLSelectElement>('look-language').append(new Option(t('跟隨系統'), 'system'), ...LANGUAGES.map((l) => new Option(l.name, l.id)));
const showTheme = radios($('look-theme'), (theme) => void api.setLook({ theme: theme as Look['theme'] }));
const showPalette = radios($('look-palette'), (palette) => void api.setLook({ palette: palette as LookPalette }));
function showLook(look: Look): void {
  showTheme(look.theme);
  showPalette(look.palette);
  $<HTMLSelectElement>('look-size').value = String(look.size);
  $<HTMLSelectElement>('look-language').value = look.language;
  $<HTMLInputElement>('look-contrast').checked = look.contrast;
  $<HTMLInputElement>('look-calm').checked = look.calm;
}

function showHardware({ hardware: h }: AppState): void {
  $<HTMLInputElement>('hardware').checked = h.mode === 'auto';
  $('restart').hidden = !h.needsRestart;
  const last = h.last && [h.last.encoder === 'hardware' ? h.last.device || t('顯示卡') : t('處理器'), h.last.codec].join(' · ');
  setText('hardware-note', h.needsRestart ? t('重新啟動後生效') : last ? t('上次連線：{how}', { how: last }) : '');
}

function showWake({ wake }: AppState['settings']): void {
  const armed = wake?.filter((a) => a.armed).map((a) => a.name).join(t('、'));
  setText('wake-note', !wake ? t('檢查中…') : wake.length === 0 ? t('沒有支援的網路卡（PD-851）') : armed ? t('可用：{names}', { names: armed }) : t('Windows 未允許網路卡喚醒電腦（PD-852）'));
}

function showBook({ book: b, desks }: AppState): void {
  $('book-off').hidden = b.on || joining;
  $('book-form').hidden = b.on || !joining;
  $('book-on').hidden = !b.on || b.account;
  for (const id of ['book-join', 'book-create', 'book-stop', 'book-show', 'book-erase']) $<HTMLButtonElement>(id).disabled = b.busy || (!b.on && !b.available);
  message('book-msg', bookProblem || b.error || null, !b.on ? t('登入後會自動同步，也可以改用同步碼') : b.busy ? t('同步中…') : [t('{n} 台', { n: desks.length }), b.at ? ago(b.at) : ''].filter(Boolean).join(' · '));
}

const selectedMode = () => (document.querySelector<HTMLInputElement>('input[name=mode]:checked')?.value === 'internet' ? 'internet' : 'lan');
function syncServerForm(): void {
  for (const id of ['server-url', 'server-key']) $<HTMLInputElement>(id).disabled = selectedMode() === 'lan';
}

export function showSettings(s: AppState): void {
  state = s;
  const { settings } = s;
  const { account } = s;
  const free = account.limits && (account.me?.plan ?? 'free') === 'free';
  $<HTMLInputElement>('allow-many').checked = settings.allowMany && !free;
  $<HTMLInputElement>('allow-many').disabled = free;
  $('many-plan').hidden = $('cast-plan').hidden = !account.limits;
  $<HTMLInputElement>('discoverable').checked = settings.discoverable;
  $<HTMLInputElement>('allow-cast').checked = settings.allowCast;
  $<HTMLInputElement>('auto-update').checked = settings.autoUpdate;
  const login = $<HTMLInputElement>('login');
  login.checked = settings.openAtLogin;
  login.disabled = !settings.openAtLoginAvailable;
  $('invite-row').hidden = !s.canInvite;
  $<HTMLButtonElement>('invite').disabled = s.status !== 'online';
  showUpdateLine(s);
  showService(s);
  showWake(settings);
  showBook(s);
  showLook(s.look);
  showHardware(s);
  $('developer').hidden = !settings.developer;
  $<HTMLInputElement>('server-key').placeholder = settings.serverKey ? t('金鑰（已設定）') : t('金鑰');
  // Later updates must not overwrite what the user is typing.
  if (formsFilled) return;
  formsFilled = true;
  document.querySelector<HTMLInputElement>(`input[name=mode][value=${settings.mode}]`)!.checked = true;
  $<HTMLInputElement>('server-url').value = settings.serverUrl;
  syncServerForm();
}

$('login').addEventListener('change', (e) => void api.setOpenAtLogin((e.target as HTMLInputElement).checked));
$('allow-many').addEventListener('change', (e) => void api.setAllowMany((e.target as HTMLInputElement).checked));
$('discoverable').addEventListener('change', (e) => void api.setDiscoverable((e.target as HTMLInputElement).checked));
$('allow-cast').addEventListener('change', (e) => void api.setAllowCast((e.target as HTMLInputElement).checked));
$('auto-update').addEventListener('change', (e) => void api.setAutoUpdate((e.target as HTMLInputElement).checked));
let inviteTimer = 0;
$('invite').addEventListener('click', async () => {
  const made = await api.invite();
  clearTimeout(inviteTimer);
  setText('invite-code', made ? formatJoinCode(made.code) : '');
  message('invite-msg', made ? null : t('無法產生加入碼（PD-107）'), t('在新電腦輸入，10 分鐘內有效，限用一次'));
  if (!made) return;
  inviteTimer = window.setTimeout(() => {
    setText('invite-code', '');
    setText('invite-msg', '');
  }, made.expiresAt - Date.now());
});
for (const [id, key] of [['look-contrast', 'contrast'], ['look-calm', 'calm']] as const) $(id).addEventListener('change', (e) => void api.setLook({ [key]: (e.target as HTMLInputElement).checked }));
$('look-size').addEventListener('change', (e) => void api.setLook({ size: Number((e.target as HTMLSelectElement).value) }));
$('look-language').addEventListener('change', (e) => void api.setLook({ language: (e.target as HTMLSelectElement).value }));
$('hardware').addEventListener('change', (e) => void api.setHardware((e.target as HTMLInputElement).checked ? 'auto' : 'off'));
$('restart').addEventListener('click', (e) => (state?.sessions.length ? askTwice(e.target as HTMLElement, t('會中斷連線，確定？'), () => void api.restart()) : void api.restart()));
$('copyright').addEventListener('click', () => void api.openWebsite());
$('update-go').addEventListener('click', () => void api.installUpdate());
$('update-check').addEventListener('click', () => void api.checkUpdate());
$('service-add').addEventListener('click', () => void api.setService(true));
$('service-remove').addEventListener('click', (e) => askTwice(e.target as HTMLElement, t('確定移除？'), () => void api.setService(false)));
$('printer').addEventListener('click', () => void api.setPrinter(!state?.service.printer));

async function bookAction(run: () => Promise<string | null | void>): Promise<boolean> {
  bookProblem = '';
  bookProblem = (await run()) ?? '';
  if (state) showBook(state);
  return bookProblem === '';
}
const showJoin = (on: boolean) => {
  joining = on;
  bookProblem = '';
  if (state) showBook(state);
  $(on ? 'book-code' : 'book-join').focus();
};
async function showBookCode(): Promise<void> {
  const code = await api.bookCode();
  if (!code) return;
  $<HTMLImageElement>('book-qr').src = code.qr;
  setText('book-key', code.key);
  $<HTMLDialogElement>('book-dialog').showModal();
}
$('book-create').addEventListener('click', async () => (await bookAction(() => api.createBook())) && showBookCode());
$('book-join').addEventListener('click', () => showJoin(true));
$('book-cancel').addEventListener('click', () => showJoin(false));
$('book-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('book-code');
  if (!input.value.trim() || !(await bookAction(() => api.joinBook(input.value)))) return input.select();
  input.value = '';
  joining = false;
});
$('book-show').addEventListener('click', () => void showBookCode());
$('book-stop').addEventListener('click', () => void bookAction(() => api.stopBook()));
$('book-erase').addEventListener('click', (e) => askTwice(e.target as HTMLElement, t('確定刪除？'), () => void bookAction(() => api.eraseBook())));
$('book-dialog').addEventListener('close', () => {
  $<HTMLImageElement>('book-qr').removeAttribute('src');
  setText('book-key', '');
});

for (const r of document.querySelectorAll('input[name=mode]')) r.addEventListener('change', syncServerForm);
$('developer-off').addEventListener('click', () => void api.setDeveloper(false));
$('server-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const key = $<HTMLInputElement>('server-key');
  const error = await api.setServer(selectedMode(), $<HTMLInputElement>('server-url').value, key.value.trim() || undefined);
  if (!error) key.value = '';
  message('server-msg', error, t('已套用'));
});
