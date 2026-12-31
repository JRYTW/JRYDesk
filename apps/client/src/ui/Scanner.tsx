import { t } from '@jrydesk/i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { codeReader, middleOf, scannedCode, type ReadCode, type ScannedCode } from '../lib/qr.ts';
import { Icon } from './icons.tsx';
import { Btn } from './paper.tsx';
import { useModal } from './Sheet.tsx';

const LOOK_MS = 120;
const WRONG_MS = 2500;
type Access = 'asking' | 'granted' | 'denied' | 'none';

/** The whole screen is the camera. `onDone` hears of a code once, or null when it was closed. */
export function Scanner({ syncOnly = false, onDone }: { syncOnly?: boolean; onDone(code: ScannedCode | null): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [access, setAccess] = useState<Access>('asking');
  const [wrong, setWrong] = useState(false);
  const done = useRef(onDone);
  useLayoutEffect(() => void (done.current = onDone));
  useModal(ref);
  useEffect(() => {
    if (!wrong) return;
    const timer = setTimeout(() => setWrong(false), WRONG_MS);
    return () => clearTimeout(timer);
  }, [wrong]);

  /** True: this was it. */
  const found = (text: string | null): boolean => {
    if (!text) return false;
    const code = scannedCode(text, syncOnly);
    if (code) done.current(code);
    else setWrong(true);
    return code !== null;
  };

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stream: MediaStream | null = null;
    const canvas = document.createElement('canvas');
    const look = (read: ReadCode) => {
      const v = video.current;
      if (!live || !v) return;
      const image = v.readyState >= 2 ? middleOf(canvas, v, v.videoWidth, v.videoHeight, 0.9, 720) : null;
      if (image && found(read(image))) return;
      timer = setTimeout(() => look(read), LOOK_MS);
    };
    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) return setAccess('none');
      try {
        const [media, read] = await Promise.all([
          navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } }), codeReader(),
        ]);
        if (!live) return media.getTracks().forEach((track) => track.stop());
        stream = media;
        video.current!.srcObject = media;
        await video.current!.play();
        setAccess('granted');
        look(read);
      } catch (e) {
        if (live) setAccess((e as Error).name === 'NotAllowedError' ? 'denied' : 'none');
      }
    };
    void start();
    // Safari stops the picture of a page that was away.
    const back = () => void (document.visibilityState === 'visible' && video.current?.play().catch(() => {}));
    document.addEventListener('visibilitychange', back);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', back);
      stream?.getTracks().forEach((track) => track.stop());
    };
  // The camera stays on until this is closed.
  }, []);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    try {
      const [image, read] = await Promise.all([createImageBitmap(file), codeReader()]);
      const canvas = document.createElement('canvas');
      // A code may fill the photo, or lie somewhere in it.
      for (const [part, size] of [[1, 1200], [0.6, 1000], [1, 600]] as const) {
        const middle = middleOf(canvas, image, image.width, image.height, part, size);
        const text = middle && read(middle);
        if (text) return void found(text);
      }
    } catch {
      // As if there were no code in it.
    }
    setWrong(true);
  };

  const guide = wrong
    ? syncOnly ? t('這不是同步碼') : t('這不是 JRYDesk 的 QR code')
    : syncOnly ? t('對準另一台裝置的同步碼') : t('對準電腦上 JRYDesk 顯示的 QR code');
  return createPortal(
    <div ref={ref} className="scanner" role="dialog" aria-modal="true" aria-label={t('掃描 QR code')} tabIndex={-1} onKeyDown={(e) => e.key === 'Escape' && onDone(null)}>
      <video ref={video} playsInline muted autoPlay className={access === 'granted' ? 'on' : ''} />
      <button className="round-btn scanner-close" aria-label={t('關閉')} title={t('關閉')} onClick={() => onDone(null)}>
        <Icon name="close" />
      </button>
      {access === 'granted' && (
        <div className="scanner-guide">
          <i aria-hidden="true" />
          <p className={wrong ? 'wrong' : ''} role="status">{guide}</p>
        </div>
      )}
      {(access === 'denied' || access === 'none') && (
        <div className="scanner-help" role="alert">
          <Icon name="scan" />
          <h2>{access === 'denied' ? t('無法使用相機') : t('找不到相機')}</h2>
          <p>{wrong ? guide : access === 'denied' ? t('重新開啟這個頁面並允許相機，或選一張 QR code 的照片。') : t('選一張 QR code 的照片，或手動輸入。')}</p>
          <label className="btn main">
            {t('選擇照片')}
            <input type="file" accept="image/*" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />
          </label>
          <Btn onClick={() => onDone(null)}>{t('手動輸入')}</Btn>
        </div>
      )}
    </div>,
    document.getElementById('overlays')!,
  );
}
