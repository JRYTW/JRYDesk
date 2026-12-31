import { FOREVER, type AccessWay, type AppState, type PasswordView } from '../../shared/ipc.ts';
import { FULL, MAX_ROLES, STANDARD, VIEW, type Entry } from '../../shared/roles.ts';
import { language, t } from '@jrydesk/i18n';
import { $, ago, api, askTwice, make, makeSwitches, message, setText, showRoles } from './dom.ts';

const BUILT_IN: readonly string[] = [FULL, STANDARD, VIEW];
const entries = [...document.querySelectorAll<HTMLSelectElement>('[data-entry]')];
let state: AppState | null = null;
let chosen: string = FULL;
/** Choose the next new role. */
let adding = false;
let rolesKey = '';
let trustedKey = '';
let passwordsKey = '';
let logKey = '';
let blockedKey = '';
const showPerms = makeSwitches($('role-perms'), (k, on) => api.setRolePermission(chosen, k, on));

function showChosen(s: AppState): void {
  const role = s.settings.roles.find((r) => r.id === chosen) ?? s.settings.roles[0]!;
  chosen = role.id;
  for (const b of $('roles').children) (b as HTMLElement).setAttribute('aria-checked', String((b as HTMLElement).dataset.role === chosen));
  $('role-head').hidden = BUILT_IN.includes(chosen);
  const name = $<HTMLInputElement>('role-name');
  if (document.activeElement !== name) name.value = role.name;
  showPerms(role.permissions);
}

function showRoleList(s: AppState): void {
  const { roles } = s.settings;
  const key = JSON.stringify(roles.map((r) => [r.id, r.name]));
  $<HTMLButtonElement>('role-add').disabled = roles.length >= MAX_ROLES;
  if (key !== rolesKey) {
    const newest = roles.at(-1)!.id;
    if (adding && !rolesKey.includes(newest)) {
      adding = false;
      chosen = newest;
      setTimeout(() => $<HTMLInputElement>('role-name').select());
    }
    rolesKey = key;
    $('roles').replaceChildren(...roles.map((r) => {
      const b = make('button', '', r.name);
      b.dataset.role = r.id;
      b.setAttribute('role', 'radio');
      b.addEventListener('click', () => {
        chosen = r.id;
        if (state) showChosen(state);
      });
      return b;
    }));
  }
  showChosen(s);
}

function showTrusted(s: AppState): void {
  $('trusted-empty').hidden = s.trusted.length > 0;
  $('trusted').hidden = s.trusted.length === 0;
  const key = JSON.stringify([s.trusted, s.settings.roles.map((r) => [r.id, r.name])]);
  if (key === trustedKey) return;
  trustedKey = key;
  $('trusted').replaceChildren(...s.trusted.map((d) => {
    const li = make('li');
    const info = make('div');
    info.append(make('strong', '', d.name), make('small', '', ago(d.lastUsedAt)));
    const role = make('select');
    role.setAttribute('aria-label', t('{name} 的權限組', { name: d.name }));
    showRoles(role, s.settings.roles, d.role, t('預設'));
    role.addEventListener('change', () => void api.setDeviceRole(d.deviceId, role.value));
    const button = make('button', 'btn', t('移除'));
    button.setAttribute('aria-label', t('移除 {name}', { name: d.name }));
    button.addEventListener('click', () => void api.revoke(d.deviceId));
    li.append(info, role, button);
    return li;
  }));
}

const passwordName = (p: PasswordView): string => p.name || t('無人值守密碼');
/** 16 characters that nobody mixes up, in groups. */
function strongPassword(): string {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  while (out.length < 16) for (const b of crypto.getRandomValues(new Uint8Array(32))) if (b < 248 && out.length < 16) out += letters[b % 31];
  return out.replace(/(.{4})(?=.)/g, '$1-');
}

