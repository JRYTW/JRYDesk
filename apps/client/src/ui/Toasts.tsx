import { t } from '@jrydesk/i18n';
import { createPortal } from 'react-dom';
import { useApp } from '../app.ts';
import { copyText, formatBytes } from '../lib/env.ts';
import type { Transfer } from '../session/files.ts';
import { Icon } from './icons.tsx';
import { Cut } from './paper.tsx';

export function Toasts() {
  const { session, state } = useApp();
  const moving = state.files.transfers.filter((x) => x.from !== 'files' && (x.state === 'active' || x.state === 'waiting'));
  return createPortal(
    <div className="toasts" role="status" onMouseDown={(e) => e.preventDefault()}>
      {moving.map((x) => (
        <Moving key={x.id} transfer={x} />
      ))}
      {state.toasts.map((x) => (
        <div className={`toast sheeted${x.stay ? ' stay' : ''}`} key={x.id}>
          <Cut round={12} />
          <span>{x.text}</span>
          <span className="toast-actions">
            {x.copy !== undefined && (
              <button
                className="link"
                onClick={async () => {
                  const ok = await copyText(x.copy!);
                  session.dismissToast(x.id);
                  session.toast(ok ? t('已複製') : t('無法複製（PD-812）'));
                }}
              >
                {t('複製')}
              </button>
            )}
            {x.actions?.map((a) => (
              <button
                key={a.label}
                className="link"
                onClick={() => {
                  a.run();
                  // What waits for the user stays: opening it is no reason not to save it as well.
                  if (!x.stay) session.dismissToast(x.id);
                }}
              >
                {a.label}
              </button>
            ))}
            <button className="icon-btn" aria-label={t('關閉通知')} title={t('關閉通知')} onClick={() => session.dismissToast(x.id)}>
              <Icon name="close" />
            </button>
          </span>
        </div>
      ))}
    </div>,
    document.getElementById('overlays')!,
  );
}

/** Something on its way between the clipboards, or from the printer. Small ones are through before this shows. */
function Moving({ transfer: x }: { transfer: Transfer }) {
  const { session, state } = useApp();
  const what = x.from === 'print' ? t('列印文件') : t('剪貼簿');
  const sending = state.clip.sending?.transfer === x.id;
  return (
    <div className="toast moving sheeted">
      <Cut round={12} />
      <span>
        {x.kind === 'upload' ? t('正在傳到剪貼簿：{name}', { name: x.name }) : t('正在取回{what}：{name}', { what, name: x.name })}
        <small className="muted">{x.state === 'waiting' ? t('等待重新連線') : `${formatBytes(x.done)} / ${formatBytes(x.size)}`}</small>
        <Bar name={x.name} value={x.size ? x.done / x.size : 0} />
      </span>
      <button className="link" onClick={() => (sending ? session.clip.cancel() : session.files.cancel(x.id))}>
        {t('取消')}
      </button>
    </div>
  );
}

export function Bar({ name, value }: { name: string; value: number }) {
  const part = Math.min(1, value);
  return (
    <span className="bar" role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(part * 100)}>
      <span style={{ transform: `scaleX(${part})` }} />
    </span>
  );
}
