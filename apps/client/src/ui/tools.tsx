import { t } from '@jrydesk/i18n';
import { useEffect, useRef, useState } from 'react';
import type { NavKey } from '@jrydesk/protocol';
import { useApp } from '../app.ts';
import type { SessionState } from '../session/controller.ts';
import { Icon, type IconName } from './icons.tsx';
import { useCountdown } from './hooks.ts';
import { Btn, Cut } from './paper.tsx';
import { Check } from './controls.tsx';
import { linkQuality, rateText, useStats } from './views.tsx';

// Tools that exist only when both sides have them. Shared by the phone and the controller window.

/** What the people in front of the PC will see, before it happens. */
export function PrivacyView({ onDone }: { onDone(): void }) {
  const { session, state } = useApp();
  const { privacy } = state;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div className="stack" ref={ref} tabIndex={-1}>
      <strong>{privacy ? t('電腦的螢幕現在是黑的') : t('要讓電腦的螢幕變黑嗎？')}</strong>
      <p className="muted">
        {t('電腦前的人看不到畫面，滑鼠和鍵盤也會暫停。')}
      </p>
      <p className="muted">{t('按住 Esc 3 秒可結束。')}</p>
      <Btn
        kind={privacy ? 'main' : 'go'}
        className="wide"
        disabled={!state.permissions.privacy}
        onClick={() => {
          session.setPrivacy(!privacy);
          onDone();
        }}
      >
        {privacy ? t('恢復螢幕') : t('開啟黑屏')}
      </Btn>
    </div>
  );
}

const navKeys = (): [NavKey, IconName, string][] => [
  ['back', 'back', t('返回')], ['home', 'home', t('主畫面')], ['recents', 'recents', t('最近使用')], ['notifications', 'bell', t('通知')], ['lock', 'lock', t('鎖定')],
];
/** Three in a row, as on the remote control that lies in front of a television. */
const padKeys = (): [NavKey, IconName, string][] => [
  ['lock', 'power', t('關閉螢幕')], ['up', 'up', t('上')], ['mute', 'mute', t('靜音')],
  ['left', 'back', t('左')], ['ok', 'ring', t('確定')], ['right', 'back', t('右')],
  ['back', 'undo', t('返回')], ['down', 'down', t('下')], ['home', 'home', t('主畫面')],
  ['volume-down', 'quieter', t('降低音量')], ['play', 'play', t('播放或暫停')], ['volume-up', 'louder', t('提高音量')],
];
/** These go on for as long as they are held. */
const HELD: ReadonlySet<NavKey> = new Set(['up', 'down', 'left', 'right', 'volume-up', 'volume-down']);

function TvPad() {
  const { session, state } = useApp();
  const timer = useRef(0);
  const stop = () => clearTimeout(timer.current);
  useEffect(() => stop, []);
  const press = (key: NavKey, next: number) => {
    session.nav(key);
    if (HELD.has(key)) timer.current = window.setTimeout(() => press(key, 110), next);
  };
  return (
    <div className="tv-pad" role="group" aria-label={t('遙控器')}>
      {padKeys().map(([key, icon, label]) => (
        <button
          key={key} data-key={key} title={label} aria-label={label} disabled={!state.permissions.input}
          onMouseDown={(e) => e.preventDefault()} onContextMenu={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            stop();
            e.currentTarget.setPointerCapture(e.pointerId);
            press(key, 450);
          }}
          onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}
          // Without a pointer: from the keyboard or a screen reader.
          onClick={(e) => e.detail === 0 && session.nav(key)}
        >
          <Icon name={icon} />
        </button>
      ))}
    </div>
  );
}

/** The keys of the phone on the other side, or of a television. `most`: only the first ones. */
export function NavKeys({ className, most = 5 }: { className: string; most?: number }) {
  const { session, state } = useApp();
  const tv = state.features.has('tv');
  const [pad, setPad] = useState(false);
  return (
    <div className={className} role="group" aria-label={tv ? t('遙控器') : t('手機按鍵')}>
      {navKeys().slice(0, tv ? 2 : most).map(([key, icon, label]) => (
        <button key={key} title={label} aria-label={label} disabled={!state.permissions.input} onMouseDown={(e) => e.preventDefault()} onClick={() => session.nav(key)}>
          <Icon name={icon} />
        </button>
      ))}
      {tv && (
        <button title={t('遙控器')} aria-label={t('遙控器')} aria-expanded={pad} onMouseDown={(e) => e.preventDefault()} onClick={() => setPad(!pad)}>
          <Icon name="remote" />
        </button>
      )}
      {tv && pad && <TvPad />}
    </div>
  );
}

