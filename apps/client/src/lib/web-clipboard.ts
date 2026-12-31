import { ClipboardLink } from '../desktop/clipboard.ts';
import type { SessionController } from '../session/controller.ts';
import type { AppStorage } from './storage.ts';

let waiting: (() => void) | null = null;
/** Safari lets a page write to the clipboard only while a finger or a key is on it. There is always a next touch. */
export function whenTouched(run: () => void): void {
  waiting = run;
}

/**
 * Keeps the clipboard of a browser and that of the PC equal. Browsers show theirs only on https and to a page in front;
 * Chrome asks the user once, Safari and Firefox would ask every time, so there it goes one way.
 */
export function followClipboard(session: SessionController, storage: AppStorage): void {
  const board = navigator.clipboard as Clipboard | undefined;
  if (!board) return;
  const link = new ClipboardLink({
    send: (text) => session.sendClipboard(text),
    write: (text) => {
      const write = () => void board.writeText(text).catch(() => {});
      board.writeText(text).then(() => (waiting = null), () => whenTouched(write));
    },
    allowed: () => session.state().phase === 'connected' && session.state().permissions.clipboard && storage.prefs().syncClipboard,
  });
  session.onClipboard = (text) => link.remote(text);

  const chromium = 'userAgentData' in navigator;
  let reading = false;
  let first = true;
  const read = async () => {
    if (!chromium || reading || !document.hasFocus() || session.state().phase !== 'connected' || !storage.prefs().syncClipboard) return;
    reading = true;
    const text = await board.readText().catch(() => '');
    reading = false;
    // What was copied before the first connection, such as the password, stays here.
    if (first) link.skip(text);
    else link.local(text);
    first = false;
  };
  window.addEventListener('focus', () => void read());
  let phase = session.state().phase;
  session.subscribe(() => {
    const now = session.state().phase;
    if (now === phase) return;
    phase = now;
    if (now === 'connected') {
      if (first) link.forget();
      void read();
    }
    if (now === 'idle') first = true;
  });
  for (const type of ['pointerup', 'touchend', 'keydown'] as const) {
    window.addEventListener(type, () => {
      const run = waiting;
      waiting = null;
      run?.();
    }, { capture: true, passive: true });
  }
}
