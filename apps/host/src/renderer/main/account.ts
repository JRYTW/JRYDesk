import { language, perks, t } from '@jrydesk/i18n';
import { PERK_ICONS, letPaperFall, memberArt } from '@jrydesk/paper';
import { normalizeLicence, type AccountDevice, type Plan } from '@jrydesk/protocol';
import type { AccountView, AppState } from '../../shared/ipc.ts';
import { $, ago, api, ask, askTwice, face, icon, make, message, setText } from './dom.ts';

export const PLAN_NAMES: Record<Plan, string> = { free: 'Free', paid: 'Pro', admin: 'Admin' };
export const untilText = (until: number | null): string => {
  if (until === null) return t('永久有效');
  const date = new Date(until).toLocaleDateString(language());
  return until < Date.now() ? t('已於 {date} 到期', { date }) : t('{date} 到期', { date });
};

let state: AppState | null = null;
/** Whose devices are in the list. */
let listed = '';
/** An answer to what was just clicked; it counts until the next click. */
let licenceProblem = '';
$('member-art').innerHTML = memberArt();

/** The browser may be behind another window, or its page closed: then the same button opens it again. */
export const signInLabel = (a: AccountView): string => (a.state === 'signing' && a.signIn !== null ? t('重新開啟瀏覽器') : t('使用 Google 登入'));
export const signingText = (a: AccountView): string => (a.signIn === null ? t('正在連線…') : t('請在瀏覽器完成登入'));

export function showAccount(s: AppState): void {
  state = s;
  const { account: a } = s;
  const { me } = a;
  const person = a.state === 'in' ? me?.account ?? null : null;
  const name = person ? person.name || person.email : '';
  $('tab-account').hidden = a.state === 'off';
  face($('me-face'), person?.picture ?? '', name);
  face($('account-face'), person?.picture ?? '', name);
  setText('me-name', name || t('未登入'));
  setText('me-plan', person || me?.licence ? PLAN_NAMES[me!.plan] : '');
  $('me-plan').dataset.plan = me?.plan ?? 'free';
  setText('account-name', name || t('未登入'));
  setText('account-mail', person?.email ?? '');
  $('sign-in').hidden = a.state !== 'out' && a.state !== 'signing';
  $<HTMLButtonElement>('sign-in').disabled = a.signIn === false || a.busy;
  setText('sign-in', signInLabel(a));
  $('sign-in-cancel').hidden = a.state !== 'signing';
  $('sign-out').hidden = a.state !== 'in';
  message('account-msg', a.error || null, a.state === 'signing' ? signingText(a) : a.state === 'out' && a.signIn === false ? t('這個伺服器尚未開放登入') : '');

  const plan = me?.plan ?? 'free';
  $('member').dataset.plan = plan;
  setText('plan-name', PLAN_NAMES[plan]);
  setText('plan-holder', name);
  setText('plan-note', plan === 'free' ? '' : untilText(me!.until));
  setText('fact-when', a.limits && !person && plan === 'free' ? t('每天可用') : t('每次連線'));
  $('fact-devices').parentElement!.hidden = !person;
  setText('fact-time', a.limits && plan === 'free' ? t('{n} 分鐘', { n: person ? 10 : 30 }) : t('不限時間'));
  setText('fact-desks', String(s.desks.length));
  $('licence-row').hidden = !me?.licence;
  if (me?.licence) {
    setText('licence-name', `${t('授權碼')} ···${me.licence.hint}`);
    setText('licence-note', `${PLAN_NAMES[me.licence.plan]} · ${untilText(me.licence.until)}`);
  }
  $<HTMLButtonElement>('licence-remove').disabled = a.busy;
  $('licence-form').querySelector('button')!.disabled = a.busy;
  message('licence-msg', licenceProblem || null, '');
  showErase();
  welcome(s);
  $('devices-box').hidden = !person;
  if (listed === (person?.id ?? '')) return;
  listed = person?.id ?? '';
  $('devices').replaceChildren();
  if (person) void showDevices();
}

const KINDS = { windows: 'Windows', web: t('瀏覽器'), ios: 'iOS', android: 'Android' };
function deviceRow(d: AccountDevice): HTMLLIElement {
  const li = make('li');
  const info = make('div');
  info.append(make('strong', '', d.name), make('small', '', [KINDS[d.kind], d.current ? t('這台裝置') : d.online ? t('上線') : ago(d.seenAt)].join(' · ')));
  li.append(info);
  if (!d.current) {
    const out = make('button', 'btn', t('登出'));
    out.setAttribute('aria-label', t('登出 {name}', { name: d.name }));
    out.addEventListener('click', () => ask(t('要登出「{name}」嗎？', { name: d.name }), t('登出'), () => void api.removeAccountDevice(d.id).then(showDevices)));
    li.append(out);
  }
  return li;
}
async function showDevices(problem: string | null = null): Promise<void> {
  const answer = await api.accountDevices();
  if (answer.ok) $('devices').replaceChildren(...answer.value.map(deviceRow));
  if (answer.ok) setText('fact-devices', String(answer.value.length));
  setText('devices-msg', problem ?? (answer.ok ? '' : answer.error));
}

