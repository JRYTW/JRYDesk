import { t } from '@jrydesk/i18n';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKey, type ReactNode } from 'react';
import type { Feature, PermissionKey } from '@jrydesk/protocol';
import { useApp } from '../app.ts';
import { StickyModifiers } from '../input/keyboard.ts';
import { Files } from '../ui/Files.tsx';
import { Check, Hidden, Signal } from '../ui/controls.tsx';
import { useConfirm } from '../ui/hooks.ts';
import { Icon, type IconName } from '../ui/icons.tsx';
import { PadEditor, PadLayer, PadsView, padsLocked, padsName, usePads } from '../ui/Pads.tsx';
import { Btn, Cut, Picture } from '../ui/paper.tsx';
import { RemoteSurface } from '../ui/surface.ts';
import { useVideo } from '../ui/useVideo.ts';
import { ActionsView, ChatView, Choices, DisplayView, QualityView, Reconnecting, StatsView, linkQuality, qualityText } from '../ui/views.tsx';
import { OfferCard } from '../ui/clip.tsx';
import { Chips, DeskHint, NavKeys, PrivacyView, drawingBlocked, useTimeLeft } from '../ui/tools.tsx';
import { Whiteboard } from '../ui/Whiteboard.tsx';
import { readDropped } from '../session/files.ts';
import { useSet as pickSet, type PadSet } from '../input/pads.ts';
import type { DeskBridge } from './bridge.ts';
import { Handle } from './Handle.tsx';
import { PasteLink } from './paste.ts';
import { AUTO_FILES_BYTES } from './platform.ts';
import { TunnelView } from './TunnelView.tsx';

type Pop = 'stats' | 'display' | 'actions' | 'clipboard' | 'tools' | 'privacy' | 'pads';
type Side = 'files' | 'chat' | 'tunnel';
const AWAY_MS = 600;
const TOOLS: Feature[] = ['draw', 'record', 'privacy', 'tunnel'];
const popTitle = (): Record<Pop, string> => ({ stats: t('連線資訊'), display: t('顯示'), actions: t('動作'), clipboard: t('剪貼簿'), tools: t('工具'), privacy: t('黑屏'), pads: padsName(true) });
const sideTitle = (): Record<Side, string> => ({ files: t('檔案'), chat: t('聊天'), tunnel: t('TCP 通道') });

