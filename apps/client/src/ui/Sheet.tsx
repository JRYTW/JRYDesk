import { t } from '@jrydesk/i18n';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons.tsx';
import { Cut } from './paper.tsx';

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

/** Sheet of paper from the lower edge, or from the side in landscape. */
export function Sheet({ title, onClose, onBack, children, tall }: SheetProps) {
  const ref = useRef<HTMLDivElement>(null);
  useModal(ref);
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
        <header className="sheet-head">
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
