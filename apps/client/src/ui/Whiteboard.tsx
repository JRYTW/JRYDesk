import { t } from '@jrydesk/i18n';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useApp } from '../app.ts';
import { radioKeys } from './controls.tsx';
import { Pen, type PenStyle } from '../input/pen.ts';
import { Icon } from './icons.tsx';
import { Ink } from './ink.ts';
import { Btn, Cut } from './paper.tsx';
import type { RemoteSurface } from './surface.ts';

const COLORS = ['#e5352b', '#ff8a1f', '#ffd21f', '#1fa85a', '#1f6fe5', '#111111'] as const;
const colorNames = () => [t('紅色'), t('橘色'), t('黃色'), t('綠色'), t('藍色'), t('黑色')];
const widthNames = () => [t('細'), t('中'), t('粗')];
/** Fractions of the display height, fine to thick. */
const PENS = [0.0025, 0.005, 0.01] as const;
const MARKERS = [0.022, 0.035, 0.055] as const;
/** Remembered while the page lives. */
let last = { color: 0, width: 1, marker: false };

/** Pens over the picture. Everyone sees the strokes, because the PC draws them on its own screen. */
export function Whiteboard({ surface, onClose }: { surface: RefObject<RemoteSurface | null>; onClose(): void }) {
  const { session } = useApp();
  const [tool, setTool] = useState(last);
  const [asking, setAsking] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const style = (s: typeof tool): PenStyle => ({ color: COLORS[s.color]!, width: (s.marker ? MARKERS : PENS)[s.width]! });
  const [pen] = useState(() => new Pen(style(last), (m) => session.draw(m)));
  useLayoutEffect(() => {
    const s = surface.current!;
    const ink = new Ink(canvas.current!, s.view, pen, () => Math.max(300, (session.state().rttMs ?? 0) * 1.5 + 250));
    s.setPen(pen);
    return () => {
      s.setPen(null);
      ink.dispose();
    };
  }, [surface, pen, session]);
  useEffect(() => {
    if (!asking) return;
    const t = setTimeout(() => setAsking(false), 3000);
    return () => clearTimeout(t);
  }, [asking]);
  const pick = (patch: Partial<typeof tool>) => {
    last = { ...last, ...patch };
    setTool(last);
    pen.style = style(last);
  };
  return (
    <>
      <canvas className="ink" ref={canvas} aria-hidden="true" />
      <div className="board sheeted" role="toolbar" aria-label={t('白板')} onMouseDown={(e) => e.preventDefault()}>
        <Cut round={14} />
        <div className="board-row" role="radiogroup" aria-label={t('顏色')} onKeyDown={radioKeys}>
          {COLORS.map((color, i) => (
            <button key={color} role="radio" aria-checked={i === tool.color} tabIndex={i === tool.color ? 0 : -1} aria-label={colorNames()[i]} title={colorNames()[i]} className="ink-color" onClick={() => pick({ color: i })}>
              <i style={{ background: color }} />
            </button>
          ))}
        </div>
        <div className="board-row">
          <div className="board-row" role="radiogroup" aria-label={t('粗細')} onKeyDown={radioKeys}>
          {widthNames().map((name, i) => (
            <button key={i} role="radio" aria-checked={i === tool.width} tabIndex={i === tool.width ? 0 : -1} aria-label={name} title={name} className="ink-width" onClick={() => pick({ width: i })}>
              <i style={{ height: 3 + i * 4 }} />
            </button>
          ))}
          </div>
          <button className="ink-width" aria-pressed={tool.marker} aria-label={t('螢光筆')} title={t('螢光筆')} onClick={() => pick({ marker: !tool.marker })}>
            <Icon name="marker" />
          </button>
        </div>
        <div className="board-row">
          <button className="icon-btn" aria-label={t('復原')} title={t('復原')} onClick={() => pen.undo()}>
            <Icon name="undo" />
          </button>
          <button
            className={`icon-btn${asking ? ' asking' : ''}`}
            aria-label={asking ? t('再按一次清除全部') : t('清除')}
            title={t('清除我畫的')}
            onClick={() => {
              if (asking) pen.clear();
              setAsking(!asking);
            }}
          >
            <Icon name="trash" />
          </button>
          <Btn kind="go" onClick={onClose}>
            {t('完成')}
          </Btn>
        </div>
      </div>
    </>
  );
}
