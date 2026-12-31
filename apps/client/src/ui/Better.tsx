import { t } from '@jrydesk/i18n';
import { useRef } from 'react';
import { createPortal } from 'react-dom';
import type { BetterWay } from '../lib/env.ts';
import { Btn } from './paper.tsx';
import { useModal } from './Sheet.tsx';

const SITE = 'https://desk.jrytw.com/';
const LATEST = 'https://github.com/JRYTW/JRYDesk/releases/latest/download/';

/** This page is for iPhone and iPad. Everywhere else there is something better, but nobody has to take it. */
export function Better({ way, onStay }: { way: BetterWay; onStay(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useModal(ref);
  const title = t('使用 JRYDesk 程式');
  return createPortal(
    <div ref={ref} className="better" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
      <div className="better-card">
        <img src="/icon.svg" alt="" width="76" height="76" />
        <h1>{title}</h1>
        <p className="muted">{way === 'other' ? t('比網頁版更順、更穩定。') : t('比網頁版更順、更穩定，也能讓別人連到這台裝置。')}</p>
        {way !== 'other' && (
          <a className="btn main wide" href={LATEST + (way === 'android' ? 'JRYDesk.apk' : 'JRYDesk-Setup.exe')} rel="noopener noreferrer">
            {way === 'android' ? t('下載 APK') : t('下載 Windows 版')}
          </a>
        )}
        <a className={`btn wide${way === 'other' ? ' main' : ''}`} href={SITE} rel="noopener noreferrer">
          {t('前往官方網站')}
        </a>
        <Btn className="wide quiet" onClick={onStay}>
          {t('繼續使用網頁版')}
        </Btn>
      </div>
    </div>,
    document.getElementById('overlays')!,
  );
}
