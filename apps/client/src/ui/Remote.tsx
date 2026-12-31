import { t } from '@jrydesk/i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useApp } from '../app.ts';
import { StickyModifiers } from '../input/keyboard.ts';
import { byTouch } from '../lib/env.ts';
import type { PadSet } from '../input/pads.ts';
import { Fab, type FanItem } from './Fab.tsx';
import { Help } from './Help.tsx';
import { KeyRow } from './KeyRow.tsx';
import { MouseRow } from './MouseRow.tsx';
import { PadEditor, PadLayer, usePads } from './Pads.tsx';
import { Btn, Picture } from './paper.tsx';
import { Panel, type PanelView } from './Panel.tsx';
import { RemoteSurface } from './surface.ts';
import { Tutorial } from './Tutorial.tsx';
import { Chips, DeskHint, NavKeys, drawingBlocked } from './tools.tsx';
import { useVideo } from './useVideo.ts';
import { Reconnecting } from './views.tsx';
import { Whiteboard } from './Whiteboard.tsx';

/** The screen of the PC on a phone. `arrived`: the light box in front of it has gone. */
export function Remote({ arrived, onPicture }: { arrived: boolean; onPicture(): void }) {
  const { session, storage, state, prefs } = useApp();
  const stage = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const surface = useRef<RemoteSurface | null>(null);
  const overlay = useRef(false);
  const [sticky] = useState(() => new StickyModifiers());
  const [keyboard, setKeyboard] = useState(false);
  const [fan, setFan] = useState(false);
  const [panel, setPanel] = useState<PanelView | null>(null);
  const [help, setHelp] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [buttons, setButtons] = useState(false);
  const [padding, setPadding] = useState<PadSet | null>(null);
  const pads = usePads();
  const [raised, setRaised] = useState(0);
  const [tutorial, setTutorial] = useState(() => !state.features.has('touch') && !prefs.tutorialSeen && byTouch());
  const { blocked, setBlocked, play, toggleSound } = useVideo(video);
  const reconnecting = state.phase === 'reconnecting';
  overlay.current = !arrived || panel !== null || help || tutorial || reconnecting || padding !== null;

  useLayoutEffect(() => {
    const s = new RemoteSurface({ stage: stage.current!, video: video.current!, field: field.current! }, session, sticky, {
      keyboard: setKeyboard,
      tapped: (x, y, button) => ripple(stage.current!, x, y, button),
      keyRowHeight: () => row.current?.offsetHeight ?? 0,
      blocked: () => overlay.current,
      shortcut: (e) => {
        if (e.code !== 'Home' || !e.ctrlKey || !e.altKey) return false;
        surface.current?.releaseAll();
        document.querySelector<HTMLElement>('.fab')?.focus();
        return true;
      },
    });
    surface.current = s;
    return () => s.dispose();
  }, [session, sticky]);

  useLayoutEffect(() => surface.current?.setMode(prefs.mode, prefs.speed, prefs.aim), [prefs.mode, prefs.speed, prefs.aim]);
  useLayoutEffect(() => {
    surface.current?.layout();
    setRaised(row.current?.offsetHeight ?? 0);
  }, [keyboard, buttons]);
  useEffect(() => {
    if (!reconnecting) return;
    surface.current?.releaseAll();
    surface.current?.closeKeyboard();
    setFan(false);
  }, [reconnecting]);
  useEffect(() => {
    if (!state.permissions.input) surface.current?.closeKeyboard();
  }, [state.permissions.input]);
  const noDrawing = reconnecting || drawingBlocked(state) !== null;
  useEffect(() => {
    if (noDrawing) setDrawing(false);
  }, [noDrawing]);
  useEffect(() => {
    // The tap that shows the picture must be reachable.
    if (blocked) onPicture();
  }, [blocked, onPicture]);

  // Only exists on https. On http nothing is needed: WebKit keeps the screen on while a remote stream plays.
  useEffect(() => {
    if (state.phase !== 'connected' || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let gone = false;
    const request = () => {
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock.request('screen').then((l) => (gone ? void l.release() : (lock = l)), () => {});
    };
    request();
    document.addEventListener('visibilitychange', request);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', request);
      void lock?.release();
    };
  }, [state.phase]);

  const openKeyboard = () => {
    // The page is inert until the panel is gone, and iOS wants focus() within this very tap.
    flushSync(() => {
      setPanel(null);
      setFan(false);
    });
    surface.current?.openKeyboard();
  };
  const show = (view: PanelView) => {
    setFan(false);
    setPanel(view);
  };
  const refused = () => session.toast(t('沒有這項權限（PD-702）'));
  const mayInput = state.permissions.input;
  const phone = state.features.has('touch');
  const items: FanItem[] = [
    { icon: 'keyboard', label: t('鍵盤'), off: !mayInput, onPick: mayInput ? openKeyboard : refused },
    phone || !byTouch() ? { icon: 'clipboard', label: t('剪貼簿'), off: !state.permissions.clipboard, onPick: state.permissions.clipboard ? () => show('clipboard') : refused }
      : { icon: prefs.mode === 'touch' ? 'touch' : 'mouse', label: t('輸入模式'), off: !mayInput, onPick: mayInput ? () => show('pointer') : refused },
    state.displays.length > 1
      ? {
          icon: 'display', label: t('螢幕'), onPick: () => show('display'),
          twigs: state.displays.map((d, i) => ({ label: String(i + 1), name: d.name || t('螢幕 {n}', { n: i + 1 }), on: d.id === state.activeDisplayId, onPick: () => session.setDisplay(d.id) })),
        }
      : { icon: 'quality', label: t('畫質'), onPick: () => show('quality') },
    phone ? { icon: 'bell', label: t('通知'), off: !mayInput, onPick: mayInput ? () => (setFan(false), session.nav('notifications')) : refused } : { icon: 'bolt', label: t('動作'), onPick: () => show('actions') },
    { icon: 'exit', label: t('中斷連線'), ask: t('確定中斷？'), onPick: () => session.disconnect() },
  ];

  return (
    <main className={`remote${phone ? ' phone' : ''}`}>
      <div className="stage" ref={stage} data-testid="stage" tabIndex={0} role="application" aria-label={t('遠端畫面。Ctrl+Alt+Home 打開選單。')}>
        <video
          ref={video}
          playsInline
          autoPlay
          disablePictureInPicture
          onPlaying={() => {
            setBlocked(false);
            onPicture();
          }}
        />
      </div>
      <textarea
        ref={field}
        className="key-field"
        aria-label={t('遠端鍵盤輸入')}
        tabIndex={-1}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        data-1p-ignore=""
      />
      {blocked && (
        <Btn kind="main" className="stage-note" onClick={() => void play()}>
          {t('點一下顯示畫面')}
        </Btn>
      )}
      {arrived && !phone && pads && !padding && !drawing && !keyboard && !reconnecting && mayInput && <PadLayer key={pads.id} set={pads} surface={surface} desk={false} />}
      {padding && <PadEditor start={padding} surface={surface} desk={false} onClose={() => setPadding(null)} />}
      <Chips />
      {arrived && <DeskHint />}
      {drawing && <Whiteboard surface={surface} onClose={() => setDrawing(false)} />}
      {phone && arrived && !keyboard && !reconnecting && mayInput && <NavKeys className="nav-row" most={3} />}
      {keyboard && <KeyRow ref={row} sticky={sticky} onPress={(c) => surface.current?.press(c)} onHide={() => surface.current?.closeKeyboard()} />}
      {buttons && !keyboard && !drawing && !padding && !reconnecting && <MouseRow ref={row} surface={surface} onHide={() => setButtons(false)} />}
      {arrived && !panel && !tutorial && !reconnecting && !drawing && !padding && (
        <Fab
          unread={state.unread}
          raised={raised}
          items={items}
          open={fan}
          onOpen={setFan}
          onMore={() => show('main')}
          onCrowded={() => surface.current?.closeKeyboard()}
        />
      )}
      {panel && (
        <Panel
          start={panel}
          onClose={() => setPanel(null)}
          onKeyboard={openKeyboard}
          onSound={toggleSound}
          onDraw={() => {
            surface.current?.closeKeyboard();
            setPanel(null);
            setDrawing(true);
          }}
          onMouseRow={() => {
            surface.current?.closeKeyboard();
            setPanel(null);
            setButtons(true);
          }}
          onPads={(set) => {
            surface.current?.closeKeyboard();
            setPanel(null);
            setButtons(false);
            setPadding(set);
          }}
          onHelp={() => {
            setPanel(null);
            setHelp(true);
          }}
        />
      )}
      {help && (
        <Help
          onClose={() => setHelp(false)}
          onTutorial={() => {
            setHelp(false);
            setTutorial(true);
          }}
        />
      )}
      {tutorial && arrived && !reconnecting && (
        <Tutorial
          onClose={() => {
            storage.setPrefs({ tutorialSeen: true });
            setTutorial(false);
          }}
        />
      )}
      {reconnecting && (
        <Reconnecting>
          <span className="lost-art">
            <Picture hostId={state.hostId} night />
          </span>
        </Reconnecting>
      )}
    </main>
  );
}

function ripple(stage: HTMLElement, x: number, y: number, button: string): void {
  const dot = document.createElement('span');
  dot.className = `ripple ${button}`;
  dot.style.left = `${x}px`;
  dot.style.top = `${y}px`;
  stage.append(dot);
  setTimeout(() => dot.remove(), 350);
}
