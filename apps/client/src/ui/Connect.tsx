import { t } from '@jrydesk/i18n';
import { formatHostId, normalizeCode } from '@jrydesk/protocol';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app.ts';
import type { Phase } from '../session/controller.ts';
import { failureText, type FailureCode } from '../session/failures.ts';
import { useCountdown } from './hooks.ts';
import { Icon } from './icons.tsx';
import { Btn, Cut, Scene } from './paper.tsx';

const busy = (phase: Phase): string | undefined => ({
  connecting: t('正在連線…'),
  verifying: t('正在驗證身分…'),
  waking: t('正在喚醒電腦…'),
  starting: t('正在取得畫面…'),
  connected: t('連上了'),
} as Partial<Record<Phase, string>>)[phase];
/** How far the moon has risen. The sun comes up only when the connection stands. */
const LEVEL: Partial<Record<Phase, number>> = { waking: 0.1, connecting: 0.2, auth: 0.42, code: 0.5, verifying: 0.55, pending: 0.6, starting: 0.78, connected: 1 };

/** The PC does not answer, so it may be asleep. */
const WAKEABLE: ReadonlySet<FailureCode> = new Set<FailureCode>(['signal:host-offline', 'no-response', 'end:host-left', 'end:timeout', 'connection-lost', 'wake-failed']);

export interface ConnectProps {
  /** The picture has arrived: fades away and gives way to it. */
  leaving?: boolean;
  back: string;
  onBack(): void;
  trust: string;
}

/** Everything between choosing a computer and seeing its screen. The light box is the progress bar. */
export function Connect({ leaving = false, back, onBack, trust }: ConnectProps) {
  const { session, storage, state } = useApp();
  const { phase, error } = state;
  const timeIsUp = error === 'bye:time-limit' || error === 'bye:guest-limit';
  const cover = storage.cover(state.hostId);
  return (
    <main className={`connect${leaving ? ' leaving' : ''}${phase === 'connected' ? ' arrived' : ''}`}>
      {cover ? (
        <div className="backdrop" aria-hidden="true">
          <img src={`data:image/jpeg;base64,${cover}`} alt="" />
        </div>
      ) : (
        <Scene hostId={state.hostId} night={phase !== 'connected'} level={LEVEL[phase] ?? 0} travel={20} />
      )}
      <Btn className="connect-back" onClick={onBack}>
        <Icon name="back" />
        {back}
      </Btn>
      <section className="ticket sheeted stand">
        <Cut round={18} />
        <h1>{state.hostName || t('Windows 電腦')}</h1>
        <p className="ticket-id cutout digits">{formatHostId(state.hostId)}</p>
        {phase === 'auth' && <PasswordForm trust={trust} />}
        {phase === 'code' && <CodeForm />}
        {busy(phase) && (
          <p className="busy" role="status">
            {phase === 'connected' ? <Icon name="check" /> : <Waiting />}
            {busy(phase)}
          </p>
        )}
        {phase === 'waking' && <WakeNote />}
        {phase === 'pending' && (
          <div role="status">
            <p className="busy">
              <Waiting />
              {t('等待對方接受')}
            </p>
          </div>
        )}
        {phase === 'ended' && error && (
          <div className="stack" role="alert">
            <div className={`notice ${timeIsUp ? 'plain' : 'bad'}`}>
              <strong>{failureText(error).title}</strong>
              <span>{failureText(error).hint}</span>
            </div>
            {session.canWake && WAKEABLE.has(error) && (
              <Btn kind="main" className="wide" onClick={() => session.wake(state.hostId)}>
                <Icon name="power" />
                {error === 'wake-failed' ? t('再喚醒一次') : t('喚醒這台電腦')}
              </Btn>
            )}
            <Btn kind={session.canWake && WAKEABLE.has(error) ? 'plain' : 'main'} className="wide" onClick={() => session.retry()}>
              {t('重新連線')}
            </Btn>
            {timeIsUp && session.openPlan && (
              <Btn className="wide" onClick={session.openPlan}>
                {t('登入或輸入授權碼')}
              </Btn>
            )}
          </div>
        )}
      </section>
    </main>
  );
}

export const Waiting = () => (
  <span className="waiting" aria-hidden="true">
    <i />
    <i />
    <i />
  </span>
);

function WakeNote() {
  const { state } = useApp();
  const left = useCountdown(state.wakeUntil);
  return <p className="muted small">{t('{n} 秒', { n: left })}</p>;
}

