import { t } from '@jrydesk/i18n';
import type { Offer } from '@jrydesk/protocol';
import { useEffect, useRef, useState, type ClipboardEvent } from 'react';
import { useApp } from '../app.ts';
import { copyText, formatBytes } from '../lib/env.ts';
import { canCopyImage, copyImage, saveBlob, savedName } from '../lib/save.ts';
import type { SessionController } from '../session/controller.ts';
import { fileSource } from '../session/files.ts';
import { Check } from './controls.tsx';
import { Icon } from './icons.tsx';
import { Btn, Cut } from './paper.tsx';

export function offerText({ kind, items }: Pick<Offer, 'kind' | 'items'>): string {
  if (kind === 'image') return t('一張圖片');
  const top = items.filter((i) => !i.rel.includes('/'));
  if (top.length === 1) return top[0]!.dir ? t('資料夾「{name}」', { name: top[0]!.rel }) : t('「{name}」', { name: top[0]!.rel });
  return t('{n} 個項目', { n: top.length });
}

/** Pictures and files of this device, to the clipboard of the PC. */
export async function sendToClipboard(session: SessionController, files: File[]): Promise<void> {
  const image = files.length === 1 && files[0]!.type === 'image/png';
  const name = files.length === 1 ? files[0]!.name : t('{n} 個檔案', { n: files.length });
  const ok = await session.clip.put(image ? 'image' : 'files', name, files.map((f) => fileSource(f)));
  if (ok === null) return;
  if (!ok) return session.toast(t('無法放到電腦的剪貼簿（PD-505）'));
  session.toast(t('已放到電腦的剪貼簿'), {
    ...(session.state().permissions.input ? { actions: [{ label: t('在電腦上貼上'), run: () => session.input.combo(['ControlLeft', 'KeyV']) }] } : {}),
  });
}

/** Browsers show pictures of the clipboard only on https, and only when asked. */
async function readImage(): Promise<File | null> {
  try {
    for (const item of await navigator.clipboard.read()) {
      if (item.types.includes('image/png')) return new File([await item.getType('image/png')], t('圖片.png'), { type: 'image/png' });
    }
  } catch {
    // Refused, or nothing there.
  }
  return null;
}

/** The clipboard page of the phone. On Windows it syncs by itself. */
export function ClipboardView() {
  const { session, state, prefs, storage } = useApp();
  const [text, setText] = useState('');
  const { clipboard } = state;
  const rich = state.features.has('clip');
  const paste = (e: ClipboardEvent) => {
    const files = [...e.clipboardData.files];
    if (!rich || !files.length) return;
    e.preventDefault();
    void sendToClipboard(session, files);
  };
  return (
    <div className="stack">
      <label className="field">
        <span>{t('傳送到電腦')}</span>
        <textarea rows={3} value={text} placeholder={rich ? t('在這裡貼上文字或圖片') : t('在這裡貼上或輸入文字')} onPaste={paste} onChange={(e) => setText(e.target.value)} />
      </label>
      <Btn
        kind="go"
        className="wide"
        disabled={!text}
        onClick={() => {
          const ok = session.sendClipboard(text);
          session.toast(ok ? t('已放到電腦的剪貼簿') : t('傳送失敗（PD-406）'));
          if (ok) setText('');
        }}
      >
        {t('傳送文字')}
      </Btn>
      {rich && (
        <div className="pair">
          {typeof navigator.clipboard?.read === 'function' && (
            <Btn onClick={() => void readImage().then((f) => (f ? sendToClipboard(session, [f]) : session.toast(t('剪貼簿裡沒有圖片'))))}>
              <Icon name="image" />
              {t('貼上圖片')}
            </Btn>
          )}
          <label className="btn upload">
            <Cut round={11} />
            <Icon name="upload" />
            {t('選擇檔案')}
            <input
              type="file"
              multiple
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                if (files.length) void sendToClipboard(session, files);
              }}
            />
          </label>
        </div>
      )}
      <Check label={t('自動同步剪貼簿')} checked={prefs.syncClipboard} onChange={(syncClipboard) => storage.setPrefs({ syncClipboard })} />
      <div className="field">
        <span>{t('電腦的剪貼簿')}</span>
        {state.clip.offer ? (
          <OfferCard />
        ) : clipboard ? (
          <pre className="clip">{clipboard.text}</pre>
        ) : (
          <p className="muted">{t('電腦上複製的內容會出現在這裡')}</p>
        )}
      </div>
      {clipboard && !state.clip.offer && (
        <Btn className="wide" onClick={async () => session.toast((await copyText(clipboard.text)) ? t('已複製') : t('無法複製（PD-812）'))}>
          {t('複製到這台裝置')}
        </Btn>
      )}
    </div>
  );
}

/** What the PC has copied, and what can be done with it. */
export function OfferCard() {
  const { session, state } = useApp();
  const { offer, step, saved } = state.clip.offer!;
  const blob = saved?.blob;
  return (
    <div className="offer">
      {offer.kind === 'image' && blob ? <Thumb blob={blob} /> : <Icon name={offer.kind === 'image' ? 'image' : offer.items[0]!.dir ? 'folder' : 'file'} />}
      <span className="entry-text">
        <span>{offer.kind === 'image' ? t('圖片') : offer.name}</span>
        <small className="muted">
          {step === 'coming' ? t('正在取回…') : step === 'failed' ? t('無法取回') : saved?.name ? t('已放到這台電腦的剪貼簿') : formatBytes(offer.size)}
        </small>
      </span>
      {(step === 'there' || step === 'failed') && (
        <button className="link" onClick={() => void session.clip.fetch()}>
          {step === 'there' ? t('取回') : t('重試')}
        </button>
      )}
      {blob && offer.kind === 'image' && canCopyImage() && (
        <button className="link" onClick={() => void copyImage(blob).then((ok) => session.toast(ok ? t('圖片已複製') : t('無法複製（PD-812）')))}>
          {t('複製')}
        </button>
      )}
      {blob && (
        <button className="link" onClick={() => saveBlob(blob, savedName(offer.name, blob))}>
          {t('儲存')}
        </button>
      )}
    </div>
  );
}

function Thumb({ blob }: { blob: Blob }) {
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    img.current!.src = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return <img ref={img} alt={t('電腦複製的圖片')} />;
}