/** The page was opened. */
export function openAccount(): void {
  void api.refreshAccount();
  if (state?.account.state === 'in') void showDevices();
}

$('sign-in').addEventListener('click', () => void api.signIn());
// Another device may sign in while this page is open.
setInterval(() => {
  if (listed && !$('account').hidden && document.visibilityState === 'visible' && !document.querySelector('#devices [data-sure]')) void showDevices();
}, 10_000);
$('sign-in-cancel').addEventListener('click', () => void api.cancelSignIn());
$('sign-out').addEventListener('click', () => ask(t('要登出嗎？'), t('登出'), () => void api.signOut()));
$('licence-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('licence-code');
  const code = normalizeLicence(input.value);
  licenceProblem = code ? ((await api.activateLicence(code)) ?? '') : t('授權碼不正確（PD-921）');
  if (state) showAccount(state);
  if (licenceProblem) input.select();
  else input.value = '';
});
$('licence-remove').addEventListener('click', (e) => askTwice(e.target as HTMLElement, t('確定移除？'), () => {
  (e.target as HTMLElement).textContent = t('移除');
  void api.removeLicence().then((error) => {
    licenceProblem = error ?? '';
    if (state) showAccount(state);
  });
}));

// ------------------------------------------------------ deleting the account

const eraseDialog = $<HTMLDialogElement>('erase-dialog');
let eraseKnown = false;
/** What it is, that it is the same person, and that they mean this account: one after the other. */
function showErase(problem = ''): void {
  const a = state?.account;
  if (!eraseDialog.open || !a) return;
  const mail = a.me?.account?.email;
  if (!mail) return eraseDialog.close();
  const step = !eraseKnown ? 1 : a.erase === 'sure' ? 3 : 2;
  setText('erase-step', t('步驟 {n} / 3', { n: step }));
  for (const n of [1, 2, 3]) $(`erase-${n}`).hidden = n !== step;
  setText('erase-label', t('輸入 {email}', { email: mail }));
  const go = $<HTMLButtonElement>('erase-go');
  setText('erase-go', step === 1 ? t('繼續') : step === 2 ? t('使用 Google 確認') : t('刪除帳戶'));
  go.classList.toggle('stop', step === 3);
  go.disabled = a.busy || a.erase === 'asking' || (step === 1 && !$<HTMLInputElement>('erase-known').checked) || (step === 3 && $<HTMLInputElement>('erase-mail').value.trim().toLowerCase() !== mail.toLowerCase());
  message('erase-msg', problem || a.error || null, a.erase === 'asking' ? t('請在瀏覽器完成登入') : '');
}
$('account-delete').addEventListener('click', () => {
  eraseKnown = false;
  $<HTMLInputElement>('erase-known').checked = false;
  $<HTMLInputElement>('erase-mail').value = '';
  void api.keepAccount();
  eraseDialog.showModal();
  showErase();
});
for (const id of ['erase-known', 'erase-mail']) $(id).addEventListener('input', () => showErase());
$('erase-cancel').addEventListener('click', () => eraseDialog.close());
eraseDialog.addEventListener('close', () => void api.keepAccount());
$('erase-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!eraseKnown) {
    eraseKnown = true;
    return showErase();
  }
  if (state?.account.erase !== 'sure') return void api.confirmAccount();
  void api.deleteAccount($<HTMLInputElement>('erase-mail').value.trim());
});

// --------------------------------------------------------- what Pro brings

const perkRows = (): HTMLLIElement[] => perks().map(({ id, title }, i) => {
  const li = make('li');
  li.style.setProperty('--n', String(i));
  li.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${PERK_ICONS[id]}</svg>`;
  li.append(make('strong', '', title));
  return li;
});

let welcomed = false;
let held = false;
/** Not in the middle of what follows a sign-in. */
export const holdWelcome = (on: boolean): void => void (held = on);
function welcome({ account: a, settings }: AppState): void {
  const { me } = a;
  if (a.state === 'out') welcomed = false;
  if (held || welcomed || settings.welcomed || !a.limits || !me || me.plan === 'free' || document.querySelector('dialog[open]')) return;
  welcomed = true;
  $('unlock-art').innerHTML = memberArt('unlock');
  $('unlock-card').dataset.plan = me.plan;
  setText('unlock-plan', PLAN_NAMES[me.plan]);
  setText('unlock-name', me.account?.name || me.account?.email || '');
  setText('unlock-until', untilText(me.until));
  setText('unlock-title', t('🎉 恭喜，已解鎖 {plan}', { plan: PLAN_NAMES[me.plan] }));
  $('unlock-perks').replaceChildren(...perkRows());
  $<HTMLDialogElement>('unlock-dialog').showModal();
  letPaperFall($<HTMLCanvasElement>('unlock-paper'));
}
$('unlock-dialog').addEventListener('close', () => void api.setWelcomed());

export const copyButton = (text: () => string): HTMLButtonElement => {
  const b = make('button', 'tool');
  b.type = 'button';
  b.setAttribute('aria-label', t('複製'));
  b.append(icon('copy'));
  b.addEventListener('click', () => void navigator.clipboard.writeText(text()).then(() => b.replaceChildren(icon('check'))));
  return b;
};
