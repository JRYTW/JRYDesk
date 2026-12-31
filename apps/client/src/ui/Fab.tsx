import { t } from '@jrydesk/i18n';
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { onViewportChange, safeInsets } from '../lib/viewport.ts';
import { FanDrag, LEAF, TWIG, fanCrowded, fanPlace, twigAt, twigs, type Area } from './fan.ts';
import { useConfirm } from './hooks.ts';
import { Icon, Logo, type IconName } from './icons.tsx';
import { Cut, LeafShape } from './paper.tsx';

const SIZE = 56;
const GAP = 8;
const HOLD_MS = 420;
const IDLE_MS = 3500;
/** Remembered while the page lives: which side, and how far down (0..1). */
let place = { right: true, y: 0.62 };

export interface FanItem {
  icon: IconName;
  label: string;
  /** The PC does not allow it; a tap explains why. */
  off?: boolean;
  /** Turns the leaf over to this question first. */
  ask?: string;
  onPick(): void;
  /** What a finger can go on to from this leaf; a tap shows them first. */
  twigs?: { label: string; name: string; on: boolean; onPick(): void }[];
}

interface FabProps {
  unread?: number;
  /** Height of the key row above the on-screen keyboard. */
  raised?: number;
  /** Exactly five, from top to bottom. */
  items: FanItem[];
  open: boolean;
  onOpen(open: boolean): void;
  onMore(): void;
  /** The fan has no room above the keyboard. */
  onCrowded?(): void;
}

