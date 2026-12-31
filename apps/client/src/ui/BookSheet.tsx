import { t } from '@jrydesk/i18n';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useApp } from '../app.ts';
import { copyText } from '../lib/env.ts';
import { dateText } from '../lib/text.ts';
import { bookErrorText, type BookSync } from '../session/book.ts';
import { useConfirm } from './hooks.ts';
import { Icon } from './icons.tsx';
import { Btn } from './paper.tsx';
import { Sheet } from './Sheet.tsx';

/** The list of computers on all devices of the user. */
export function BookSheet({ joining = '', onClose, onScan }: { joining?: string; onClose(): void; onScan(): void }) {
  const { book } = useApp();
  return (
    <Sheet title={t('同步電腦清單')} onClose={onClose}>
      {book && <Book book={book} joining={joining} onScan={onScan} />}
    </Sheet>
  );
}

function Book({ book, joining, onScan }: { book: BookSync; joining: string; onScan(): void }) {
  const state = useSyncExternalStore(book.subscribe, book.state);
  return (
    <div className="stack">
      {state.error && (
        <p className="notice bad" role="alert">
          {bookErrorText(state.error)}
        </p>
      )}
      {state.key ? <On book={book} syncKey={state.key} link={state.link!} busy={state.busy} at={state.at} account={state.account} /> : <Off book={book} busy={state.busy} joining={joining} onScan={onScan} />}
    </div>
  );
}

/** `joining`: a code that was scanned. Whoever scans has not asked to share the list yet, so it only waits in the field. */
function Off({ book, busy, joining, onScan }: { book: BookSync; busy: boolean; joining: string; onScan(): void }) {
  const [text, setText] = useState(joining);
  return (
    <>
      <p className="muted">
        {t('清單會加密同步，不含密碼。')}
      </p>
      <Btn kind="go" className="wide" disabled={busy} onClick={() => void book.create()}>
        {busy ? t('處理中…') : t('開始同步')}
      </Btn>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void book.join(text);
        }}
      >
        <label className="field">
          <span>{t('已經在別的裝置開始了？')}</span>
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('輸入或貼上同步碼')}
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            maxLength={300}
            enterKeyHint="go"
          />
        </label>
        <Btn className="wide" type="submit" disabled={busy || !text.trim()}>
          {t('加入同步')}
        </Btn>
        <Btn className="wide" onClick={onScan}>
          <Icon name="scan" />
          {t('掃描同步碼')}
        </Btn>
      </form>
    </>
  );
}

function On({ book, syncKey, link, busy, at, account }: { book: BookSync; syncKey: string; link: string; busy: boolean; at: number; account: boolean }) {
  const { session } = useApp();
  const [shown, setShown] = useState(false);
  const [asking, erase] = useConfirm(() => void book.erase());
  return (
    <>
      <p role="status">
        <strong>{busy ? t('正在同步…') : at ? t('上次同步：{time}', { time: dateText(at, { dateStyle: 'short', timeStyle: 'short' }) }) : t('尚未同步')}</strong>
      </p>
      <p className="muted">{account ? t('登入同一個帳戶的裝置會有相同的清單') : t('在其他裝置掃描或輸入同步碼')}</p>
      {account ? null : shown ? (
        <div className="sync-code">
          <QrCode text={link} />
          <p className="clip digits">{syncKey}</p>
          <Btn className="wide" onClick={async () => session.toast((await copyText(syncKey)) ? t('已複製同步碼') : t('無法複製（PD-812）'))}>
            {t('複製同步碼')}
          </Btn>
        </div>
      ) : (
        <Btn className="wide" onClick={() => setShown(true)}>
          {t('顯示同步碼')}
        </Btn>
      )}
      <Btn kind="go" className="wide" disabled={busy} onClick={() => void book.sync()}>
        {t('立即同步')}
      </Btn>
      {!account && <div className="links">
        <button className="link" onClick={() => book.stop()}>
          {t('停止同步')}
        </button>
        <button className="link bad" disabled={busy} onClick={erase}>
          {asking ? t('確定刪除？') : t('刪除伺服器上的資料')}
        </button>
      </div>}
    </>
  );
}

function QrCode({ text }: { text: string }) {
  const [code, setCode] = useState<{ size: number; d: string } | null>(null);
  useEffect(() => {
    let live = true;
    // Only needed here, so it is not part of the first load.
    void import('qrcode').then(({ default: qr }) => {
      const { size, data } = qr.create(text, { errorCorrectionLevel: 'M' }).modules;
      let d = '';
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (data[y * size + x]) d += `M${x} ${y}h1v1h-1z`;
      if (live) setCode({ size, d });
    });
    return () => {
      live = false;
    };
  }, [text]);
  return (
    <svg className="qr" viewBox={code ? `-3 -3 ${code.size + 6} ${code.size + 6}` : '0 0 1 1'} role="img" aria-label={t('同步碼的 QR code')}>
      {code && <path d={code.d} />}
    </svg>
  );
}
