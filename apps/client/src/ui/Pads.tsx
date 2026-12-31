import { t } from '@jrydesk/i18n';
import type { MouseButton } from '@jrydesk/protocol';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as Point, type RefObject } from 'react';
import { useApp } from '../app.ts';
import {
  codeName, dropSet, newPad, nextId, PAD_CODES, PAD_SIZE, PadHands, saveSet, starter, stickKeys, usedSet, useSet as pickSet, MAX_PADS, MAX_SETS,
  type Pad, type PadKind, type PadSet,
} from '../input/pads.ts';
import { radioKeys } from './controls.tsx';
import { Icon } from './icons.tsx';
import { Btn, Cut } from './paper.tsx';
import { Sheet } from './Sheet.tsx';
import type { RemoteSurface } from './surface.ts';

type Surface = RefObject<RemoteSurface | null>;
const ARROWS = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'];
const WASD = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
const buttonName = (b: MouseButton) => ({ left: t('左鍵'), right: t('右鍵'), middle: t('中鍵') })[b];
const BUTTONS: MouseButton[] = ['left', 'right', 'middle'];

/** In a window it is the keyboard that plays; the name says so. */
export const padsName = (desk: boolean) => (desk ? t('按鍵映射') : t('虛擬按鍵'));
/** Said to those who have no plan with it. */
export const padsLocked = (desk = false) => (desk ? t('按鍵映射是 Pro 專屬（PD-611）') : t('虛擬按鍵組是 Pro 專屬（PD-611）'));

/** The set in use with this computer. */
export function usePads(): PadSet | null {
  const { prefs, state, member } = useApp();
  return !member ? null : usedSet(prefs.pads, state.hostId);
}

/** Which keys are on the screen. */
export function PadsView({ desk, onEdit, onDone }: { desk: boolean; onEdit(set: PadSet): void; onDone(): void }) {
  const { prefs, storage, state } = useApp();
  const book = prefs.pads;
  const used = usedSet(book, state.hostId)?.id ?? 0;
  const keep = (pads: typeof book) => storage.setPrefs({ pads });
  const add = (empty = false) => {
    const set = starter(nextId(book.sets), t('按鍵 {n}', { n: nextId(book.sets) }), desk);
    if (empty) set.pads = [];
    keep(pickSet(saveSet(book, set), state.hostId, set.id));
    onEdit(set);
  };
  return (
    <div className="stack">
      {desk && <p className="pads-about">{t('用電腦的鍵盤和滑鼠玩手機遊戲')}</p>}
      <div className="choices" role="radiogroup" aria-label={padsName(desk)} onKeyDown={radioKeys}>
        {[null, ...book.sets].map((s) => (
          <div className="pad-set" key={s?.id ?? 0}>
            <button role="radio" className="choice" aria-checked={(s?.id ?? 0) === used} tabIndex={(s?.id ?? 0) === used ? 0 : -1} onClick={() => {
              keep(pickSet(book, state.hostId, s?.id ?? null));
              onDone();
            }}>
              <span><strong>{s ? s.name : t('不使用')}</strong></span>
              {(s?.id ?? 0) === used && <Icon name="check" />}
            </button>
            {s && (
              <button className="icon-btn" aria-label={t('編輯 {name}', { name: s.name })} title={t('編輯')} onClick={() => {
                keep(pickSet(book, state.hostId, s.id));
                onEdit(s);
              }}>
                <Icon name="pen" />
              </button>
            )}
          </div>
        ))}
      </div>
      {book.sets.length < MAX_SETS && (
        <div className="pads-new">
          <Btn className="wide" onClick={() => add()}>
            <Icon name="add" />
            {t('新增一組')}
          </Btn>
          {desk && <Btn className="wide" onClick={() => add(true)}>{t('從空白開始')}</Btn>}
        </div>
      )}
    </div>
  );
}

interface Rect { left: number; top: number; width: number; height: number }

