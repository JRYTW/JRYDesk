import { t } from '@jrydesk/i18n';
import { useEffect, useRef, useState, type Ref, type RefObject } from 'react';
import { Icon, type IconName } from './icons.tsx';
import { Cut } from './paper.tsx';
import type { RemoteSurface } from './surface.ts';

const REPEAT_AFTER_MS = 400;
const REPEAT_MS = 90;

/** What the gestures do, as buttons at the place of the cursor: for those who cannot hold, drag or use several fingers. */
export function MouseRow({ ref, surface, onHide }: { ref: Ref<HTMLDivElement>; surface: RefObject<RemoteSurface | null>; onHide(): void }) {
  const [held, setHeld] = useState(false);
  const holding = useRef(false);
  const hold = (on: boolean) => {
    if (holding.current === on) return;
    holding.current = on;
    setHeld(on);
    surface.current?.hold(on);
  };
  // A button must not stay pressed on the PC when this goes away.
  useEffect(() => {
    const s = surface.current;
    return () => void (holding.current && s?.hold(false));
  }, [surface]);
  const click = (label: string, run: () => void) => (
    <button className="key" onClick={() => {
      hold(false);
      run();
    }}>
      {label}
    </button>
  );
  return (
    <div className="key-row sheeted" ref={ref} role="toolbar" aria-label={t('滑鼠按鈕')} onMouseDown={(e) => e.preventDefault()}>
      <Cut round={0} />
      <div className="keys wrap">
        {click(t('左鍵'), () => surface.current?.click('left'))}
        {click(t('雙擊'), () => surface.current?.click('left', 2))}
        {click(t('右鍵'), () => surface.current?.click('right'))}
        {click(t('中鍵'), () => surface.current?.click('middle'))}
        <button className={`key${held ? ' once' : ''}`} aria-pressed={held} onClick={() => hold(!held)}>
          {t('按住')}
        </button>
        <Repeat icon="up" label={t('往上捲動')} run={() => surface.current?.scrollBy(-120)} />
        <Repeat icon="down" label={t('往下捲動')} run={() => surface.current?.scrollBy(120)} />
        <Repeat icon="zoomIn" label={t('放大畫面')} run={() => surface.current?.zoomBy(1.15)} />
        <Repeat icon="zoomOut" label={t('縮小畫面')} run={() => surface.current?.zoomBy(1 / 1.15)} />
      </div>
      <button className="key hide" aria-label={t('關閉')} title={t('關閉')} onClick={onHide}>
        <Icon name="close" />
      </button>
    </div>
  );
}

function Repeat({ icon, label, run }: { icon: IconName; label: string; run(): void }) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const repeated = useRef(false);
  const stop = () => clearTimeout(timer.current);
  useEffect(() => stop, []);
  return (
    <button
      className="key" aria-label={label} title={label}
      onClick={() => {
        if (!repeated.current) run();
        repeated.current = false;
      }}
      onPointerDown={() => {
        repeated.current = false;
        const again = () => {
          repeated.current = true;
          run();
          timer.current = setTimeout(again, REPEAT_MS);
        };
        timer.current = setTimeout(again, REPEAT_AFTER_MS);
      }}
      onPointerUp={stop} onPointerCancel={stop} onPointerLeave={stop} onContextMenu={(e) => e.preventDefault()}
    >
      <Icon name={icon} />
    </button>
  );
}