/** Name of the reason why drawing is not possible now, or null. */
export const drawingBlocked = (s: SessionState): string | null =>
  !s.permissions.draw ? t('電腦沒有開放白板') : s.desk.where !== 'user' ? t('這個畫面不能畫白板') : null;

export function useElapsed(since: number | undefined): string {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (since === undefined) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  const s = since === undefined ? 0 : Math.max(0, Math.floor((now - since) / 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  return `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

const SOON_S = 5 * 60;
/** Minutes until the computer ends the connection, once they are few. */
export function useTimeLeft(): number | null {
  const { state } = useApp();
  const left = useCountdown(state.endsAt ?? 0);
  return state.endsAt !== null && state.phase === 'connected' && left > 0 && left <= SOON_S ? Math.ceil(left / 60) : null;
}

/** What is going on at this moment, in the corner of the picture. `bare`: the handle in full screen says some of it. */
export function Chips({ bare = false }: { bare?: boolean }) {
  const { session, state } = useApp();
  const time = useElapsed(state.recording?.since);
  const others = state.people.filter((p) => p.id !== state.you);
  return (
    <div className="chips">
      <LinkPill />
      {state.recording && !bare && (
        <button className="chip rec" onMouseDown={(e) => e.preventDefault()} aria-label={t('正在錄影，{time}。按一下停止', { time })} onClick={() => void session.stopRecording()}>
          <i />
          <span className="digits">{time}</span>
          {t('停止')}
        </button>
      )}
      {state.unstable && !bare && state.phase === 'connected' && <span className="chip">{t('網路不穩')}</span>}
      {!state.permissions.input && <span className="chip">{t('僅供觀看')}</span>}
      {state.privacy && <span className="chip">{t('電腦已黑屏')}</span>}
      {others.length > 0 && <span className="chip">{t('{n} 人連線', { n: others.length + 1 })}</span>}
      {others.some((p) => p.recording) && <span className="chip">{t('有人在錄影')}</span>}
    </div>
  );
}

/** Delay, pictures and route all the time, where they are in nobody's way. */
function LinkPill() {
  const { state, prefs } = useApp();
  return prefs.showStatus && state.phase === 'connected' ? <LinkNow /> : null;
}
function LinkNow() {
  const { state } = useApp();
  const s = useStats();
  const rtt = s?.rttMs ?? state.rttMs;
  return (
    <div className={`chip link ${linkQuality(rtt, state.unstable)}`} aria-hidden="true">
      <span>{rtt === null ? '–' : Math.max(1, Math.round(rtt))} ms</span>
      <span>{s?.fps == null ? '–' : Math.round(s.fps)} fps</span>
      <span>{s?.kbps == null ? '–' : rateText(s.kbps)}</span>
      {s?.relayed != null && <span>{s.relayed ? t('中繼') : s.lan ? t('內網') : t('直連')}</span>}
    </div>
  );
}
export function StatusChoice() {
  const { prefs, storage } = useApp();
  return <Check label={t('常駐顯示連線狀態')} checked={prefs.showStatus} onChange={(showStatus) => storage.setPrefs({ showStatus })} />;
}

const placeName = (where: 'lock' | 'login' | 'secure'): string => ({ lock: t('電腦已鎖定'), login: t('還沒有人登入 Windows'), secure: t('Windows 正在顯示安全畫面') })[where];

/** Lock screen, sign-in and permission prompts: what can be done here, or why nothing can. */
export function DeskHint() {
  const { session, state } = useApp();
  const { where, service } = state.desk;
  if (where === 'user' || state.phase !== 'connected') return null;
  const sas = service && state.features.has('sas') && state.permissions.input && where !== 'secure';
  return (
    <div className="desk-hint sheeted" role="status">
      <Cut round={12} />
      <Icon name="shield" />
      <span>
        <strong>{placeName(where)}</strong>
        <small>
          {!service ? t('電腦未啟用「控制鎖定與登入畫面」（PD-714）')
          : where === 'secure' ? t('可以從這裡操作。')
          : sas ? t('需要時按 Ctrl+Alt+Del') : t('可以從這裡登入')}
        </small>
      </span>
      {sas && (
        <button className="link" onMouseDown={(e) => e.preventDefault()} onClick={() => session.system('sas')}>
          Ctrl+Alt+Del
        </button>
      )}
    </div>
  );
}

export function PeopleList() {
  const { state } = useApp();
  if (state.people.length < 2) return null;
  return (
    <section>
      <h3>{t('連線的人')}</h3>
      <ul className="people">
        {state.people.map((p) => (
          <li key={p.id}>
            <span>
              {p.name}
              {p.id === state.you && t('（你）')}
            </span>
            <small className="muted">{[p.input ? t('可以操作') : t('僅供觀看'), ...(p.recording ? [t('錄影中')] : [])].join(' · ')}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}
