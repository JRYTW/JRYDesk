import { t } from '@jrydesk/i18n';
import { useEffect, useRef } from 'react';
import { useApp } from '../app.ts';
import { Unsupported, useArrival } from '../ui/App.tsx';
import { Connect } from '../ui/Connect.tsx';
import { Toasts } from '../ui/Toasts.tsx';
import type { DeskBridge } from './bridge.ts';
import { ClipboardLink } from './clipboard.ts';
import { RemoteDesk } from './RemoteDesk.tsx';

export function DeskApp({ bridge }: { bridge: DeskBridge }) {
  const { state } = useApp();
  const { phase, hostName, hostId } = state;
  const { inside, box, onPicture } = useArrival(state);
  useBridge(bridge);

  useEffect(() => {
    const name = hostName || t('Windows 電腦');
    void bridge.setTitle(phase === 'connected' ? `${name} - JRYDesk` : phase === 'reconnecting' ? t('{name}（重新連線中）- JRYDesk', { name }) : t('連線到 {name} - JRYDesk', { name }));
  }, [bridge, phase, hostName]);
  useEffect(() => {
    // The connection was ended on purpose, and this window exists for nothing else.
    if (phase === 'idle' && hostId === '') void bridge.close();
  }, [bridge, phase, hostId]);

  if (typeof RTCPeerConnection === 'undefined') return <Unsupported />;
  return (
    <>
      {inside && <RemoteDesk bridge={bridge} arrived={box !== 'shown'} onPicture={onPicture} />}
      {phase !== 'idle' && box !== 'gone' && (
        <Connect
          leaving={box === 'leaving'}
          back={phase === 'ended' ? t('關閉') : t('取消')}
          onBack={() => void bridge.close()}
          trust={t('記住登入')}
        />
      )}
      <Toasts />
    </>
  );
}

/** Name, clipboard and finished downloads: what the main process does for this window. */
function useBridge(bridge: DeskBridge): void {
  const { session, storage, state } = useApp();
  const saved = useRef(new Set<number>());
  const { phase, hostId } = state;

  useEffect(() => {
    if (phase !== 'connected') return;
    const reported = storage.hosts().find((h) => h.id === hostId)?.name;
    if (reported) void bridge.connected(reported);
  }, [bridge, storage, phase, hostId]);

  useEffect(() => {
    let met = false;
    let was = '';
    const link = new ClipboardLink({
      send: (text) => session.sendClipboard(text),
      write: (text) => void bridge.writeClipboard(text),
      allowed: () => session.state().phase === 'connected' && session.state().permissions.clipboard && storage.prefs().syncClipboard,
      tooLong: () => session.toast(t('文字太長，未傳到遠端（PD-706）')),
    });
    const changed = () => {
      const now = session.state().phase;
      if (now === 'connected' && was !== now) {
        met = true;
        link.forget();
      }
      was = now;
      link.flush();
    };
    // What was copied before the first connection, such as the password, stays here.
    bridge.onClipboard((text) => met && link.local(text));
    session.onClipboard = (text) => link.remote(text);
    const stop = [session.subscribe(changed), storage.subscribe(changed)];
    return () => {
      session.onClipboard = null;
      stop.forEach((f) => f());
    };
  }, [bridge, session, storage]);

  useEffect(() => {
    for (const { id, from, saved: name } of state.files.transfers) {
      if (from !== 'files' || name === undefined || saved.current.has(id)) continue;
      saved.current.add(id);
      session.toast(t('已下載 {name}', { name }), { actions: [{ label: t('開啟資料夾'), run: () => void bridge.showDownloads() }] });
    }
  }, [bridge, session, state.files.transfers]);
}