/** In a window the keys lie on the picture of the phone; on a phone, on its whole screen. */
function useRect(layer: RefObject<HTMLDivElement | null>, surface: Surface, desk: boolean): Rect {
  const [rect, setRect] = useState<Rect>({ left: 0, top: 0, width: 0, height: 0 });
  useLayoutEffect(() => {
    const parent = layer.current!.parentElement!;
    const look = () => {
      const v = surface.current?.view;
      const next = desk && v ? { left: v.left, top: v.top, width: v.contentWidth, height: v.contentHeight } : { left: 0, top: 0, width: parent.clientWidth, height: parent.clientHeight };
      setRect((r) => (r.left === next.left && r.top === next.top && r.width === next.width && r.height === next.height ? r : next));
    };
    look();
    const observer = new ResizeObserver(look);
    observer.observe(parent);
    const s = surface.current;
    if (desk && s) s.onView = look;
    return () => {
      observer.disconnect();
      if (s?.onView === look) s.onView = null;
    };
  }, [layer, surface, desk]);
  return rect;
}
/** Pixels of one point of a pad. */
const scaleOf = (r: Rect, desk: boolean) => (desk ? Math.min(r.width, r.height) / 400 : Math.min(1.6, Math.min(r.width, r.height) / 400));
const place = (p: Pad, scale: number): CSSProperties => ({ left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: p.size * scale, height: p.size * scale, fontSize: Math.max(9, Math.min(20, p.size * scale * 0.3)) });

function Face({ pad, desk }: { pad: Pad; desk: boolean }) {
  if (pad.kind === 'mouse') return <Icon name={pad.button === 'right' ? 'mouseRight' : pad.button === 'middle' ? 'mouse' : 'mouseLeft'} />;
  if (pad.kind === 'look') return desk ? <b>{codeName(pad.codes[0]!)}</b> : <Icon name="eye" />;
  if (pad.kind === 'key') return <b>{codeName(pad.codes[0]!)}</b>;
  return <>{pad.codes.map((c, i) => <b key={i} className={`way w${i}`}>{codeName(c)}</b>)}</>;
}

