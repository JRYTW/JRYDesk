import { t } from '@jrydesk/i18n';
import { useLayoutEffect, useRef, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons.tsx';
import { Btn, Cut } from './paper.tsx';

interface SheetProps {
  title: string;
  onClose(): void;
  onBack?: (() => void) | undefined;
  children: ReactNode;
  /** Fixed height, for contents that scroll by themselves. */
  tall?: boolean;
}

/** The open ones, the front one last. */
const modals: HTMLElement[] = [];

/** Everything in #root and every earlier sheet is out of reach while the calling component is mounted. The focus comes back afterwards. */
export function useModal(ref: { current: HTMLElement | null }): void {
  useLayoutEffect(() => {
    const root = document.getElementById('root')!;
    const before = document.activeElement as HTMLElement | null;
    const mine = ref.current!;
    const reach = () => {
      root.inert = modals.length > 0;
      modals.forEach((m, i) => (m.inert = i < modals.length - 1));
    };
    modals.push(mine);
    reach();
    mine.focus({ preventScroll: true });
    return () => {
      modals.splice(modals.indexOf(mine), 1);
      reach();
      before?.focus?.({ preventScroll: true });
    };
  }, [ref]);
}

const AWAY_PX = 110;
const AWAY_SPEED = 0.6;

/** A finger pulls a sheet down by its head, as on the phone itself. */
function usePull(sheet: { current: HTMLElement | null }, onAway: () => void) {
  const from = useRef<{ y: number; at: number; pulled: boolean } | null>(null);
  const end = (e: PointerEvent, away: boolean) => {
    const start = from.current;
    from.current = null;
    if (!start?.pulled) return;
    const y = e.clientY - start.y;
    if (away && (y > AWAY_PX || (y > 24 && y / (e.timeStamp - start.at) > AWAY_SPEED))) return onAway();
    sheet.current!.style.transition = 'translate .25s cubic-bezier(.2, .8, .2, 1)';
    sheet.current!.style.translate = '';
  };
  return {
    onPointerDown: (e: PointerEvent) => {
      // In landscape the sheet comes from the side.
      if (e.pointerType === 'mouse' || !e.isPrimary || matchMedia('(orientation: landscape) and (max-height: 600px)').matches) return;
      from.current = { y: e.clientY, at: e.timeStamp, pulled: false };
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const start = from.current;
      if (!start) return;
      const y = e.clientY - start.y;
      if (!start.pulled) {
        if (Math.abs(y) < 8) return;
        start.pulled = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        sheet.current!.style.transition = 'none';
      }
      sheet.current!.style.translate = `0 ${Math.max(0, y)}px`;
    },
    onPointerUp: (e: PointerEvent) => end(e, true),
    onPointerCancel: (e: PointerEvent) => end(e, false),
  };
}

/** Sheet of paper from the lower edge, or from the side in landscape. */
export function Sheet({ title, onClose, onBack, children, tall }: SheetProps) {
  const ref = useRef<HTMLDivElement>(null);
  useModal(ref);
  const pull = usePull(ref, onClose);
  return createPortal(
    <div className="sheet-layer">
      <div className="scrim" onClick={onClose} />
      <div
        ref={ref}
        className={`sheet sheeted${tall ? ' tall' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={(e) => e.key === 'Escape' && !e.nativeEvent.isComposing && onClose()}
      >
        <Cut round={22} />
        <header className="sheet-head" {...pull}>
          {onBack && (
            <button className="icon-btn" aria-label={t('返回')} title={t('返回')} onClick={onBack}>
              <Icon name="back" />
            </button>
          )}
          <h2>{title}</h2>
          <button className="icon-btn" aria-label={t('關閉')} title={t('關閉')} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <div className="sheet-body">{children}</div>
      </div>
    </div>,
    document.getElementById('overlays')!,
  );
}

interface AskProps {
  question: string;
  yes: string;
  onYes(): void;
  onClose(): void;
}

/** A question in the middle of the screen before something that cannot be taken back with one tap. */
export function Ask({ question, yes, onYes, onClose }: AskProps) {
  const ref = useRef<HTMLDivElement>(null);
  useModal(ref);
  return createPortal(
    <div className="sheet-layer centred">
      <div className="scrim" onClick={onClose} />
      <div
        ref={ref} className="ask sheeted" role="alertdialog" aria-modal="true" aria-label={question} tabIndex={-1}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <Cut round={22} />
        <h2>{question}</h2>
        <div className="pair">
          <Btn onClick={onClose}>{t('取消')}</Btn>
          <Btn
            kind="stop"
            onClick={() => {
              onClose();
              onYes();
            }}
          >
            {yes}
          </Btn>
        </div>
      </div>
    </div>,
    document.getElementById('overlays')!,
  );
}
