import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, nativeTheme, screen, session, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { language, pickLanguage, setLanguage, t } from '@jrydesk/i18n';
import { DEFAULT_LOOK, TABLES, type Look } from '@jrydesk/paper';
import type { IndicatorInfo, LookInfo } from '../shared/ipc.ts';
import { env } from './env.ts';
import { fitInto, type Rect } from './input/coords.ts';

/** Before the app is ready. `hardware`: the graphics card may draw, encode and decode. */
export function setSwitches(hardware: boolean): void {
  if (!hardware) {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-accelerated-video-encode');
    app.commandLine.appendSwitch('disable-accelerated-video-decode');
  }
  if (env.fakeScreen) {
    // Chromium names the encoder only to a page that captures something; see fake.ts.
    app.commandLine.appendSwitch('use-fake-device-for-media-stream');
    app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
  }
  // Otherwise the graphics card lays the video beside the page by itself. In full screen with bars it then works out the bars anew
  // whenever something appears above the picture, on some cards twice: the picture shrank for as long as the handle was there.
  app.commandLine.appendSwitch('disable_direct_composition_video_overlays');
  // A phone that only receives media hides its own address, so it needs ours to connect at all.
  app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion,WebRTCHardwareVideoEncoderFrameDrop');
  // One picture that was too large made the encoder leave out all others for seconds, long after the line was free again.
  // And a picture with the hint `text` leaves as fast as any other: by default it takes two and a half times as long.
  // The estimate sometimes falls to next to nothing; with less than this the picture is a blur that never gets better.
  // Every client shows a picture as soon as it has it, instead of saving some up after a slow start.
  app.commandLine.appendSwitch('force-fieldtrials', 'WebRTC-ForceSendPlayoutDelay/min_ms:0,max_ms:0/WebRTC-FrameDropper/Disabled/WebRTC-ProbingScreenshareBwe/2.5,2875,80,40,-60,3/WebRTC-Video-MinVideoBitrate/Enabled,br:100kbps/');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
}

export const asset = (...p: string[]) => path.join(app.getAppPath(), 'assets', ...p);
/** Not loadFile(): that leaves a % in the path unescaped, and the page would not be found. */
const load = (w: BrowserWindow, name: string) =>
  void w.loadURL(pathToFileURL(path.join(app.getAppPath(), 'dist', name, 'index.html')).href)
    .catch((e: Error) => {
      // Closing a window while it loads is normal.
      if (!w.isDestroyed()) console.error(`cannot load ${name}: ${e.message}`);
    });

export const RTC_PARTITION = 'rtc';
/** For the window that prints a document of another computer; the only one that can show a PDF. */
export const PRINT_PARTITION = 'print';
const PDF_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/';
/** Page origin of the controller windows; servers admit it by this exact name. */
export const DESK_ORIGIN = 'jrydesk://app';

export const PREFS = {
  contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false, navigateOnDragDrop: false,
} as const;

// ---------------------------------------------------------------- look

let current: LookInfo = { look: DEFAULT_LOOK, locales: [] };
export const lookInfo = (): LookInfo => current;
const zoom = () => current.look.size / 100;

/** For all windows and for the texts of this process. True when the language is another one now. */
export function setLook(look: Look): boolean {
  const before = language();
  current = { look, locales: app.getPreferredSystemLanguages() };
  setLanguage(pickLanguage(look.language, current.locales));
  nativeTheme.themeSource = look.theme;
  for (const w of BrowserWindow.getAllWindows()) {
    if (!sizes.has(w)) continue;
    fitWindow(w);
    w.webContents.send('look', look);
  }
  // The buttons of Windows in the title bar of the main window grow with it.
  nativeTheme.emit('updated');
  return language() !== before;
}

/** Windows whose text follows the look, with their smallest size at 100 %. */
const sizes = new WeakMap<BrowserWindow, { width: number; height: number } | null>();

export function followLook(w: BrowserWindow, least: { width: number; height: number } | null = null): void {
  sizes.set(w, least);
  // Chromium remembers a zoom factor for all pages of a kind, so each page is told again.
  w.webContents.on('did-navigate', () => fitWindow(w));
  fitWindow(w);
}