/** The picture of the PC in a window, with a real mouse and keyboard, under a strip of paper with the tools. */
export function RemoteDesk({ bridge, arrived, onPicture }: { bridge: DeskBridge; arrived: boolean; onPicture(): void }) {
  const { session, state, prefs, member, storage } = useApp();
  const stage = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const surface = useRef<RemoteSurface | null>(null);
  const blocking = useRef(false);
  const drawingNow = useRef(false);
  const [pop, setPop] = useState<Pop | null>(null);
  const [side, setSide] = useState<Side | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [padding, setPadding] = useState<PadSet | null>(null);
  const pads = usePads();
  /** The keys on and off again, for a chat in the middle of a game. */
  const lastPads = useRef(0);
  if (pads) lastPads.current = pads.id;
  const switchPads = useRef(() => {});
  switchPads.current = () => {
    if (!session.state().permissions.input) return;
    if (!member) return session.toast(padsLocked(true));
    const { sets } = prefs.pads;
    const next = pads ? null : (sets.find((s) => s.id === lastPads.current) ?? sets[0]);
    if (next === undefined) {
      setDown(true);
      return setPop('pads');
    }
    storage.setPrefs({ pads: pickSet(prefs.pads, session.state().hostId, next?.id ?? null) });
    session.toast(next ? t('按鍵映射：{name}', { name: next.name }) : t('按鍵映射已關閉'));
  };
  const { blocked, setBlocked, play, toggleSound } = useVideo(video);
  const [full, toggleFull] = useFullscreen(bridge);
  const [down, setDown] = useDrawer(full, pop !== null, bar);
  const [asking, disconnect] = useConfirm(() => session.disconnect());
  const reconnecting = state.phase === 'reconnecting';
  const { permissions } = state;
  const { features } = state;
  const phone = features.has('touch');
  blocking.current = !arrived || reconnecting || padding !== null;
  drawingNow.current = drawing;
  const paste = usePaste(bridge, surface);

  const toStage = useCallback(() => stage.current?.focus({ preventScroll: true }), []);
  const closePop = useCallback(() => {
    setPop(null);
    toStage();
  }, [toStage]);

  useLayoutEffect(() => {
    const s = new RemoteSurface({ stage: stage.current!, video: video.current!, field: null }, session, new StickyModifiers(), {
      blocked: () => blocking.current,
      before: (e) => (e instanceof KeyboardEvent ? (paste.current?.key(e) ?? false) : (paste.current?.click(), false)),
      shortcut: (e) => {
        if (e.code === 'Escape' && drawingNow.current) {
          setDrawing(false);
          return true;
        }
        if (!e.ctrlKey || !e.altKey || e.shiftKey) return false;
        const nth = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
        const { displays, activeDisplayId } = session.state();
        const there = nth && displays[Number(nth[1]) - 1];
        if (nth && displays.length > 1) {
          if (there && there.id !== activeDisplayId) session.setDisplay(there.id);
          return true;
        }
        if (e.code === 'KeyK' && session.state().features.has('touch')) {
          if (!e.repeat) switchPads.current();
          return true;
        }
        if (e.code !== 'Home') return false;
        setDown(true);
        requestAnimationFrame(() => bar.current?.querySelector('button')?.focus());
        return true;
      },
    });
    surface.current = s;
    return () => s.dispose();
  }, [session, setDown]);
  useLayoutEffect(() => surface.current?.setActualSize(prefs.actualSize), [prefs.actualSize, state.activeDisplayId, state.displays]);
  useEffect(() => {
    if (arrived && !reconnecting) toStage();
    else {
      surface.current?.releaseAll();
      setPop(null);
    }
  }, [arrived, reconnecting, toStage]);
  useEffect(() => {
    if (blocked) onPicture();
  }, [blocked, onPicture]);
  useEffect(() => {
    if (side === 'files' && !permissions.files) setSide(null);
    if (pop === 'clipboard' && !permissions.clipboard) setPop(null);
  }, [side, pop, permissions]);

  const noDrawing = drawingBlocked(state);
  useEffect(() => {
    if (noDrawing || reconnecting) setDrawing(false);
  }, [noDrawing, reconnecting]);

  const left = useTimeLeft();
  const quality = linkQuality(state.rttMs, state.unstable || reconnecting);
  const tool = (icon: IconName, label: string, onClick: () => void, o: { id?: Pop | Side; need?: PermissionKey; on?: boolean; badge?: number; hint?: string } = {}) => {
    const off = o.need !== undefined && !permissions[o.need];
    const popped = pop !== null && (pop === o.id || (o.id === 'tools' && pop === 'privacy'));
    const open = popped || (o.id !== undefined && side === o.id);
    return (
      <div className="tool-spot">
        <Btn
          className="tool"
          disabled={off}
          title={off ? t('{label}：遠端電腦沒有開放', { label }) : o.hint ? `${label}（${o.hint}）` : label}
          aria-label={o.badge ? t('{label}，{badge} 則未讀', { label, badge: o.badge }) : label}
          aria-expanded={o.id ? open : undefined}
          aria-pressed={o.on}
          // The stage keeps the focus, so that typing goes on after a click up here.
          onMouseDown={(e) => e.preventDefault()}
          onClick={onClick}
        >
          <Icon name={icon} />
          <span className="tool-name">{label}</span>
          {!!o.badge && <span className="badge">{o.badge}</span>}
        </Btn>
        {popped && popover(pop)}
      </div>
    );
  };
  const row = (icon: IconName, label: string, note: string, onClick: () => void, o: { feature: Feature; need?: PermissionKey; on: boolean; blocked?: string | null; stay?: boolean }) => {
    if (!features.has(o.feature)) return null;
    const why = o.need && !permissions[o.need] ? t('遠端裝置沒有開放') : o.blocked;
    return (
      <button
        className="row"
        disabled={!!why && !o.on}
        aria-pressed={o.on}
        onClick={() => {
          onClick();
          if (!o.stay) closePop();
        }}
      >
        <Icon name={icon} />
        <span>
          {label}
          {(why || note) && <small>{why || note}</small>}
        </span>
      </button>
    );
  };
  const popover = (id: Pop) => (
    <Popover title={popTitle()[id]} onClose={closePop}>
      {id === 'stats' && <StatsView />}
      {id === 'display' && (
        <div className="stack">
          <h3>{t('螢幕')}</h3>
          <DisplayView keys />
          <h3>{t('畫質')}</h3>
          <QualityView />
          <SizeChoice />
        </div>
      )}
      {id === 'actions' && <ActionsView editing={false} onDone={closePop} />}
      {id === 'clipboard' && <SyncChoice />}
      {id === 'pads' && (
        <PadsView
          desk onDone={closePop}
          onEdit={(set) => {
            surface.current?.releaseAll();
            setPop(null);
            setPadding(set);
          }}
        />
      )}
      {id === 'privacy' && <PrivacyView onDone={closePop} />}
      {id === 'tools' && (
        <div className="rows">
          {row('pen', drawing ? t('結束白板') : t('白板'), '', () => setDrawing(!drawing), { feature: 'draw', on: drawing, blocked: noDrawing })}
          {row('record', state.recording ? t('停止錄影') : t('錄影'), '', () => (state.recording ? void session.stopRecording() : session.startRecording()), { feature: 'record', need: 'record', on: state.recording !== null })}
          {row('blackout', t('黑屏'), '', () => setPop('privacy'), { feature: 'privacy', need: 'privacy', on: state.privacy, stay: true })}
          {row('tunnel', t('TCP 通道'), '', dock('tunnel'), { feature: 'tunnel', need: 'tunnel', on: side === 'tunnel', stay: true })}
        </div>
      )}
    </Popover>
  );
  const pick = (id: Pop) => () => setPop(pop === id || (id === 'tools' && pop === 'privacy') ? null : id);
  const dock = (id: Side) => () => {
    setPop(null);
    setSide(side === id ? null : id);
  };

  return (
    <main className={`desk-window${full ? ' full' : ''}${down ? ' down' : ''}${padding ? ' mapping' : ''}`}>
      {full && !down && !padding && <Handle quality={quality} onOpen={() => setDown(true)} />}
      <div className="toolbar sheeted" role="toolbar" aria-label={t('工具列')} ref={bar} inert={(full && !down) || reconnecting || padding !== null} onKeyDown={(e) => moveFocus(e, () => {
        toStage();
        setDown(false);
      })}>
        <Cut round={full ? 14 : 0} />
        <div className="tool-spot who">
          <button className="who-btn" aria-expanded={pop === 'stats'} title={t('連線資訊')} onMouseDown={(e) => e.preventDefault()} onClick={pick('stats')}>
            <strong>{state.hostName}</strong>
            <Signal quality={quality} />
            <span className="who-ms">
              {quality === 'poor' ? <b className="warn">{qualityText(quality)}</b> : <Hidden>{qualityText(quality)}</Hidden>}
              {state.rttMs !== null && ` ${Math.max(1, Math.round(state.rttMs))} ms`}
            </span>
            {left !== null && <b className="who-left">{t('剩 {n} 分鐘', { n: left })}</b>}
          </button>
          {pop === 'stats' && popover('stats')}
        </div>
        {tool('display', t('顯示'), pick('display'), { id: 'display' })}
        {state.displays.length > 1 && (
          <div className="screens" role="radiogroup" aria-label={t('螢幕')}>
            {state.displays.slice(0, 9).map((d, i) => (
              <button
                key={d.id} role="radio" aria-checked={d.id === state.activeDisplayId} title={`${d.name || t('螢幕 {n}', { n: i + 1 })}（Ctrl+Alt+${i + 1}）`}
                aria-label={d.name || t('螢幕 {n}', { n: i + 1 })} onMouseDown={(e) => e.preventDefault()} onClick={() => session.setDisplay(d.id)}
              >
                {i + 1}
              </button>
            ))}
          </div>
        )}
        {phone && <NavKeys className="nav-keys" />}
        {phone && tool('gamepad', padsName(true), member ? pick('pads') : () => session.toast(padsLocked(true)), { id: 'pads', need: 'input', hint: 'Ctrl+Alt+K' })}
        {!phone && tool('bolt', t('動作'), pick('actions'), { id: 'actions' })}
        {!phone && tool('folder', t('檔案'), dock('files'), { id: 'files', need: 'files' })}
        {tool('clipboard', t('剪貼簿'), pick('clipboard'), { id: 'clipboard', need: 'clipboard' })}
        {!phone && tool('chat', t('聊天'), dock('chat'), { id: 'chat', badge: state.unread })}
        {TOOLS.some((f) => features.has(f)) && tool('tools', t('工具'), pick('tools'), { id: 'tools' })}
        {!phone && tool(state.audio ? 'sound' : 'mute', t('聲音'), toggleSound, { need: 'audio', on: state.audio })}
        {tool(full ? 'window' : 'full', full ? t('離開全螢幕') : t('全螢幕'), toggleFull)}
        <Btn kind="stop" className={`tool leave${asking ? ' asking' : ''}`} title={t('中斷連線')} aria-label={asking ? t('確定中斷？') : t('中斷連線')} onMouseDown={(e) => e.preventDefault()} onClick={disconnect}>
          <Icon name="exit" />
          <span className="tool-name" aria-live="assertive">
            {asking ? t('確定？') : t('中斷')}
          </span>
        </Btn>
      </div>
      <div className="desk-body">
        <div className="desk-view">
          <div className="stage" ref={stage} tabIndex={0} role="application" aria-label={t('遠端畫面。Ctrl+Alt+Home 移到工具列。')} data-input={permissions.input && !reconnecting} data-phone={phone || undefined} data-testid="stage">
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
          {phone && arrived && pads && !padding && !drawing && !reconnecting && permissions.input && <PadLayer key={pads.id} set={pads} surface={surface} desk />}
          {padding && !reconnecting && (
            <PadEditor start={padding} surface={surface} desk onClose={() => {
              setPadding(null);
              toStage();
            }} />
          )}
          <Chips bare={full && !down} />
          {arrived && <DeskHint />}
          {drawing && <Whiteboard surface={surface} onClose={() => setDrawing(false)} />}
          {blocked && (
            <Btn kind="main" className="stage-note" onClick={() => void play()}>
              {t('點一下顯示畫面')}
            </Btn>
          )}
          {permissions.files && arrived && <DropZone />}
        </div>
        {side && (
          <section className="dock sheeted" aria-label={sideTitle()[side]} onKeyDown={(e) => {
            if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
            setSide(null);
            toStage();
          }}>
            <Cut round={0} />
            <header className="sheet-head">
              <h2>{sideTitle()[side]}</h2>
              <button className="icon-btn" aria-label={t('關閉')} title={t('關閉')} onClick={() => {
                setSide(null);
                toStage();
              }}>
                <Icon name="close" />
              </button>
            </header>
            <div className="sheet-body">{side === 'files' ? <Files auto /> : side === 'chat' ? <ChatView /> : <TunnelView />}</div>
          </section>
        )}
      </div>
      {pop && <div className="pop-away" onPointerDown={closePop} />}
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

function Popover({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    // Opens under its button, but never beyond the edge of the window.
    // Measured without its own transform, which is unfolding it right now.
    const spot = el.offsetParent!.getBoundingClientRect();
    const left = spot.left + el.offsetLeft;
    const shift = Math.min(0, innerWidth - 10 - left - el.offsetWidth) || Math.max(0, 10 - left);
    el.style.marginLeft = `${shift}px`;
    el.style.maxHeight = `${innerHeight - spot.top - el.offsetTop - 12}px`;
    el.focus({ preventScroll: true });
  }, []);
  return (
    <div className="popover sheeted unfold" ref={ref} role="dialog" aria-label={title} tabIndex={-1} onKeyDown={(e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    }}>
      <Cut round={14} />
      <h2>{title}</h2>
      <div className="popover-body">{children}</div>
    </div>
  );
}

function SizeChoice() {
  const { prefs, storage } = useApp();
  return (
    <>
      <h3>{t('顯示大小')}</h3>
      <Choices
        label={t('顯示大小')}
        items={[
          { id: 'fit', label: t('符合視窗'), note: '' },
          { id: 'actual', label: t('原始大小'), note: '' },
        ]}
        value={prefs.actualSize ? 'actual' : 'fit'}
        onPick={(id) => storage.setPrefs({ actualSize: id === 'actual' })}
      />
    </>
  );
}

function SyncChoice() {
  const { prefs, storage, state } = useApp();
  const rich = state.features.has('clip');
  return (
    <div className="stack">
      <Check
        label={t('自動同步剪貼簿')} note={rich ? t('可在兩邊複製貼上文字、圖片和檔案') : t('可在兩邊複製貼上文字')}
        checked={prefs.syncClipboard} onChange={(syncClipboard) => storage.setPrefs({ syncClipboard })}
      />
      {state.clip.offer && (
        <div className="field">
          <span>{t('遠端電腦複製的內容')}</span>
          <OfferCard />
        </div>
      )}
    </div>
  );
}

function DropZone() {
  const { session, state } = useApp();
  const [over, setOver] = useState(false);
  const dir = state.files.listing?.path ?? '';
  const target = useRef(dir);
  target.current = dir;
  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    let depth = 0;
    const files = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
    window.addEventListener('dragenter', (e) => files(e) && setOver(++depth > 0), { signal });
    window.addEventListener('dragleave', (e) => files(e) && setOver(--depth > 0), { signal });
    window.addEventListener('dragover', (e) => {
      if (files(e)) e.dataTransfer!.dropEffect = 'copy';
    }, { signal });
    window.addEventListener('drop', (e) => {
      depth = 0;
      setOver(false);
      if (!files(e)) return;
      const items = [...e.dataTransfer!.items].filter((i) => i.kind === 'file');
      // The items are gone when this handler returns.
      const folders = items.map((i) => i.webkitGetAsEntry()).filter((i): i is FileSystemDirectoryEntry => i?.isDirectory === true);
      const list = items.filter((i) => !i.webkitGetAsEntry()?.isDirectory).flatMap((i) => i.getAsFile() ?? []);
      const dir = target.current;
      const able = session.can('tree');
      if (folders.length && !able) session.toast(t('對方版本不支援資料夾（PD-513）'));
      if (list.length) session.files.upload(list, dir);
      if (able) for (const f of folders) readDropped(f).then((sources) => session.files.uploadFolder(f.name, sources, dir), () => session.toast(t('無法讀取資料夾「{name}」', { name: f.name })));
      const count = list.length + (able ? folders.length : 0);
      if (count) session.toast(t('正在上傳 {n} 個項目到 {folder}', { n: count, folder: dir || t('下載\\JRYDesk') }));
    }, { signal });
    return () => abort.abort();
  }, [session]);
  if (!over) return null;
  return (
    <div className="drop-zone">
      <div className="lost sheeted">
        <Cut round={18} />
        <Icon name="upload" />
        <h2>{t('放開就上傳')}</h2>
        <p className="muted">{t('存到遠端電腦的「{folder}」', { folder: dir || t('下載\\JRYDesk') })}</p>
      </div>
    </div>
  );
}

