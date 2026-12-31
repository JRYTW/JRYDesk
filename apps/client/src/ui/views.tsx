import { t } from '@jrydesk/i18n';
import type { QualityPreset, SystemAction } from '@jrydesk/protocol';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useApp } from '../app.ts';
import { dateText } from '../lib/text.ts';
import type { LinkStats } from '../session/stats.ts';
import { radioKeys } from './controls.tsx';
import { useCountdown } from './hooks.ts';
import { Icon } from './icons.tsx';
import { Btn, Cut } from './paper.tsx';
import { PeopleList, StatusChoice } from './tools.tsx';

// Pages of the panel on the phone, and popovers of the toolbar on Windows.

const qualities = (): Record<QualityPreset, [string, string]> => ({
  auto: [t('自動'), t('依網路調整')],
  smooth: [t('流暢'), t('反應最快')],
  balanced: [t('平衡'), t('適合大部分情況')],
  sharp: [t('清晰'), t('文字最清楚')],
});
export const qualityName = (q: QualityPreset): string => qualities()[q][0];

export function Choices({ label, items, value, onPick }: { label: string; items: { id: string; label: string; note: string }[]; value: string; onPick(id: string): void }) {
  return (
    <div className="choices" role="radiogroup" aria-label={label} onKeyDown={radioKeys}>
      {items.map((i, at) => (
        <button key={i.id} role="radio" aria-checked={i.id === value} tabIndex={i.id === value || (at === 0 && !items.some((x) => x.id === value)) ? 0 : -1} className="choice" onClick={() => onPick(i.id)}>
          <span>
            <strong>{i.label}</strong>
            {i.note && <small>{i.note}</small>}
          </span>
          {i.id === value && <Icon name="check" />}
        </button>
      ))}
    </div>
  );
}

/** `keys`: the shortcuts work here. */
export function DisplayView({ keys = false }: { keys?: boolean }) {
  const { session, state } = useApp();
  return (
    <Choices
      label={t('螢幕')}
      items={state.displays.map((d, i) => ({ id: d.id, label: d.name || t('螢幕 {n}', { n: i + 1 }), note: `${d.width} × ${d.height}${d.primary ? ` · ${t('主螢幕')}` : ''}${keys && state.displays.length > 1 && i < 9 ? ` · Ctrl+Alt+${i + 1}` : ''}` }))}
      value={state.activeDisplayId}
      onPick={(id) => session.setDisplay(id)}
    />
  );
}

export function QualityView() {
  const { session, state } = useApp();
  return (
    <Choices
      label={t('畫質')}
      items={Object.entries(qualities()).filter(([id]) => id !== 'auto' || state.features.has('auto')).map(([id, [label, note]]) => ({ id, label, note }))}
      value={state.quality}
      onPick={(q) => session.setQuality(q as QualityPreset)}
    />
  );
}

const shortcuts = (): [string, string, string[]][] => [
  [t('開始功能表'), 'Win', ['MetaLeft']],
  [t('切換視窗'), 'Alt+Tab', ['AltLeft', 'Tab']],
  [t('顯示桌面'), 'Win+D', ['MetaLeft', 'KeyD']],
  [t('檔案總管'), 'Win+E', ['MetaLeft', 'KeyE']],
  [t('工作管理員'), 'Ctrl+Shift+Esc', ['ControlLeft', 'ShiftLeft', 'Escape']],
  [t('關閉視窗'), 'Alt+F4', ['AltLeft', 'F4']],
  [t('截圖'), t('存到「圖片」'), ['MetaLeft', 'PrintScreen']],
  [t('工作檢視'), 'Win+Tab', ['MetaLeft', 'Tab']],
];
const editingKeys = (): [string, string, string[]][] => [
  [t('複製'), 'Ctrl+C', ['ControlLeft', 'KeyC']],
  [t('貼上'), 'Ctrl+V', ['ControlLeft', 'KeyV']],
  [t('剪下'), 'Ctrl+X', ['ControlLeft', 'KeyX']],
  [t('復原'), 'Ctrl+Z', ['ControlLeft', 'KeyZ']],
  [t('全選'), 'Ctrl+A', ['ControlLeft', 'KeyA']],
];
type Power = Exclude<SystemAction, 'sas'>;
const powers = (): Record<Power, string> => ({ lock: t('鎖定'), sleep: t('睡眠'), restart: t('重新啟動'), shutdown: t('關機') });
/** What follows depends on what the PC can do without anyone in front of it. */
function powerNote(action: Power, service: boolean, wake: boolean): string[] {
  const back = wake ? t('之後可從清單喚醒。') : t('之後無法從遠端開機。');
  if (action === 'lock') return [service ? t('鎖定後可以從這裡解鎖。') : t('鎖定後要在電腦前解鎖。')];
  if (action === 'sleep') return [t('連線會中斷。'), back];
  if (action === 'shutdown') return [t('未儲存的內容會遺失。'), back];
  return [t('未儲存的內容會遺失。'), ...(service ? [] : [t('重新開機後要有人登入才能連線。')])];
}

