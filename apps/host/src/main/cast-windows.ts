import { ipcMain, screen, type BrowserWindow, type IpcMainEvent } from 'electron';
import type { CastPhone, CastView, CastViewEvents } from './cast.ts';
import { createCastWindow } from './windows.ts';

interface Show { window: BrowserWindow; live: boolean; on: CastViewEvents; ready: boolean; waiting: [string, unknown][]; size: string }

/** One window for each phone that shows its screen here. */
export class CastWindows {
  private readonly shows = new Set<Show>();

  constructor(private readonly visible: () => boolean) {
    const from = (e: IpcMainEvent) => [...this.shows].find((s) => !s.window.isDestroyed() && s.window.webContents === e.sender && e.senderFrame === e.sender.mainFrame);
    const on = (name: string, fn: (s: Show, a: unknown, b: unknown) => void) =>
      ipcMain.on(`cast:${name}`, (e, a: unknown, b: unknown) => {
        const s = from(e);
        if (s) fn(s, a, b);
      });
    on('ready', (s) => {
      s.ready = true;
      for (const [name, v] of s.waiting.splice(0)) s.window.webContents.send(name, v);
    });
    on('shown', (s, n) => typeof n === 'number' && s.on.shown(n));
    on('key', (s) => s.on.key());
    on('stop', (s) => s.window.close());
    on('top', (s, v) => s.window.setAlwaysOnTop(v === true));
    on('full', (s, v) => s.window.setFullScreen(typeof v === 'boolean' ? v : !s.window.isFullScreen()));
    on('size', (s, w, h) => typeof w === 'number' && typeof h === 'number' && w > 0 && h > 0 && fit(s, w, h));
  }

  get count(): number {
    return this.shows.size;
  }

  /** `shown` false: it stays hidden until `reveal`. */
  open(phone: CastPhone, on: CastViewEvents, shown = true): CastView & { reveal(): void } {
    const window = createCastWindow(phone.name, shown && this.visible());
    const s: Show = { window, live: false, on, ready: false, waiting: [], size: '' };
    this.shows.add(s);
    window.on('closed', () => {
      if (this.shows.delete(s)) on.closed();
    });
    window.webContents.on('render-process-gone', () => window.destroy());
    const send = (name: string, v: unknown) => {
      if (window.isDestroyed()) return;
      if (s.ready) window.webContents.send(`cast:${name}`, v);
      // A window needs a moment to open; the pictures of that moment are kept, they build on each other.
      else if (s.live || s.waiting.length < 400) s.waiting.push([`cast:${name}`, v]);
    };
    return {
      reveal: () => {
        if (window.isDestroyed() || !this.visible()) return;
        window.show();
        window.moveTop();
      },
      config: (c) => {
        s.live = c.live === true;
        send('config', { ...c, name: phone.name });
      },
      video: (d) => send('video', d),
      sound: (d) => s.ready && send('sound', d),
      close: () => {
        this.shows.delete(s);
        if (!window.isDestroyed()) window.destroy();
      },
    };
  }
}

/** The window gets the shape of the phone, also when that is turned. */
function fit(s: Show, width: number, height: number): void {
  const shape = `${width}x${height}`;
  if (s.size === shape) return;
  s.size = shape;
  const w = s.window;
  w.setAspectRatio(width / height);
  if (w.isFullScreen() || w.isMaximized()) return;
  const area = screen.getDisplayMatching(w.getBounds()).workArea;
  const frame = { x: w.getSize()[0]! - w.getContentSize()[0]!, y: w.getSize()[1]! - w.getContentSize()[1]! };
  const scale = Math.min((area.width * 0.8 - frame.x) / width, (area.height * 0.86 - frame.y) / height);
  w.setContentSize(Math.round(width * scale), Math.round(height * scale));
  w.center();
}