/** Ctrl+V with a picture or files of this PC: they travel first. */
function usePaste(bridge: DeskBridge, surface: { current: RemoteSurface | null }): { current: PasteLink | null } {
  const { session, storage } = useApp();
  const link = useRef<PasteLink | null>(null);
  useEffect(() => {
    const { clip } = bridge;
    const p = (link.current = new PasteLink({
      clip, auto: AUTO_FILES_BYTES,
      allowed: () => session.state().phase === 'connected' && session.can('clip', 'clipboard') && storage.prefs().syncClipboard,
      put: (kind, name, sources) => session.clip.put(kind, name, sources),
      paste: (keys) => surface.current?.paste(keys),
      arrived: (c) => session.toast(t('已複製到遠端：{name}', { name: c.name })),
      failed: (c) => session.toast(t('無法複製到遠端（PD-505）')),
    }));
    clip.onChange((c) => p.local(c));
    let before = session.state();
    return session.subscribe(() => {
      const now = session.state();
      if (now.clipboard !== before.clipboard || (now.clip.offer && now.clip.offer.offer.id !== before.clip.offer?.offer.id)) p.remote();
      before = now;
    });
  }, [bridge, session, storage, surface]);
  return link;
}

/** Left and right walk through the toolbar, Esc goes back to the picture. */
function moveFocus(e: ReactKey<HTMLElement>, leave: () => void): void {
  if ((e.target as Element).closest('.popover')) return;
  if (e.key === 'Escape') return leave();
  const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (!step) return;
  e.preventDefault();
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('.who-btn, .tool:not(:disabled)')];
  const at = all.indexOf(document.activeElement as HTMLElement);
  all[(at + step + all.length) % all.length]?.focus();
}