/** Key combinations that cannot be typed here, and the power of the PC. */
export function ActionsView({ onDone, editing }: { onDone(): void; editing: boolean }) {
  const { session, state } = useApp();
  const [ask, setAsk] = useState<Power | null>(null);
  const { permissions, features, desk } = state;
  const sas = features.has('sas');
  const confirm = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ask) confirm.current?.focus();
  }, [ask]);
  if (ask) {
    const name = powers()[ask];
    return (
      <div className="stack" ref={confirm} tabIndex={-1} role="alertdialog" aria-label={t('要將電腦{name}嗎？', { name })}>
        <strong>{t('要將電腦{name}嗎？', { name })}</strong>
        <div className="muted">
          {powerNote(ask, sas || desk.service, session.canWake).map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
        <div className="pair">
          <Btn onClick={() => setAsk(null)}>{t('取消')}</Btn>
          <Btn
            kind="stop"
            onClick={() => {
              session.system(ask);
              onDone();
            }}
          >
            {name}
          </Btn>
        </div>
      </div>
    );
  }
  return (
    <div className="stack">
      <div className="shortcuts">
        {sas && (
          <button
            className="shortcut"
            disabled={!permissions.input}
            onClick={() => {
              session.system('sas');
              onDone();
            }}
          >
            <strong>Ctrl+Alt+Del</strong>
            <small>{t('Windows 安全性選項')}</small>
          </button>
        )}
        {[...(editing ? editingKeys() : []), ...shortcuts()].map(([label, keys, codes]) => (
          <button
            key={label}
            className="shortcut"
            disabled={!permissions.input}
            onClick={() => {
              session.input.combo(codes);
              onDone();
            }}
          >
            <strong>{label}</strong>
            <small>{keys}</small>
          </button>
        ))}
      </div>
      <div className="power">
        {(Object.entries(powers()) as [Power, string][]).map(([a, name]) => (
          <Btn key={a} disabled={!permissions.system} onClick={() => setAsk(a)}>
            {name}
          </Btn>
        ))}
      </div>
    </div>
  );
}

export function ChatView() {
  const { session, state } = useApp();
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    session.setChatOpen(true);
    return () => session.setChatOpen(false);
  }, [session]);
  useEffect(() => {
    // Braces matter: newer browsers return a Promise here, which React would take for a cleanup function.
    end.current?.scrollIntoView({ block: 'end' });
  }, [state.chat.length]);
  return (
    <div className="chat">
      <div className="messages" role="log" aria-label={t('訊息')} tabIndex={0}>
        {state.chat.length === 0 && <p className="muted empty">{t('還沒有訊息')}</p>}
        {state.chat.map((m) => (
          <p key={m.id} className={m.mine ? 'msg mine' : 'msg'}>
            {m.text}
            <time>{dateText(m.at, { hour: '2-digit', minute: '2-digit' })}</time>
          </p>
        ))}
        <div ref={end} />
      </div>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (session.sendChat(text)) setText('');
        }}
      >
        <input value={text} maxLength={2000} placeholder={t('輸入訊息')} aria-label={t('訊息')} enterKeyHint="send" autoComplete="off" onChange={(e) => setText(e.target.value)} />
        <Btn kind="go" className="square" type="submit" aria-label={t('送出')} disabled={!text.trim()}>
          <Icon name="send" />
        </Btn>
      </form>
    </div>
  );
}

export function useStats(): LinkStats | null {
  const { session } = useApp();
  const [s, setS] = useState<LinkStats | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => void session.readStats().then((v) => live && setS(v));
    read();
    const t = setInterval(read, 1000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [session]);
  return s;
}

export function StatsView() {
  const { state } = useApp();
  const s = useStats();
  const rtt = s?.rttMs ?? state.rttMs;
  const left = useCountdown(state.endsAt ?? 0);
  const rows: [string, ReactNode][] = [
    [t('延遲'), rtt === null ? '–' : `${Math.max(1, Math.round(rtt))} ms`],
    [t('畫面更新'), s?.fps == null ? '–' : `${Math.round(s.fps)} fps`],
    [t('資料速率'), s?.kbps == null ? '–' : rateText(s.kbps)],
    [t('解析度'), s?.width ? `${s.width} × ${s.height}` : '–'],
    [t('編碼'), s?.codec ?? '–'],
    [t('路徑'), s?.relayed == null ? '–' : s.relayed ? t('經由中繼伺服器') : s.lan ? t('區域網路') : t('網際網路（直接）')],
    ...(s?.hardware == null ? [] : [[t('解碼'), s.hardware ? t('硬體') : t('軟體')] as [string, ReactNode]]),
    [t('登入方式'), state.verified ? t('密碼') : t('手動接受')],
    ...(state.endsAt === null ? [] : [[t('剩餘時間'), clock(left)] as [string, ReactNode]]),
  ];
  return (
    <div className="stack">
      <PeopleList />
      <dl className="stats">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <StatusChoice />
    </div>
  );
}

export const rateText = (kbps: number): string => (kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${Math.round(kbps)} kbps`);
const clock = (s: number): string => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export type Quality = 'good' | 'fair' | 'poor';
export function linkQuality(rttMs: number | null, unstable: boolean): Quality {
  if (unstable || (rttMs ?? 0) > 220) return 'poor';
  return (rttMs ?? 0) > 90 ? 'fair' : 'good';
}
export const qualityText = (q: Quality): string => ({ good: t('良好'), fair: t('普通'), poor: t('不穩') })[q];

/** While the connection is being restored: the sun has set over the computer, and the moon is on its way. */
export function Reconnecting({ children }: { children?: ReactNode }) {
  const { session, state } = useApp();
  const box = useRef<HTMLDivElement>(null);
  // The keys go nowhere now, so they may as well reach the two buttons.
  useEffect(() => box.current?.focus(), []);
  const title = state.handoff ? t('正在切換到你的桌面') : t('正在重新連線');
  return (
    <div className="overlay" role="alertdialog" aria-modal="true" aria-label={title} aria-live="assertive" tabIndex={-1} ref={box}>
      <div className="lost sheeted stand">
        <Cut round={18} />
        {children}
        <h2>{title}</h2>
        {!state.handoff && <p className="muted">PD-406</p>}
        <div className="pair">
          <Btn onClick={() => session.disconnect()}>{t('結束連線')}</Btn>
          <Btn kind="main" onClick={() => session.retryNow()}>
            {t('立即重試')}
          </Btn>
        </div>
      </div>
    </div>
  );
}