function showPasswords(s: AppState): void {
  const { passwords, passwordsFull, roles } = s.settings;
  $('passwords-empty').hidden = passwords.length > 0;
  $('passwords').hidden = passwords.length === 0;
  $<HTMLButtonElement>('password-add').disabled = passwordsFull;
  const key = JSON.stringify([passwords, roles.map((r) => [r.id, r.name]), s.trusted.length]);
  if (key === passwordsKey) return;
  passwordsKey = key;
  $('passwords').replaceChildren(...passwords.map((p) => {
    const li = make('li');
    const info = make('div');
    info.append(make('strong', '', passwordName(p)), make('small', '', p.lastUsedAt ? t('上次使用：{when}', { when: ago(p.lastUsedAt) }) : t('尚未使用')));
    const role = make('span', 'muted', roles.find((r) => r.id === p.role)?.name ?? '');
    const button = make('button', 'btn', t('編輯'));
    button.setAttribute('aria-label', t('編輯 {name}', { name: passwordName(p) }));
    button.addEventListener('click', () => openPassword(p));
    li.append(info, role, button);
    return li;
  }));
}

function showBlocked(s: AppState): void {
  $('blocked-box').hidden = s.blocked.length === 0;
  const key = JSON.stringify(s.blocked);
  if (key === blockedKey) return;
  blockedKey = key;
  $('blocked').replaceChildren(...s.blocked.map((b) => {
    const li = make('li');
    const info = make('div');
    const end = b.until === FOREVER ? t('永久') : t('到 {time}', { time: new Date(b.until).toLocaleString(language(), { dateStyle: 'short', timeStyle: 'short' }) });
    info.append(make('strong', '', b.name), make('small', '', `${end} · ${b.ip}`));
    const button = make('button', 'btn', t('解除'));
    button.setAttribute('aria-label', t('解除封鎖 {name}', { name: b.name }));
    button.addEventListener('click', () => void api.unblock(b.id));
    li.append(info, button);
    return li;
  }));
}

const WAYS: Record<AccessWay, string> = { 'one-time': t('一次性密碼'), unattended: t('無人值守密碼'), persistent: t('信任的裝置'), prompt: t('手動接受'), refused: t('已拒絕') };

function showLog(s: AppState): void {
  $('log-empty').hidden = s.log.length > 0;
  $('log').hidden = $('log-clear').hidden = s.log.length === 0;
  const key = JSON.stringify(s.log);
  if (key === logKey) return;
  logKey = key;
  $('log').replaceChildren(...s.log.map((e) => {
    const li = make('li');
    const info = make('div');
    info.append(make('strong', '', e.name), make('small', '', `${new Date(e.at).toLocaleString(language(), { dateStyle: 'short', timeStyle: 'short' })} · ${e.ip}`));
    const minutes = e.until === null ? 0 : Math.round((e.until - e.at) / 60_000);
    const how = e.way === 'refused' ? (e.count > 1 ? t('已拒絕 {n} 次', { n: e.count }) : WAYS.refused) : `${WAYS[e.way]} · ${e.until === null ? t('連線中') : minutes < 1 ? t('不到 1 分鐘') : t('{n} 分鐘', { n: minutes })}`;
    li.append(info, make('span', e.way === 'refused' ? 'bad' : 'muted', how));
    return li;
  }));
}

export function showAccess(s: AppState): void {
  state = s;
  const { settings } = s;
  for (const e of entries) showRoles(e, settings.roles, settings.entries[e.dataset.entry as Entry]);
  $<HTMLInputElement>('allow-prompt').checked = settings.allowPrompt;
  entries.find((e) => e.dataset.entry === 'prompt')!.disabled = !settings.allowPrompt;
  const button = $<HTMLButtonElement>('two-factor');
  if (!button.dataset.sure) button.textContent = settings.recoveryLeft === null ? t('開啟') : t('關閉');
  button.disabled = settings.recoveryLeft === null && !settings.unattended;
  setText('two-factor-note', settings.recoveryLeft !== null ? t('已開啟，剩 {n} 組復原碼', { n: settings.recoveryLeft }) : settings.unattended ? t('未開啟') : t('需先設定無人值守密碼'));
  showPasswords(s);
  showRoleList(s);
  showTrusted(s);
  showBlocked(s);
  showLog(s);
}

for (const e of entries) e.addEventListener('change', () => void api.setEntry(e.dataset.entry as Entry, e.value));
$('allow-prompt').addEventListener('change', (e) => void api.setAllowPrompt((e.target as HTMLInputElement).checked));
$('log-clear').addEventListener('click', () => void api.clearLog());
$('role-add').addEventListener('click', () => {
  adding = true;
  void api.saveRole(null, t('新權限組'));
});
$('role-name').addEventListener('change', (e) => void api.saveRole(chosen, (e.target as HTMLInputElement).value));
$('role-name').addEventListener('keydown', (e) => e.key === 'Enter' && (e.target as HTMLElement).blur());
$('role-remove').addEventListener('click', (e) => {
  const id = chosen;
  askTwice(e.target as HTMLElement, t('確定刪除？'), () => {
    (e.target as HTMLElement).textContent = t('刪除');
    void api.removeRole(id);
  });
});

