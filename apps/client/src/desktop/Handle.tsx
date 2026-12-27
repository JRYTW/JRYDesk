import { t } from '@jrydesk/i18n';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app.ts';
import { Signal } from '../ui/controls.tsx';
import { Icon } from '../ui/icons.tsx';
import { Cut } from '../ui/paper.tsx';
import { useElapsed, useTimeLeft } from '../ui/tools.tsx';
import type { Quality } from '../ui/views.tsx';

const REST_MS = 2000;
/** How near the upper edge, and how far to the side, the pointer counts as coming for the handle. */
const NEAR = { in: 14, out: 44, side: 130 };
const STEP = 0.05;
const clamp = (v: number): number => Math.min(0.95, Math.max(0.05, v));

/**
 * All that is left of the toolbar in full screen. It opens by a click, never by the pointer alone: maximised windows of the other
 * computer have their title bars and tabs up here. For the same reason it fades to a thin line, and can be moved aside.
 */
export function Handle({ quality, onOpen }: { quality: Quality; onOpen(): void }) {
  const { state, prefs, storage } = useApp();
  const ref = useRef<HTMLButtonElement>(null);
  const [near, setNear] = useState(true);
  const [moved, setMoved] = useState<number | null>(null);
  const drag = useRef<{ x: number; moved: boolean } | null>(null);
  const at = moved ?? prefs.handleAt;
  const since = state.recording?.since;
  const time = useElapsed(since);
  const left = useTimeLeft();
  const poor = quality === 'poor' && state.phase === 'connected';
  const matters = since !== undefined || left !== null || poor;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let coming = true;
    const rest = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setNear(false), REST_MS);
    };
    const move = (e: PointerEvent) => {
      // Not while something is dragged: windows of the PC are dropped at its upper edge to maximise them.
      if (drag.current || (e.buttons !== 0 && !coming)) return;
      const box = ref.current!.getBoundingClientRect();
      const side = Math.abs(e.clientX - (box.left + box.width / 2));
      coming = side < NEAR.side && e.clientY < (coming ? NEAR.out : NEAR.in);
      if (!coming) return;
      setNear(true);
      rest();
    };
    rest();
    window.addEventListener('pointermove', move);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', move);
    };
  }, []);

  const place = (x: number) => clamp(x / innerWidth);
  return (
    <button
      ref={ref}
      className={`desk-handle sheeted${near || moved !== null ? ' near' : ''}${matters ? ' matters' : ''}`}
      style={{ left: `clamp(7rem, ${at * 100}%, calc(100% - 7rem))` }}
      aria-label={t('顯示工具列')}
      title={near ? 'Ctrl+Alt+Home' : undefined}
      aria-keyshortcuts="Control+Alt+Home"
      // The stage keeps the focus.
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        drag.current = { x: e.clientX, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        d.moved ||= Math.abs(e.clientX - d.x) > 5;
        if (d.moved) setMoved(place(e.clientX));
      }}
      onPointerUp={(e) => {
        if (drag.current?.moved) storage.setPrefs({ handleAt: place(e.clientX) });
        setMoved(null);
      }}
      onPointerCancel={() => {
        drag.current = null;
        setMoved(null);
      }}
      onClick={() => {
        const dragged = drag.current?.moved;
        drag.current = null;
        if (!dragged) onOpen();
      }}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowLeft' ? -STEP : e.key === 'ArrowRight' ? STEP : 0;
        if (step) storage.setPrefs({ handleAt: clamp(prefs.handleAt + step) });
      }}
    >
      <Cut round={9} />
      {matters ? (
        <>
          {since !== undefined && (
            <span className="handle-rec digits">
              <i />
              {time}
            </span>
          )}
          {left !== null && <span className="digits">{t('剩 {n} 分鐘', { n: left })}</span>}
          {poor && (
            <span>
              <Signal quality="poor" />
              {t('網路不穩')}
            </span>
          )}
        </>
      ) : (
        <span className="handle-name">{state.hostName}</span>
      )}
      <Icon name="chevron" />
    </button>
  );
}