function fitWindow(w: BrowserWindow): void {
  w.webContents.setZoomFactor(zoom());
  const least = sizes.get(w);
  if (!least) return;
  const size = scaled(least.width, least.height);
  w.setMinimumSize(size.width, size.height);
  const [width, height] = w.getSize() as [number, number];
  if (width < size.width || height < size.height) w.setSize(Math.max(width, size.width), Math.max(height, size.height));
}

/** The text needs more room when it is larger, but a window never gets larger than the screen. */
export function scaled(width: number, height: number): { width: number; height: number } {
  const area = screen.getPrimaryDisplay().workAreaSize;
  return { width: Math.min(area.width, Math.round(width * zoom())), height: Math.min(area.height, Math.round(height * zoom())) };
}

/** No page of ours ever navigates, opens windows, or needs a web permission. */
export function lockDown(): void {
  ipcMain.on('look', (e) => (e.returnValue = current));
  app.on('web-contents-created', (_e, wc) => {
    // PageIpc relies on this: a window's main frame can only ever be the page we loaded.
    wc.on('will-navigate', (e) => e.preventDefault());
    const viewer = wc.session === session.fromPartition(PRINT_PARTITION);
    wc.on('will-frame-navigate', (e) => {
      // Chromium shows the pages of a PDF in a frame of its viewer.
      if (!viewer || e.isMainFrame || !e.url.startsWith(PDF_VIEWER)) e.preventDefault();
    });
    wc.on('will-redirect', (e) => e.preventDefault());
    wc.on('will-attach-webview', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
  for (const s of [session.defaultSession, session.fromPartition(RTC_PARTITION), session.fromPartition(PRINT_PARTITION)]) {
    const rtc = s === session.fromPartition(RTC_PARTITION);
    s.setPermissionRequestHandler((_wc, permission, cb) => cb(rtc && (permission === 'display-capture' || permission === 'media')));
    s.setPermissionCheckHandler((_wc, permission) => rtc && permission === 'media');
  }
}

/** IPC that only one specific page, in its main frame, can use. */
export class PageIpc {
  constructor(private readonly name: string, private readonly window: () => BrowserWindow | null) {}

  private trusted(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
    // By identity, not by URL: Chromium spells ~ [ ] % and drive letters differently from Node.
    const w = this.window();
    return w !== null && !w.isDestroyed() && e.sender === w.webContents && e.senderFrame === w.webContents.mainFrame;
  }

  handle(channel: string, fn: (...args: unknown[]) => unknown): void {
    ipcMain.handle(`${this.name}:${channel}`, (e, ...args) => {
      if (!this.trusted(e)) throw new Error('forbidden');
      return fn(...args);
    });
  }

  on(channel: string, fn: (...args: unknown[]) => void): void {
    ipcMain.on(`${this.name}:${channel}`, (e, ...args) => {
      if (this.trusted(e)) fn(...args);
    });
  }

  send(channel: string, data: unknown): void {
    const w = this.window();
    if (w && !w.isDestroyed()) w.webContents.send(`${this.name}:${channel}`, data);
  }
}

export const preload = (name: string) => path.join(app.getAppPath(), 'dist', 'preload', `${name}.cjs`);

export const tableColor = (dark = nativeTheme.shouldUseDarkColors) => TABLES[current.look.palette][dark ? 1 : 0];
const overlay = () => ({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#fafafa' : '#111111', height: Math.round(40 * zoom()) });
export function createMainWindow(): BrowserWindow {
  const w = new BrowserWindow({
    ...scaled(1040, 720), show: false, title: 'JRYDesk',
    icon: asset('icon.ico'), autoHideMenuBar: true, backgroundColor: tableColor(),
    // The page reaches the top; Windows draws only its three buttons.
    titleBarStyle: 'hidden', titleBarOverlay: overlay(),
    webPreferences: { ...PREFS, preload: preload('main') },
  });
  w.removeMenu();
  followLook(w, { width: 760, height: 540 });
  const repaint = () => w.setTitleBarOverlay(overlay());
  nativeTheme.on('updated', repaint);

  w.on('closed', () => nativeTheme.off('updated', repaint));
  load(w, 'main');
  return w;
}

export function createRtcWindow(): BrowserWindow {
  const w = new BrowserWindow({
    show: false, width: 200, height: 100, skipTaskbar: true,
    webPreferences: { ...PREFS, preload: preload('rtc'), partition: RTC_PARTITION, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  load(w, 'rtc');
  return w;
}

export function createPromptWindow(cast = false, visible = true): BrowserWindow {
  const w = new BrowserWindow({
    ...scaled(440, cast ? 290 : 330), useContentSize: true, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    alwaysOnTop: true, show: false, center: true, title: cast ? t('JRYDesk 螢幕投影') : t('JRYDesk 連線請求'), icon: asset('icon.ico'),
    webPreferences: { ...PREFS, preload: preload('prompt') },
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.removeMenu();
  followLook(w);
  if (visible) w.once('ready-to-show', () => {
    w.show();
    w.moveTop();
    w.flashFrame(true);
  });
  load(w, 'prompt');
  return w;
}

/** The screen of a phone. */
export function createCastWindow(name: string, visible: boolean): BrowserWindow {
  const w = new BrowserWindow({
    ...scaled(400, 760), minWidth: 220, minHeight: 160, useContentSize: true, show: false, center: true, title: name, icon: asset('icon.ico'), backgroundColor: '#000000',
    webPreferences: { ...PREFS, preload: preload('cast'), backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  w.removeMenu();
  followLook(w);
  w.on('page-title-updated', (e) => e.preventDefault());
  w.once('ready-to-show', () => visible && w.show());
  load(w, 'cast');
  return w;
}

/** For strokes. Everything goes through it: clicks, touches and the focus. */
export function createDrawWindow(bounds: Rect): BrowserWindow {
  const w = new BrowserWindow({
    ...bounds, frame: false, transparent: true, hasShadow: false, roundedCorners: false, resizable: false, movable: false, minimizable: false, maximizable: false,
    closable: false, fullscreenable: false, enableLargerThanScreen: true, alwaysOnTop: true, skipTaskbar: true, focusable: false, show: false, title: t('JRYDesk 白板'),
    webPreferences: { ...PREFS, preload: preload('draw') },
  });
  w.setIgnoreMouseEvents(true);
  w.setAlwaysOnTop(true, 'screen-saver');
  w.once('ready-to-show', () => {
    // Windows may have moved it to another monitor with another scale while it was created.
    w.setBounds(bounds);
    w.showInactive();
  });
  load(w, 'draw');
  return w;
}

/** The window can be dragged aside, but never out of sight. */
export function keepOnScreen(w: BrowserWindow): void {
  const fit = () => {
    if (w.isDestroyed()) return;
    const now = w.getBounds();
    const want = fitInto(now, screen.getDisplayMatching(now).workArea);
    if (want.x !== now.x || want.y !== now.y) w.setBounds(want);
  };
  w.on('moved', fit);
  const events = ['display-added', 'display-removed', 'display-metrics-changed'] as const;
  for (const e of events) screen.on(e as 'display-added', fit);
  w.once('closed', () => events.forEach((e) => screen.off(e as 'display-added', fit)));
}

/** One person fits on one line; several get a heading and a line each. Matches indicator.css. */
const indicatorHeight = ({ people, drawing }: IndicatorInfo) => Math.round(((people.length > 1 ? 50 + people.length * 36 : 56) + (drawing ? 36 : 0)) * zoom());

/** It grows upwards from where the user has put it. */
export function sizeIndicator(w: BrowserWindow, info: IndicatorInfo): void {
  const b = w.getBounds();
  const height = indicatorHeight(info);
  if (b.height !== height) w.setBounds(fitInto({ ...b, y: b.y + b.height - height, height }, screen.getDisplayMatching(b).workArea));
}

/** Always visible during a session. Never takes focus, or it would steal the remote user's typing. */
export function createIndicatorWindow(info: IndicatorInfo): BrowserWindow {
  const area = screen.getPrimaryDisplay().workArea;
  const size = { width: Math.round(300 * zoom()), height: indicatorHeight(info) };
  const w = new BrowserWindow({
    ...size, x: area.x + area.width - size.width - 16, y: area.y + area.height - size.height - 16,
    frame: false, resizable: false, minimizable: false, maximizable: false, closable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: true, focusable: false, show: false, roundedCorners: true, title: t('JRYDesk 正在被遠端控制'),
    webPreferences: { ...PREFS, preload: preload('indicator') },
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  followLook(w);
  w.once('ready-to-show', () => w.showInactive());
  keepOnScreen(w);
  load(w, 'indicator');
  return w;
}
