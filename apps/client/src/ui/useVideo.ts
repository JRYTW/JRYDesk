import { t } from '@jrydesk/i18n';
import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from 'react';
import { useApp } from '../app.ts';

/** Attaches the stream of the session to a video element and deals with everything that may keep it from playing. */
export function useVideo(video: RefObject<HTMLVideoElement | null>) {
  const { session, state } = useApp();
  /** The browser wants a tap first. */
  const [blocked, setBlocked] = useState(false);

  useLayoutEffect(() => {
    // iOS looks at the attribute; React would only set the property.
    video.current!.muted = true;
    video.current!.setAttribute('muted', '');
  }, [video]);

  /** Without a gesture Safari may refuse to play, first with sound, in Low Power Mode at all. */
  const play = useCallback(async () => {
    const v = video.current;
    if (!v?.srcObject) return;
    try {
      await v.play();
      setBlocked(false);
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return;
      if (!v.muted) {
        v.muted = true;
        session.setAudio(false);
        session.toast(t('聲音已關閉，請從選單重新開啟'));
        await v.play().then(() => setBlocked(false), () => setBlocked(true));
      } else setBlocked(true);
    }
  }, [session, video]);

  useEffect(() => {
    const v = video.current!;
    if (!state.stream || v.srcObject === state.stream) return;
    v.srcObject = state.stream;
    void play();
  }, [state.stream, play, video]);
  useEffect(() => {
    if (!state.audio) video.current!.muted = true;
  }, [state.audio, video]);

  const toggleSound = () => {
    const on = !session.state().audio;
    // Unmuting has to happen right here, inside the tap.
    video.current!.muted = !on;
    session.setAudio(on);
    void play();
  };
  return { blocked, setBlocked, play, toggleSound };
}