/** The keys while they are in use. */
export function PadLayer({ set, surface, desk }: { set: PadSet; surface: Surface; desk: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const rect = useRect(ref, surface, desk);
  const scale = scaleOf(rect, desk);
  const [locked, setLocked] = useState(false);
  useLayoutEffect(() => {
    const s = surface.current;
    if (!desk || !s) return;
    const hands = new PadHands(s.touches);
    s.setHands(hands, setLocked);
    return () => s.setHands(null);
  }, [surface, desk]);
  useLayoutEffect(() => {
    if (desk && rect.height) surface.current?.hands?.use(set.pads, rect.width / rect.height);
  }, [set.pads, rect, desk, surface]);
  return (
    <div className={`pads${desk ? ' on-picture' : ''}`} ref={ref} style={{ ...rect, '--pad-alpha': set.opacity } as CSSProperties}>
      {set.pads.map((p) => (desk ? (
        <span key={p.id} className={`pad ${p.kind}`} style={place(p, scale)} aria-hidden="true"><Face pad={p} desk /></span>
      ) : (
        <LivePad key={p.id} pad={p} scale={scale} surface={surface} />
      )))}
      {desk && locked && <span className="chip pad-lock">{t('按 {key} 放開滑鼠', { key: codeName(set.pads.find((p) => p.kind === 'look')?.codes[0] ?? '') })}</span>}
    </div>
  );
}

function LivePad({ pad, scale, surface }: { pad: Pad; scale: number; surface: Surface }) {
  const { session, prefs } = useApp();
  const [down, setDown] = useState(false);
  const [knob, setKnob] = useState<{ x: number; y: number } | null>(null);
  const at = useRef<{ id: number; x: number; y: number } | null>(null);
  const held = useRef(new Set<string>());
  const on = useRef(false);
  const press = (is: boolean) => {
    if (on.current === is) return;
    on.current = is;
    setDown(is);
    if (pad.kind === 'mouse') session.input.button(pad.button, is);
    else session.input.key(pad.codes[0]!, is);
  };
  const steer = (dx: number, dy: number) => {
    const want = stickKeys(dx, dy);
    pad.codes.forEach((c, i) => {
      if (want[i] === held.current.has(c)) return;
      if (want[i]) held.current.add(c);
      else held.current.delete(c);
      session.input.key(c, want[i]!);
    });
  };
  // Nothing may stay pressed on the PC when this goes away.
  const end = useRef(() => {});
  end.current = () => {
    steer(0, 0);
    press(false);
  };
  useEffect(() => () => end.current(), []);

  const push = (e: Point) => {
    const r = e.currentTarget.getBoundingClientRect();
    const [dx, dy] = [(e.clientX - r.left - r.width / 2) / (r.width / 2), (e.clientY - r.top - r.height / 2) / (r.height / 2)];
    const far = Math.max(1, Math.hypot(dx, dy));
    setKnob({ x: dx / far, y: dy / far });
    steer(dx / far, dy / far);
  };
  const up = (e: Point) => {
    if (at.current?.id !== e.pointerId) return;
    at.current = null;
    setKnob(null);
    if (pad.kind === 'stick') steer(0, 0);
    else if (pad.kind !== 'look' && !pad.hold) press(false);
  };
  return (
    <div
      className={`pad live ${pad.kind}${down ? ' down' : ''}`} style={place(pad, scale)} role="button" aria-label={pad.kind === 'mouse' ? buttonName(pad.button) : pad.kind === 'look' ? t('視角') : pad.codes.map(codeName).join(' ')}
      onPointerDown={(e) => {
        e.preventDefault();
        if (at.current || !session.input.enabled) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        at.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
        if (pad.kind === 'stick') push(e);
        else if (pad.kind !== 'look') press(pad.hold ? !on.current : true);
      }}
      onPointerMove={(e) => {
        const from = at.current;
        if (from?.id !== e.pointerId) return;
        if (pad.kind === 'stick') return push(e);
        // A finger on a button aims too, as in any game for phones.
        if (pad.kind === 'key') return;
        const speed = 2 * prefs.speed;
        surface.current?.releaseAim();
        session.input.moveBy((e.clientX - from.x) * speed, (e.clientY - from.y) * speed, true);
        at.current = { id: from.id, x: e.clientX, y: e.clientY };
      }}
      onPointerUp={up} onPointerCancel={up} onContextMenu={(e) => e.preventDefault()}
    >
      <Face pad={pad} desk={false} />
      {pad.kind === 'stick' && <i className="knob" style={knob ? { translate: `${knob.x * 32 * (pad.size / 130) * scale}px ${knob.y * 32 * (pad.size / 130) * scale}px` } : undefined} />}
    </div>
  );
}

/** Moves the keys around, and says what they are. */
export function PadEditor({ start, surface, desk, onClose }: { start: PadSet; surface: Surface; desk: boolean; onClose(): void }) {
  const { storage, prefs } = useApp();
  const ref = useRef<HTMLDivElement>(null);
  const rect = useRect(ref, surface, desk);
  const scale = scaleOf(rect, desk);
  const [set, setSet] = useState(start);
  const [picked, setPicked] = useState<number | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [asking, setAsking] = useState(false);
  const drag = useRef<{ id: number; dx: number; dy: number } | null>(null);
  /** Just put down by a click: once it has its key, the next click puts down another. */
  const fresh = useRef(0);
  const pad = set.pads.find((p) => p.id === picked) ?? null;
  const change = (id: number, patch: Partial<Pad>) => setSet((s) => ({ ...s, pads: s.pads.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));
  const close = () => {
    storage.setPrefs({ pads: saveSet(prefs.pads, { ...set, name: set.name.trim() || start.name }) });
    onClose();
  };
  const add = (kind: PadKind, x = 0.5, y = 0.4) => {
    const p = newPad(nextId(set.pads), kind, x, y);
    setSet({ ...set, pads: [...set.pads, p] });
    setPicked(p.id);
    return p.id;
  };
  /** Beside the keys: lets go of the one that was picked, or puts a new one there. */
  const aside = (e: Point) => {
    fresh.current = 0;
    if (pad) return setPicked(null);
    const box = ref.current!.getBoundingClientRect();
    const [x, y] = [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height];
    if (desk && x >= 0 && x <= 1 && y >= 0 && y <= 1 && set.pads.length < MAX_PADS) fresh.current = add('key', x, y);
  };
  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => setAsking(false), 3000);
    return () => clearTimeout(timer);
  }, [asking]);
  // In a window the key itself says which one it is.
  const keyed = useRef((_e: KeyboardEvent) => {});
  keyed.current = (e) => {
    if (e.target instanceof HTMLInputElement && e.target.type === 'text') return;
    if (!pad || (pad.kind !== 'key' && pad.kind !== 'look') || !/^[A-Za-z0-9]{1,24}$/.test(e.code)) return;
    e.preventDefault();
    e.stopPropagation();
    change(pad.id, { codes: [e.code] });
    if (fresh.current === pad.id) setPicked(null);
    fresh.current = 0;
  };
  useEffect(() => {
    if (!desk) return;
    const listen = (e: KeyboardEvent) => keyed.current(e);
    window.addEventListener('keydown', listen, true);
    return () => window.removeEventListener('keydown', listen, true);
  }, [desk]);

  const move = (e: Point) => {
    const d = drag.current;
    const box = ref.current!.getBoundingClientRect();
    if (d) change(d.id, { x: Math.min(1, Math.max(0, (e.clientX - box.left) / box.width - d.dx)), y: Math.min(1, Math.max(0, (e.clientY - box.top) / box.height - d.dy)) });
  };
  // Its buttons press something only while the mouse turns the view; until then it is a finger like any other.
  const looks = set.pads.some((p) => p.kind === 'look');
  const kinds: [PadKind, string][] = [['key', t('按鍵')], ['stick', t('搖桿')], ...(desk && looks ? [] : [['look', t('視角')] as [PadKind, string]]), ...(desk && !looks ? [] : [['mouse', t('滑鼠')] as [PadKind, string]])];
  return (
    <>
      <div className="pad-shade" onPointerDown={aside} />
      <div className={`pads editing${desk ? ' on-picture' : ''}`} ref={ref} style={{ ...rect, '--pad-alpha': set.opacity } as CSSProperties}>
        {set.pads.map((p) => (
          <button
            key={p.id} className={`pad ${p.kind}${p.id === picked ? ' picked' : ''}`} style={place(p, scale)} aria-pressed={p.id === picked}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              const box = ref.current!.getBoundingClientRect();
              drag.current = { id: p.id, dx: (e.clientX - box.left) / box.width - p.x, dy: (e.clientY - box.top) / box.height - p.y };
              setPicked(p.id);
              fresh.current = 0;
            }}
            onPointerMove={move} onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)}
          >
            <Face pad={p} desk={desk} />
          </button>
        ))}
      </div>
      <div className="board pad-board sheeted" role="toolbar" aria-label={padsName(desk)}>
        <Cut round={14} />
        {pad ? (
          <div className="board-row">
            {pad.kind === 'stick' && <button className="key" onClick={() => change(pad.id, { codes: pad.codes[0] === 'KeyW' ? [...ARROWS] : [...WASD] })}>{pad.codes.map(codeName).join(' ')}</button>}
            {pad.kind === 'mouse' && <button className="key" onClick={() => change(pad.id, { button: BUTTONS[(BUTTONS.indexOf(pad.button) + 1) % 3]! })}>{buttonName(pad.button)}</button>}
            {(pad.kind === 'key' || (pad.kind === 'look' && desk)) && (desk
              ? <span className="pad-tell"><kbd>{codeName(pad.codes[0]!)}</kbd>{t('按一下要用的鍵')}</span>
              : <button className="key" onClick={() => setChoosing(true)}>{codeName(pad.codes[0]!)}</button>)}
            {(pad.kind === 'key' || pad.kind === 'mouse') && <button className={`key${pad.hold ? ' once' : ''}`} aria-pressed={pad.hold} onClick={() => change(pad.id, { hold: !pad.hold })}>{t('按住')}</button>}
            <input type="range" aria-label={t('大小')} title={t('大小')} min={PAD_SIZE.min} max={PAD_SIZE.max} value={pad.size} onChange={(e) => change(pad.id, { size: Number(e.target.value) })} />
            <button className="icon-btn" aria-label={t('刪除')} title={t('刪除')} onClick={() => setSet({ ...set, pads: set.pads.filter((p) => p !== pad) })}><Icon name="trash" /></button>
          </div>
        ) : (
          <>
            <div className="board-row">
              {set.pads.length < MAX_PADS && kinds.map(([kind, name]) => <button className="key" key={kind} onClick={() => add(kind)}>＋ {name}</button>)}
              {desk && <span className="pad-tell">{t('或點畫面加上按鍵')}</span>}
            </div>
            <div className="board-row">
              <input type="text" className="pad-name" aria-label={t('名稱')} maxLength={30} value={set.name} onChange={(e) => setSet({ ...set, name: e.target.value })} />
              <input type="range" aria-label={t('不透明度')} title={t('不透明度')} min={0.2} max={1} step={0.05} value={set.opacity} onChange={(e) => setSet({ ...set, opacity: Number(e.target.value) })} />
              <button className={`icon-btn${asking ? ' asking' : ''}`} aria-label={asking ? t('再按一次刪除') : t('刪除這一組')} title={t('刪除這一組')} onClick={() => {
                if (!asking) return setAsking(true);
                storage.setPrefs({ pads: dropSet(prefs.pads, set.id) });
                onClose();
              }}><Icon name="trash" /></button>
            </div>
          </>
        )}
        <Btn kind="go" onClick={close}>{t('完成')}</Btn>
      </div>
      {choosing && pad && (
        <Sheet title={t('選擇按鍵')} onClose={() => setChoosing(false)}>
          <div className="pad-codes">
            {PAD_CODES.map((c) => (
              <button key={c} className={`key${c === pad.codes[0] ? ' once' : ''}`} onClick={() => {
                change(pad.id, { codes: [c] });
                setChoosing(false);
              }}>{codeName(c)}</button>
            ))}
          </div>
        </Sheet>
      )}
    </>
  );
}