/** The floating button: drag to move, it settles at the nearest side. A tap or a long press opens five paper leaves; after a long press the same finger can go on to one. */
export function Fab({ unread = 0, raised = 0, items, open, onOpen, onMore, onCrowded }: FabProps) {
  const button = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; dx: number; dy: number; x0: number; y0: number; moved: boolean } | null>(null);
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const swallow = useRef(false);
  const reach = useRef<{ id: number; drag: FanDrag } | null>(null);
  const leaves = useRef<(HTMLButtonElement | null)[]>([]);
  const [hot, setHot] = useState<number | null>(null);
  const [grown, setGrown] = useState<number | null>(null);
  const [tip, setTip] = useState<number | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [idle, setIdle] = useState(false);
  const [, refresh] = useState(0);
  useEffect(() => onViewportChange(() => refresh((n) => n + 1)), []);
  useEffect(() => () => clearTimeout(hold.current), []);
  useEffect(() => {
    if (!open) [setGrown, setTip, setHot].forEach((f) => f(null));
  }, [open]);
  useEffect(() => {
    setIdle(false);
    if (open || pos) return;
    const t = setTimeout(() => setIdle(true), IDLE_MS);
    return () => clearTimeout(t);
  }, [open, pos, unread]);

  const s = safeInsets();
  const kb = parseInt(document.documentElement.style.getPropertyValue('--kb')) || 0;
  const free: Area = {
    x0: s.left + GAP, x1: innerWidth - s.right - GAP, y0: s.top + GAP, y1: innerHeight - Math.max(s.bottom, raised ? kb + raised : kb) - GAP,
  };
  const a = { x0: free.x0, x1: free.x1 - SIZE, y0: free.y0, y1: free.y1 - SIZE };
  const at = pos ?? { x: place.right ? a.x1 : a.x0, y: a.y0 + place.y * Math.max(0, a.y1 - a.y0) };
  const fan = fanPlace({ x: at.x + SIZE / 2, y: at.y + SIZE / 2 }, place.right, free);
  const shown = open ? { x: fan.x - SIZE / 2, y: fan.y - SIZE / 2 } : at;

  const branch = (leaf: number | null) => (leaf === null || !items[leaf]?.twigs ? [] : twigs(fan, leaf, items[leaf].twigs.length, place.right));
  const aim = (e: PointerEvent): { leaf: number | null; twig: number | null } => {
    const twig = grown === null ? null : twigAt(fan, branch(grown), e.clientX, e.clientY);
    const leaf = reach.current!.drag.move(fan, e.clientX, e.clientY, e.timeStamp);
    return twig === null ? { leaf, twig } : { leaf: grown, twig };
  };
  const pick = (i: number) => {
    if (!items[i]!.twigs || grown === i) return items[i]!.onPick();
    setGrown(i);
  };
  const show = () => {
    if (fanCrowded(free)) onCrowded?.();
    onOpen(true);
  };
  const finish = (e: PointerEvent) => {
    clearTimeout(hold.current);
    if (reach.current?.id === e.pointerId) {
      const { leaf, twig } = e.type === 'pointerup' && open ? aim(e) : { leaf: null, twig: null };
      reach.current = null;
      setHot(null);
      setTip(null);
      if (twig !== null) {
        const there = items[leaf!]!.twigs![twig]!;
        if (!there.on) {
          there.onPick();
          onOpen(false);
        }
      } else if (leaf !== null && !items[leaf]!.twigs) leaves.current[leaf]?.click();
    }
    const d = drag.current;
    drag.current = null;
    if (!d?.moved || !pos) return;
    swallow.current = true;
    place = { right: pos.x + SIZE / 2 > innerWidth / 2, y: Math.min(1, Math.max(0, (pos.y - a.y0) / Math.max(1, a.y1 - a.y0))) };
    setPos(null);
  };

  return (
    <div className={`palm${open ? ' open' : ''}${idle && !open ? ' idle' : ''}`} onKeyDown={(e) => {
      if (e.key !== 'Escape' || !open) return;
      e.stopPropagation();
      onOpen(false);
      button.current?.focus();
    }}>
      {open && <div className="palm-away" onPointerDown={(e) => e.preventDefault()} onClick={() => onOpen(false)} />}
      {open && (
        <div className="fan" role="group" aria-label={t('選單')} style={{ transform: `translate3d(${fan.x}px, ${fan.y}px, 0)` }}>
          {items.map((item, i) => (
            <Leaf key={item.label} item={item} pick={() => pick(i)} index={i} at={fan.leaves[i]!} scale={fan.scale} hot={hot === null ? undefined : hot === i}
              button={(el) => void (leaves.current[i] = el)} />
          ))}
          {grown !== null && branch(grown).map((at, i) => {
            const twig = items[grown]!.twigs![i]!;
            return (
              <button
                key={twig.name + i} className={`twig sheeted${tip === i && !twig.on ? ' hot' : ''}`} aria-label={twig.name} aria-pressed={twig.on} disabled={twig.on}
                style={{ left: at.x, top: at.y, width: TWIG.size, height: TWIG.size, margin: -TWIG.size / 2, '--i': i } as CSSProperties}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  twig.onPick();
                  onOpen(false);
                }}
              >
                <Cut round={TWIG.size / 2} />
                <span>{twig.label}</span>
              </button>
            );
          })}
        </div>
      )}
      <button
        ref={button}
        className={`fab sheeted${pos ? ' dragging' : ''}`}
        style={{ transform: `translate3d(${shown.x}px, ${shown.y}px, 0)` }}
        aria-label={open ? t('更多，打開完整面板') : unread ? t('打開選單，{unread} 則未讀訊息', { unread }) : t('打開選單')}
        aria-expanded={open}
        aria-keyshortcuts="Control+Alt+Home"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !open) return button.current?.blur();
          // What dragging does.
          const dy = e.key === 'ArrowDown' ? 0.1 : e.key === 'ArrowUp' ? -0.1 : 0;
          if (open || (!dy && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
          place = { right: dy ? place.right : e.key === 'ArrowRight', y: Math.min(1, Math.max(0, place.y + dy)) };
          refresh((n) => n + 1);
        }}
        // Keeps the focus, and with it the on-screen keyboard, where it is.
        onMouseDown={(e) => e.preventDefault()}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          swallow.current = false;
          reach.current = null;
          setIdle(false);
          if (open || e.button !== 0) return;
          drag.current = { id: e.pointerId, dx: e.clientX - at.x, dy: e.clientY - at.y, x0: e.clientX, y0: e.clientY, moved: false };
          button.current!.setPointerCapture(e.pointerId);
          const { pointerId: id, clientX: x, clientY: y } = e;
          hold.current = setTimeout(() => {
            drag.current = null;
            reach.current = { id, drag: new FanDrag(x, y, performance.now()) };
            swallow.current = true;
            show();
          }, HOLD_MS);
        }}
        onPointerMove={(e) => {
          if (reach.current?.id === e.pointerId && open) {
            const { leaf, twig } = aim(e);
            setHot(leaf);
            setTip(twig);
            if (leaf !== null) setGrown(items[leaf]!.twigs ? leaf : null);
            return;
          }
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          d.moved ||= Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > 8;
          if (!d.moved) return;
          clearTimeout(hold.current);
          setPos({ x: Math.min(a.x1, Math.max(a.x0, e.clientX - d.dx)), y: Math.min(a.y1, Math.max(a.y0, e.clientY - d.dy)) });
        }}
        onPointerUp={finish}
        onPointerCancel={finish}
        onClick={() => {
          // A drag and a long press end with a click too.
          if (swallow.current) swallow.current = false;
          else if (open) onMore();
          else show();
        }}
      >
        <Cut round={26} />
        {open ? (
          <span className="fab-more">
            <Icon name="more" />
            {t('更多')}
          </span>
        ) : (
          <Logo />
        )}
        {unread > 0 && <span className="badge">{unread > 99 ? '99+' : unread}</span>}
      </button>
    </div>
  );
}

function Leaf({ item, pick, index, at, scale, hot, button }: {
  item: FanItem;
  pick(): void;
  index: number;
  at: { angle: number; x: number; y: number };
  scale: number;
  /** Whether a finger on its way is over this leaf; undefined when there is none. */
  hot: boolean | undefined;
  button(el: HTMLButtonElement | null): void;
}) {
  const [asking, confirm] = useConfirm(pick);
  return (
    <button
      ref={button}
      className={`leaf${hot ? ' hot' : hot === false ? ' faint' : ''}${index % 2 ? ' odd' : ''}${item.ask ? ' danger' : ''}${asking ? ' asking' : ''}${item.off ? ' off' : ''}`}
      style={{ left: at.x, top: at.y, '--i': index, '--from': `${-at.x}px, ${-at.y}px` } as CSSProperties}
      aria-disabled={item.off}
      onMouseDown={(e) => e.preventDefault()}
      onClick={item.ask ? confirm : pick}
    >
      <span className="leaf-paper" style={{ left: '50%', top: '50%', transform: `translate(${-at.x}px, ${-at.y}px)` }} aria-hidden="true">
        <LeafShape angle={at.angle} length={LEAF.length * scale} width={LEAF.width * scale} />
      </span>
      <span className="leaf-text">
        <Icon name={item.icon} />
        <span aria-live={item.ask ? 'assertive' : undefined}>{asking ? item.ask : item.label}</span>
      </span>
    </button>
  );
}