/** Second step of the login. The PC has proved by now that it knows the password. */
function CodeForm() {
  const { session, state } = useApp();
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), [recovery]);
  const change = (value: string) => {
    setCode(value);
    // The fields of six digits that people know send themselves.
    if (!recovery && /^\d{6}$/.test(normalizeCode(value))) session.submitCode(value);
  };
  return (
    <form
      className="stack login"
      onSubmit={(e) => {
        e.preventDefault();
        if (normalizeCode(code)) session.submitCode(code);
        else field.current?.focus();
      }}
    >
      {state.error && (
        <div className="notice bad" role="alert">
          <strong>{failureText(state.error).title}</strong>
          <span>{failureText(state.error).hint}</span>
        </div>
      )}
      <div className="field">
        <label htmlFor="code">{recovery ? t('復原碼') : t('兩步驟驗證碼')}</label>
        <input
          id="code"
          key={String(recovery)}
          ref={field}
          className="code"
          value={code}
          onChange={(e) => change(e.target.value)}
          inputMode={recovery ? 'text' : 'numeric'}
          autoComplete={recovery ? 'off' : 'one-time-code'}
          autoCapitalize={recovery ? 'characters' : 'none'}
          autoCorrect="off"
          spellCheck={false}
          maxLength={20}
          enterKeyHint="go"
          placeholder={recovery ? 'XXXX-XXXX' : t('6 位數字')}
        />
      </div>
      <Btn kind="main" className="wide" type="submit">
        {t('繼續')}
      </Btn>
      <button
        type="button"
        className="link"
        onClick={() => {
          setRecovery(!recovery);
          setCode('');
        }}
      >
        {recovery ? t('改用驗證器 App') : t('使用復原碼')}
      </button>
    </form>
  );
}

function PasswordForm({ trust: label }: { trust: string }) {
  const { session, storage, state } = useApp();
  const [password, setPassword] = useState('');
  const [trust, setTrust] = useState(false);
  const [show, setShow] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const wait = useCountdown(state.lockedUntil);
  const promptWait = useCountdown(state.promptBlockedUntil);
  const { error } = state;
  // A locked host refuses tokens as well, but they are still good afterwards.
  const remembered = (['resume', 'trusted'] as const).some((k) => storage.token(k, state.hostId) !== null);
  const byPassword = state.methods.includes('password');
  const byPrompt = state.methods.includes('prompt');
  useEffect(() => {
    // On a phone the keyboard would jump up and hide the picture.
    if (matchMedia('(pointer: fine)').matches) field.current?.focus();
    if (error === 'auth:wrong-credentials') field.current?.select();
  }, [error]);

  return (
    <form
      className="stack login"
      onSubmit={(e) => {
        e.preventDefault();
        if (!password) return field.current?.focus();
        session.submitPassword(password, trust);
      }}
    >
      {error && (
        <div className="notice bad" role="alert">
          <strong>{failureText(error).title}</strong>
          <span>{error === 'auth:locked' ? (wait > 0 ? t('{time}後再試（{code}）', { time: clock(wait), code: failureText(error).hint }) : t('可以再試一次')) : failureText(error).hint}</span>
        </div>
      )}
      {byPassword && (
        <>
          <div className="field">
            <label htmlFor="password">{t('密碼')}</label>
            <div className="with-button">
              <input
                id="password"
                ref={field}
                type={show ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={256}
                enterKeyHint="go"
                placeholder={t('一次性密碼或無人值守密碼')}
              />
              <button type="button" className="icon-btn" aria-label={show ? t('隱藏密碼') : t('顯示密碼')} title={show ? t('隱藏密碼') : t('顯示密碼')} onClick={() => setShow(!show)}>
                <Icon name={show ? 'eyeOff' : 'eye'} />
              </button>
            </div>
          </div>
          <label className="check">
            <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} />
            <span>
              {label}
              <small>{t('需要無人值守密碼')}</small>
            </span>
          </label>
          <Btn kind="main" className="wide" type="submit" disabled={wait > 0}>
            {wait > 0 ? t('{time}後可再試', { time: clock(wait) }) : t('連線')}
          </Btn>
        </>
      )}
      {remembered && error === 'auth:locked' && (
        <Btn className="wide" disabled={wait > 0} onClick={() => session.retry()}>
          {t('使用先前的登入')}
        </Btn>
      )}
      {byPrompt && (
        <Btn kind={byPassword ? 'plain' : 'main'} className="wide" disabled={promptWait > 0} onClick={() => session.requestAccept()}>
          {promptWait > 0 ? t('{time}後可再請求', { time: clock(promptWait) }) : t('請對方接受')}
        </Btn>
      )}
      {!byPassword && !byPrompt && <p className="muted">{t('這台電腦不接受新的連線（PD-205）')}</p>}
    </form>
  );
}

const clock = (s: number) => (s >= 60 ? t('{m} 分 {s} 秒', { m: Math.floor(s / 60), s: String(s % 60).padStart(2, '0') }) : t('{n} 秒', { n: s }));
