import type { AppState, SessionView } from '../../shared/ipc.ts';
import { language, t } from '@jrydesk/i18n';
import { $, api, face, formatTime, icon, make, makeSwitches, setText, showRoles } from './dom.ts';

const ORIGIN = { 'one-time': t('一次性密碼'), unattended: t('無人值守密碼'), persistent: t('信任的裝置'), prompt: t('手動接受') };

interface Row { element: HTMLLIElement; show(s: SessionView, state: AppState): void; tick(): void }
/** Kept between updates, so that nothing jumps or loses the focus under someone's hand. */
const rows = new Map<string, Row>();
let chatOpen = false;
let chatKey = '';
let heard = 0;

function makeRow(id: string): Row {
  const element = make('li');
  const avatar = make('span', 'avatar');
  const who = make('div', 'who');
  const title = make('div');
  const name = make('strong');
  const recording = make('span', 'tag', t('錄影中'));
  const blackout = make('span', 'tag', t('黑屏中'));
  const meta = make('small');
  const acts = make('div', 'acts');
  const role = make('select');
  role.setAttribute('aria-label', t('權限組'));
  const chat = make('button', 'tool');
  chat.title = t('聊天');
  chat.setAttribute('aria-label', t('聊天'));
  chat.append(icon('chat'));
  const more = make('button', 'tool');
  more.title = t('權限');
  more.setAttribute('aria-label', t('權限'));
  more.setAttribute('aria-expanded', 'false');
  more.append(icon('shield'));
  const stop = make('button', 'btn stop', t('中斷'));
  const switches = make('div', 'switches');
  switches.hidden = true;
  const showPerms = makeSwitches(switches, (k, on) => api.setSessionPermission(id, k, on));
  title.append(name, recording, blackout);
  who.append(title, meta);
  acts.append(chat, more, role, stop);
  element.append(avatar, who, acts, switches);
  stop.addEventListener('click', () => void api.disconnect(id));
  role.addEventListener('change', () => role.value && void api.setSessionRole(id, role.value));
  chat.addEventListener('click', () => openChat(!chatOpen));
  more.addEventListener('click', () => {
    switches.hidden = !switches.hidden;
    more.setAttribute('aria-expanded', String(!switches.hidden));
  });
  let last: SessionView | null = null;
  const tick = () => {
    if (last) meta.textContent = last.connected ? [formatTime(Date.now() - last.startedAt), ORIGIN[last.origin], last.video, last.endsAt === null ? '' : t('剩 {time}', { time: formatTime(last.endsAt - Date.now()) })].filter(Boolean).join(' · ') : t('連線中…');
  };
  return {
    element, tick,
    show(s, { settings }) {
      last = s;
      name.textContent = s.name;
      name.title = `${s.name}（${s.ip}）`;
      face(avatar, s.picture, s.name.trim());
      stop.setAttribute('aria-label', t('中斷「{name}」', { name: s.name }));
      recording.hidden = !s.recording;
      blackout.hidden = s.blackout === 'off';
      const custom = s.changed || !settings.roles.some((r) => r.id === s.role);
      showRoles(role, settings.roles, custom ? '' : s.role, custom ? t('自訂') : null);
      showPerms(s.permissions);
      tick();
    },
  };
}

function openChat(on: boolean): void {
  chatOpen = on;
  $('chat').hidden = !on;
  if (on) $('chat-text').focus();
}

export function showPeople(s: AppState): void {
  $('sessions').hidden = s.sessions.length === 0;
  $('disconnect-all').hidden = s.sessions.length < 2;
  setText('sessions-count', s.sessions.length > 1 ? t('{n} 人正在連線', { n: s.sessions.length }) : t('正在連線'));
  for (const [id, row] of rows) {
    if (s.sessions.some((p) => p.id === id)) continue;
    row.element.remove();
    rows.delete(id);
  }
  for (const p of s.sessions) {
    let row = rows.get(p.id);
    if (!row) {
      rows.set(p.id, (row = makeRow(p.id)));
      $('people').append(row.element);
    }
    row.show(p, s);
  }
  showChat(s);
}
export const tickPeople = () => rows.forEach((r) => r.tick());

function showChat(s: AppState): void {
  $<HTMLInputElement>('chat-text').disabled = !s.sessions.some((p) => p.connected);
  const theirs = s.chat.filter((m) => m.from === 'peer');
  const group = new Set([...s.sessions.map((p) => p.name), ...theirs.map((m) => m.name)]).size > 1;
  const key = JSON.stringify([group, s.chat]);
  if (key === chatKey) return;
  chatKey = key;
  const at = theirs.at(-1)?.at ?? 0;
  if (at > heard) {
    heard = at;
    chatOpen = true;
    $('chat').hidden = false;
  }
  const log = $('chat-log');
  log.replaceChildren(...s.chat.map((m) => {
    const el = make('div', m.from);
    if (group && m.from === 'peer') el.append(make('small', '', m.name));
    el.append(m.text);
    el.title = new Date(m.at).toLocaleTimeString(language());
    return el;
  }));
  log.scrollTop = log.scrollHeight;
}

$('disconnect-all').addEventListener('click', () => void api.disconnect());
$('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('chat-text');
  if (input.value.trim()) void api.sendChat(input.value);
  input.value = '';
});