function useFullscreen(bridge: DeskBridge): [boolean, () => void] {
  const { session } = useApp();
  const [full, setFull] = useState(false);
  const native = useRef(false);
  useEffect(() => {
    const update = () => setFull(document.fullscreenElement !== null || native.current);
    bridge.onFullscreen((on) => {
      native.current = on;
      update();
    });
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, [bridge]);
  const toggle = async () => {
    if (full) {
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      return bridge.setFullscreen(false);
    }
    // Only fullscreen that the page itself asked for lets it have Alt+Tab, the Windows key and Esc.
    const asked = await document.documentElement.requestFullscreen({ navigationUI: 'hide' }).then(() => true, () => false);
    if (!asked) return bridge.setFullscreen(true);
    const { keyboard } = navigator as { keyboard?: { lock(): Promise<void> } };
    const locked = await keyboard?.lock().then(() => true, () => false);
    session.toast(locked ? t('按 Ctrl+Alt+Home 打開工具列，按住 Esc 離開全螢幕') : t('按 Ctrl+Alt+Home 打開工具列'));
  };
  return [full, () => void toggle()];
}

/** In fullscreen the toolbar hides again when the pointer has left it for a while, or clicks into the picture. */
function useDrawer(full: boolean, held: boolean, bar: { current: HTMLElement | null }): [boolean, (on: boolean) => void] {
  const [down, setDown] = useState(false);
  useEffect(() => {
    if (!full) {
      setDown(false);
      return;
    }
    if (held) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let away = false;
    const press = (e: PointerEvent) => (e.target as Element).closest?.('.stage') && setDown(false);
    const move = (e: PointerEvent) => {
      const now = e.clientY > (bar.current?.offsetHeight ?? 0) + 28;
      if (now === away) return;
      away = now;
      clearTimeout(timer);
      if (away) timer = setTimeout(() => !bar.current?.contains(document.activeElement) && setDown(false), AWAY_MS);
    };
    window.addEventListener('pointermove', move);
    // Capturing: the stage keeps its events to itself.
    window.addEventListener('pointerdown', press, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerdown', press, true);
    };
  }, [full, held, bar]);
  return [down, setDown];
}