const passwordDialog = $<HTMLDialogElement>('password-dialog');
const passwordValue = $<HTMLInputElement>('password-value');
/** null: a new one. */
let edited: PasswordView | null = null;

const reveal = (on: boolean) => {
  passwordValue.type = on ? 'text' : 'password';
  $('password-show').setAttribute('aria-pressed', String(on));
  setText('password-show', on ? t('隱藏') : t('顯示'));
};
function openPassword(p: PasswordView | null): void {
  if (!state) return;
  edited = p;
  setText('password-title', p ? t('編輯密碼') : t('新增密碼'));
  $<HTMLInputElement>('password-name').value = p ? passwordName(p) : '';
  passwordValue.value = '';
  passwordValue.placeholder = p ? t('不變更') : '';
  setText('password-note', p ? t('換新密碼後，用舊密碼信任的裝置要重新輸入') : t('至少 {n} 個字元', { n: 8 }));
  showRoles($<HTMLSelectElement>('password-role'), state.settings.roles, p?.role ?? state.settings.entries.unattended);
  setText('password-remove', t('移除'));
  $('password-remove').hidden = !p;
  message('password-msg', null, '');
  reveal(false);
  passwordDialog.showModal();
  (p ? passwordValue : $('password-name')).focus();
}
$('password-add').addEventListener('click', () => openPassword(null));
$('password-cancel').addEventListener('click', () => passwordDialog.close());
passwordDialog.addEventListener('close', () => (passwordValue.value = ''));
$('password-show').addEventListener('click', () => reveal(passwordValue.type === 'password'));
$('password-make').addEventListener('click', () => {
  passwordValue.value = strongPassword();
  reveal(true);
  passwordValue.select();
});
$('password-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const send = (e.target as HTMLElement).querySelector<HTMLButtonElement>('.btn.go')!;
  send.disabled = true;
  void api.savePassword(edited?.id ?? null, $<HTMLInputElement>('password-name').value, passwordValue.value, $<HTMLSelectElement>('password-role').value).then((error) => {
    send.disabled = false;
    message('password-msg', error, '');
    if (!error) passwordDialog.close();
  });
});
$('password-remove').addEventListener('click', (e) => askTwice(e.target as HTMLElement, t('確定移除？'), () => {
  if (edited) void api.removePassword(edited.id);
  passwordDialog.close();
}));

const dialog = $<HTMLDialogElement>('two-factor-dialog');
$('two-factor').addEventListener('click', async (e) => {
  if (state?.settings.recoveryLeft !== null) return askTwice(e.target as HTMLElement, t('確定關閉？'), () => void api.disableTwoFactor());
  const { qr, key } = await api.offerTwoFactor();
  $<HTMLImageElement>('two-factor-qr').src = qr;
  setText('two-factor-key', key);
  setText('two-factor-msg', '');
  $<HTMLInputElement>('two-factor-code').value = '';
  $('two-factor-form').hidden = false;
  $('recovery').hidden = true;
  dialog.showModal();
  $('two-factor-code').focus();
});
$('two-factor-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const codes = await api.confirmTwoFactor($<HTMLInputElement>('two-factor-code').value);
  message('two-factor-msg', codes ? null : t('驗證碼不正確（PD-208）'), '');
  if (!codes) return $<HTMLInputElement>('two-factor-code').select();
  $('recovery-codes').replaceChildren(...codes.map((c) => make('li', '', c)));
  $('two-factor-form').hidden = true;
  $('recovery').hidden = false;
});
$('two-factor-cancel').addEventListener('click', () => dialog.close());
$('recovery-done').addEventListener('click', () => dialog.close());
// Escape must not throw away codes that are shown only once.
dialog.addEventListener('cancel', (e) => !$('recovery').hidden && e.preventDefault());
dialog.addEventListener('close', () => {
  $<HTMLImageElement>('two-factor-qr').removeAttribute('src');
  setText('two-factor-key', '');
  $('recovery-codes').replaceChildren();
});
