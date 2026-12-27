import { t } from '@jrydesk/i18n';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app.ts';
import type { SessionState } from '../session/controller.ts';
import { Icon } from './icons.tsx';
import { useCountdown } from './hooks.ts';
import { Btn, Cut } from './paper.tsx';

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
