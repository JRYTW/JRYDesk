import { t } from '@jrydesk/i18n';
import { Component, useCallback, useEffect, useState, type ReactNode } from 'react';
import { useApp } from '../app.ts';
import type { SessionState } from '../session/controller.ts';
import { failureText } from '../session/failures.ts';
import type { BetterWay } from '../lib/env.ts';
import { AccountLayer, UnlockLayer } from './AccountSheet.tsx';
import { Better } from './Better.tsx';
import { Connect } from './Connect.tsx';
import { Home } from './Home.tsx';
import { Btn, Cut, Scene } from './paper.tsx';
import { Remote } from './Remote.tsx';
import { Toasts } from './Toasts.tsx';

/** Long enough to see that the sun is up. */
const SUNRISE_MS = 700;
const FADE_MS = 420;

/**
 * The remote screen starts behind the light box, which leaves once there is a picture to see.
 * `box` says what to show in front: the light box, the light box fading away, or nothing.
 */
export function useArrival(state: SessionState): { inside: boolean; box: 'shown' | 'leaving' | 'gone'; onPicture(): void } {
  const inside = state.phase === 'connected' || state.phase === 'reconnecting';
  const [picture, setPicture] = useState(false);
  const [box, setBox] = useState<'shown' | 'leaving' | 'gone'>('shown');
  useEffect(() => {
    if (inside) return;
    setPicture(false);
    setBox('shown');
  }, [inside]);
  useEffect(() => {
    if (!inside || !picture) return;
    const leave = setTimeout(() => setBox('leaving'), SUNRISE_MS);
    const gone = setTimeout(() => setBox('gone'), SUNRISE_MS + FADE_MS);
    return () => {
      clearTimeout(leave);
      clearTimeout(gone);
    };
  }, [inside, picture]);
  return { inside, box: inside ? box : 'shown', onPicture: useCallback(() => setPicture(true), []) };
}

export function Unsupported() {
  const { title, hint } = failureText('webrtc-unsupported');
  return <Notice title={title} text={hint} />;
}

/** A page with nothing but a message, at night. */
export function Notice({ title, text, action }: { title: string; text: string; action?: ReactNode }) {
  return (
    <main className="connect">
      <Scene night level={0} />
      <section className="ticket sheeted">
        <Cut round={18} />
        <h1>{title}</h1>
        <p className="muted">{text}</p>
        {action}
      </section>
    </main>
  );
}

export function App({ unsupported, better, onStay }: { unsupported: boolean; better: BetterWay | null; onStay(): void }) {
  const { session, state, account } = useApp();
  const { inside, box, onPicture } = useArrival(state);
  const [offered, setOffered] = useState(better !== null);
  if (unsupported) return <Unsupported />;
  return (
    <>
      {state.phase === 'idle' && <Home />}
      {inside && <Remote arrived={box !== 'shown'} onPicture={onPicture} />}
      {state.phase !== 'idle' && box !== 'gone' && (
        <Connect
          covered leaving={box === 'leaving'}
          back={state.phase === 'ended' ? t('回首頁') : t('取消')}
          onBack={() => session.disconnect()}
          trust={t('記住登入')}
        />
      )}
      {account && <AccountLayer account={account} />}
      {account && !inside && <UnlockLayer account={account} />}
      {better && offered && (
        <Better
          way={better}
          onStay={() => {
            setOffered(false);
            onStay();
          }}
        />
      )}
      <Toasts />
    </>
  );
}

/** A blank page would leave the user with no way out of a running session. */
export class CrashGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Notice
        title={t('畫面發生錯誤')}
        text={t('請重新載入（PD-811）')}
        action={
          <Btn kind="main" className="wide" onClick={() => location.reload()}>
            {t('重新載入')}
          </Btn>
        }
      />
    );
  }
}
