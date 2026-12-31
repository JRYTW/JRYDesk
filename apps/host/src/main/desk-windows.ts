import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, ipcMain, session, shell, type IpcMainInvokeEvent, type Session } from 'electron';
import { t } from '@jrydesk/i18n';
import { isWallpaper, MAX_CLIPBOARD_CHARS, normalizeServer, parseDeskAddress, parseLanInfo, parseWakeInfo } from '@jrydesk/protocol';
import type { DeskInfo } from '../../../client/src/desktop/bridge.ts';
import type { DeskView } from '../shared/ipc.ts';
import { env } from './env.ts';
import { BookSync } from './book-sync.ts';
import type { ClipboardHub } from './clipboard-sync.ts';
import { doorOf } from './network.ts';
import { applyBook, deskKey, isPresence, parseDeskToken, toBook, touchDesk, type Desk } from './desk-book.ts';
import { DeskDisk } from './desk-disk.ts';
import { DeskRecordings } from './desk-record.ts';
import { DeskTools, WindowTools } from './desk-tools.ts';
import type { Copied } from './pc-clipboard.ts';
import { PresencePoll } from './presence.ts';
import type { Settings } from './settings.ts';
import { Covers } from './wallpaper.ts';
import { isLocalTarget, wake, type SendUdp } from './wake.ts';
import { asset, DESK_ORIGIN, followLook, lookInfo, PREFS, preload, scaled, tableColor } from './windows.ts';

const PARTITION = 'desk';
const CLIPBOARD_MS = 250;
export const MAX_WINDOWS = 12;
/** Key of a window in which nobody has chosen a computer yet. */
const BLANK = 'new:';
const ownIdError = () => t('這是這台電腦自己的 ID（PD-606）');
/** Copied text arrives up to a second later, when its user may already have turned to the program to paste it into. */
const AFTER_BLUR_MS = 3000;
/** Files take longer on their way. They may still come, as long as nothing else has been copied here meanwhile. */
const FILES_AFTER_BLUR_MS = 5 * 60_000;
const LEAVE_MS = 1500;
const GOODBYE_MS = 250;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};
/** Sockets may go to any JRYDesk server: a new address is typed long after the page's policy is fixed. */
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "media-src 'self' blob: mediastream:",
  'connect-src ws: wss: http: https:', "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');

export interface DeskHooks {
  changed(): void;
  /** Origin of the server this app uses, or why an id alone is not enough. */
  server(): { origin: string } | { problem: string };
  ownId(): string | null;
  /** How many computers the plan allows to control at the same time. */
  most(): number;
  /** Nobody is signed in, but the server wants that. */
  out(): boolean;
  /** The list can be seen. */
  visible(): boolean;
  /** Shows the plan of this PC to a computer behind this server. */
  badge(server: string): Promise<string | null>;
  /** For the server only. */
  pass(server: string): string | null;
  openAccount(): void;
  deviceName: string;
  clipboard: ClipboardHub;
  downloads(): string;
  recordings(): string;
  print(file: string): Promise<boolean>;
  sendMagic: SendUdp;
}

interface Open {
  key: string;
  server: string;
  hostId: string;
  window: BrowserWindow;
  password: string | undefined;
  /** Clipboard sequence that this window has seen. */
  seen: number;
  blurredAt: number;
  tools: WindowTools;
}

/** Windows in which this PC controls others, and the address book behind them. */
export class DeskWindows {
  private readonly open_ = new Map<string, Open>();
  private readonly tokens = new Map<string, NonNullable<DeskInfo['token']>>();
  private timer: NodeJS.Timeout | null = null;
  private blanks = 0;
  readonly book: BookSync;
  readonly presence: PresencePoll;
  readonly covers = new Covers(path.join(app.getPath('userData'), 'covers'));
  /** When a cover arrived, so that the window knows to load it again. */
  private readonly edition = new Map<string, number>();
  /** Text that arrived from a remote computer; it must not be sent back. */
  private received = '';
  private readonly tools: DeskTools;
  /** Windows that are gone, but not what they had to finish. */
  private readonly leaving = new Set<Promise<void>>();

  constructor(private readonly settings: Settings, private readonly clientDir: string, private readonly hooks: DeskHooks) {
    this.tools = new DeskTools({
      clipboard: hooks.clipboard, settings, print: hooks.print, showFolder,
      disk: new DeskDisk({ downloads: hooks.downloads, journals: path.join(app.getPath('userData'), 'transfers'), hidden: hooks.clipboard.folders }),
      recordings: new DeskRecordings(hooks.recordings),
    });
    this.book = new BookSync({
      origin: () => {
        const own = hooks.server();
        return 'origin' in own ? own.origin : null;
      },
      items: () => toBook(this.desks),
      apply: (items) => void settings.set({ desks: applyBook(this.desks, items) }).then(() => this.presence.look()),
      visible: hooks.visible,
      save: (book) => void settings.saveBook(book),
      changed: hooks.changed,
    });
    this.presence = new PresencePoll({
      desks: () => this.others.map((d) => ({ key: deskKey(d), server: d.server, hostId: d.hostId, presence: d.presence ?? d.wake?.key ?? null })),
      visible: hooks.visible, changed: hooks.changed,
    });
  }

  init(): void {
    const s = session.fromPartition(PARTITION);
    this.serve(s);
    const allowed = (p: string) => p === 'fullscreen' || p === 'pointerLock' || p === 'keyboardLock';
    s.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed(permission)));
    s.setPermissionCheckHandler((_wc, permission) => allowed(permission));
    // Everything is written by DeskDisk.
    s.on('will-download', (e) => e.preventDefault());

    const handle = (channel: string, fn: (o: Open, ...args: unknown[]) => unknown) =>
      ipcMain.handle(`desk:${channel}`, (e, ...args: unknown[]) => fn(this.sender(e), ...args));
    const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
    handle('info', (o) => this.info(o));
    handle('connected', (o, name) => this.save(touchDesk(this.desks, o.server, o.hostId, text(name, 64), Date.now(), this.book.view.on)));
    handle('saveToken', (o, v) => this.saveToken(o, v));
    handle('saveWake', (o, v) => {
      const info = parseWakeInfo(v);
      const known = this.desks.find((d) => deskKey(d) === o.key)?.wake;
      return info && JSON.stringify(info) !== JSON.stringify(known) ? this.share(o.key, { wake: info }) : undefined;
    });
    handle('savePresence', (o, v) => (isPresence(v) && v !== this.desks.find((d) => deskKey(d) === o.key)?.presence ? this.share(o.key, { presence: v }) : undefined));
    handle('badge', (o) => this.hooks.badge(o.server));
    handle('pass', (o) => this.hooks.pass(o.server));
    handle('openAccount', () => this.hooks.openAccount());
    handle('saveLan', async (o, v) => {
      const lan = parseLanInfo(v);
      if (!lan) return null;
      const known = this.desks.find((d) => deskKey(d) === o.key)?.lan;
      if (JSON.stringify(lan) !== JSON.stringify(known)) await this.edit(o.key, { lan });
      return doorOf(lan, os.networkInterfaces(), env.e2e);
    });
    handle('wake', async (o) => {
      const info = this.desks.find((d) => deskKey(d) === o.key)?.wake;
      if (info) await wake(info.macs, info.broadcasts.filter(isLocalTarget), this.hooks.sendMagic);
    });
    handle('saveWallpaper', async (o, v) => {
      if (!isWallpaper(v)) return;
      await this.covers.save(o.key, v);
      this.edition.set(o.key, Date.now());
      this.hooks.changed();
    });
    handle('savePrefs', (_o, v) => this.settings.set({ deskPrefs: text(v, 120_000) }));
    handle('writeClipboard', async (o, v) => {
      if (!mayWrite(o) || typeof v !== 'string' || v === '' || v.length > MAX_CLIPBOARD_CHARS) return;
      this.received = v.replace(/\r\n?/g, '\n');
      const { io } = this.hooks.clipboard;
      await io.write(this.received.replace(/\n/g, '\r\n'));
      o.seen = io.sequence();
      o.tools.offer(null);
    });
    this.tools.register(handle, (o) => mayWrite(o) || (Date.now() - o.blurredAt <= FILES_AFTER_BLUR_MS && this.hooks.clipboard.io.sequence() === o.seen));
    handle('setFullscreen', (o, on) => o.window.setFullScreen(on === true));
    handle('showDownloads', () => showFolder(this.hooks.downloads()));
    handle('setTitle', (o, v) => o.window.setTitle(text(v, 120) || 'JRYDesk'));
    handle('close', (o) => o.window.close());
    handle('desks', () => this.view());
    handle('go', (o, v) => (o.key.startsWith(BLANK) && typeof v === 'object' && v !== null ? this.go(o, v as Record<string, unknown>) : null));
  }

  private sender(e: IpcMainInvokeEvent): Open {
    for (const o of this.open_.values()) {
      if (!o.window.isDestroyed() && e.sender === o.window.webContents && e.senderFrame === o.window.webContents.mainFrame) return o;
    }
    throw new Error('forbidden');
  }

  private serve(s: Session): void {
    s.protocol.handle('jrydesk', async (req) => {
      const none = new Response('Not found', { status: 404 });
      const u = new URL(req.url);
      const name = decodeURIComponent(u.pathname);
      if (u.host !== 'app' || req.method !== 'GET' || /[\\:\0]/.test(name) || name.split('/').some((p) => p.startsWith('.'))) return none;
      const file = path.join(this.clientDir, name);
      const type = MIME[path.extname(file).toLowerCase()];
      // From inside app.asar this has to be Electron's fs, not a file: URL.
      const data = type && (await fs.promises.readFile(file).catch(() => null));
      if (!data) return none;
      return new Response(new Uint8Array(data), {
        headers: { 'Content-Type': type, 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' },
      });
    });
  }

  // --------------------------------------------------------- address book

  private get desks(): Desk[] {
    return this.settings.get('desks');
  }

  private async save(desks: Desk[]): Promise<void> {
    await this.settings.set({ desks });
    this.book.edited();
    this.hooks.changed();
  }

  private edit(key: string, patch: Partial<Desk>): Promise<void> {
    return this.save(this.desks.map((d) => (deskKey(d) === key ? { ...d, ...patch } : d)));
  }

  /** A change that the user's other devices should get. It is the newest one even if their clocks run ahead. */
  private share(key: string, patch: Partial<Desk>): Promise<void> {
    const at = this.desks.find((d) => deskKey(d) === key)?.editedAt ?? 0;
    return this.edit(key, { ...patch, editedAt: Math.max(Date.now(), at + 1) });
  }

  /** On another device this PC is in the list, and so in a synchronised one. */
  private get others(): Desk[] {
    const own = this.hooks.server();
    return this.desks.filter((d) => !('origin' in own && own.origin === d.server && d.hostId === this.hooks.ownId()));
  }

  /** Puts this PC into the address book of the account, for its other devices. Only once: whoever removes it there does not want it. */
  async enlist(me: Pick<Desk, 'server' | 'hostId' | 'name' | 'presence' | 'wake'>): Promise<void> {
    const { book } = this;
    // Only after the first look at what the others have.
    if (!book.view.account || !book.view.at || book.view.error) return;
    const key = deskKey(me);
    const old = this.desks.find((d) => deskKey(d) === key);
    const now = { ...(me.wake ? { wake: me.wake } : {}), ...(me.presence ? { presence: me.presence } : {}) };
    const mark = `${book.id} ${key}`;
    const listed = this.settings.get('listed');
    if (!listed.includes(mark)) await this.settings.set({ listed: [...listed, mark] });
    if (old) {
      if (JSON.stringify({ wake: old.wake, presence: old.presence }) !== JSON.stringify({ wake: old.wake, presence: old.presence, ...now })) await this.share(key, now);
    } else if (!listed.includes(mark)) {
      await this.save([...this.desks, { server: me.server, hostId: me.hostId, name: me.name, alias: '', favorite: false, lastAt: 0, editedAt: Date.now(), token: null, ...now }]);
    }
  }

  view(): DeskView[] {
    const own = this.hooks.server();
    return this.others.map((d) => ({
      key: deskKey(d), hostId: d.hostId, server: 'origin' in own && own.origin === d.server ? null : d.server, name: d.name, alias: d.alias,
      favorite: d.favorite, lastAt: d.lastAt, remembered: d.token !== null || this.tokens.has(deskKey(d)), open: this.open_.has(deskKey(d)), cover: this.edition.get(deskKey(d)) ?? 0,
      online: this.presence.of(deskKey(d)),
    }));
  }

  editDesk(key: string, patch: { alias?: string; favorite?: boolean }): Promise<void> {
    return this.share(key, patch);
  }

  forget(key: string): Promise<void> {
    this.tokens.delete(key);
    return this.edit(key, { token: null });
  }

  remove(key: string): Promise<void> {
    this.tokens.delete(key);
    const gone = this.desks.find((d) => deskKey(d) === key);
    const saved = this.save(this.desks.filter((d) => d !== gone));
    if (gone) this.book.removed(gone);
    void this.tools.forget(key);
    void this.covers.remove(key).catch(() => {});
    return saved;
  }

  private async saveToken({ key, server, hostId }: Open, v: unknown): Promise<void> {
    const token = parseDeskToken(v);
    if (!token) return this.forget(key);
    this.tokens.set(key, token);
    // Without DPAPI it lasts until the app is closed; it is never written in plain text.
    const sealed = await this.settings.seal(JSON.stringify(token));
    if (!this.desks.some((d) => deskKey(d) === key)) await this.save(touchDesk(this.desks, server, hostId, '', Date.now(), this.book.view.on));
    await this.edit(key, { token: sealed });
  }

  private async token(o: Open): Promise<DeskInfo['token']> {
    const known = this.tokens.get(o.key);
    if (known) return known;
    const sealed = this.desks.find((d) => deskKey(d) === o.key)?.token;
    const plain = sealed && (await this.settings.open(sealed));
    if (!plain) return null;
    try {
      return parseDeskToken(JSON.parse(plain));
    } catch {
      return null;
    }
  }

  private async info(o: Open): Promise<DeskInfo> {
    const known = this.desks.find((d) => deskKey(d) === o.key);
    const { password } = o;
    o.password = undefined;
    const cover = await this.covers.read(o.key);
    const door = known?.lan && doorOf(known.lan, os.networkInterfaces(), env.e2e);
    return {
      server: o.server, hostId: o.hostId, name: known?.alias || known?.name || '', ...(password ? { password } : {}),
      ...(known?.wake ? { wake: known.wake } : {}), ...(cover ? { cover } : {}), ...(door ? { door } : {}),
      deviceName: this.hooks.deviceName, deviceId: this.settings.get('deviceId'), token: await this.token(o), prefs: this.settings.get('deskPrefs'), member: this.hooks.most() > 1, out: this.hooks.out(), ...lookInfo(),
    };
  }

  // -------------------------------------------------------------- windows


  /** Resolves to an error message or null. */
  openAddress(typed: string, into?: Open): string | null {
    const a = parseDeskAddress(typed);
    if (!a) return t('ID 不正確（PD-602）');
    if (a.hostId === this.hooks.ownId()) return ownIdError();
    let { server } = a;
    if (!server) {
      const own = this.hooks.server();
      if ('problem' in own) return own.problem;
      server = own.origin;
    }
    return this.show(server, a.hostId, a.password, into);
  }

  openKnown(key: string, into?: Open): string | null {
    const d = this.desks.find((x) => deskKey(x) === key);
    return d ? this.show(d.server, d.hostId, undefined, into) : t('找不到這台電腦');
  }

  /** All that are not open yet, and the first problem. */
  openMany(keys: readonly string[]): string | null {
    return keys.map((k) => this.openKnown(k)).find((e) => e !== null) ?? null;
  }

  /** An empty window, in which a computer is chosen. */
  openBlank(): string | null {
    if (this.full()) return this.tooMany();
    this.make(`${BLANK}${++this.blanks}`, '', '');
    return null;
  }

  focus(key: string): void {
    const w = this.open_.get(key)?.window;
    if (w?.isMinimized()) w.restore();
    w?.focus();
  }

  close(key: string): void {
    this.open_.get(key)?.window.close();
  }

  /** The computer was chosen in an empty window, which becomes its own. */
  private go(o: Open, { address, key }: Record<string, unknown>): string | null {
    return typeof key === 'string' ? this.openKnown(key, o) : typeof address === 'string' ? this.openAddress(address.slice(0, 4000), o) : null;
  }

  /** The empty window for which a computer was chosen has its place already. */
  private full(into?: Open): boolean {
    return this.open_.size - (into ? 1 : 0) >= Math.min(MAX_WINDOWS, this.hooks.most());
  }

  private tooMany(): string {
    const n = Math.min(MAX_WINDOWS, this.hooks.most());
    return n < MAX_WINDOWS ? t('免費版一次只能控制 {n} 台（PD-610）', { n }) : t('最多同時控制 {n} 台電腦', { n });
  }

  show(server: string, hostId: string, password?: string, into?: Open): string | null {
    if (normalizeServer(server) === null) return t('位址不正確（PD-604）');
    if (hostId === this.hooks.ownId()) return ownIdError();
    const key = deskKey({ server, hostId });
    if (this.open_.has(key)) {
      this.focus(key);
      into?.window.close();
      return null;
    }
    if (this.full(into)) return this.tooMany();
    if (!into) {
      this.make(key, server, hostId, password);
      return null;
    }
    this.open_.delete(into.key);
    into.tools.key = key;
    this.open_.set(key, Object.assign(into, { key, server, hostId, password }));
    into.window.webContents.reload();
    this.hooks.changed();
    return null;
  }

  private make(key: string, server: string, hostId: string, password?: string): void {
    const w = new BrowserWindow({
      ...scaled(1180, 760), show: false, title: 'JRYDesk', icon: asset('icon.ico'), autoHideMenuBar: true,
      backgroundColor: tableColor(true),
      webPreferences: { ...PREFS, preload: preload('desk'), partition: PARTITION, autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false },
    });
    w.removeMenu();
    followLook(w, { width: 656, height: 460 });
    const tools = new WindowTools(key, (channel, v) => !w.isDestroyed() && w.webContents.send(`desk:${channel}`, v));
    const o: Open = { key, server, hostId, window: w, password, seen: this.hooks.clipboard.io.sequence(), blurredAt: 0, tools };
    this.open_.set(key, o);
    // Tests run on a desktop that someone is using: out of sight, and without taking the focus.
    if (env.e2e) w.setPosition(-4000, 0);
    w.once('ready-to-show', () => (env.e2e ? w.showInactive() : w.show()));
    w.on('enter-full-screen', () => w.webContents.send('desk:fullscreen', true));
    w.on('leave-full-screen', () => w.webContents.send('desk:fullscreen', false));
    w.on('blur', () => (o.blurredAt = Date.now()));
    w.on('focus', () => void this.pollClipboard());
    // Its title is set by us alone.
    w.on('page-title-updated', (e) => e.preventDefault());
    w.webContents.on('render-process-gone', () => w.destroy());
    let goodbye: 'no' | 'saying' | 'said' = 'no';
    let gone = false;
    const forget = () => {
      if (gone) return;
      gone = true;
      this.open_.delete(o.key);
      const left = this.tools.leave(tools).finally(() => this.leaving.delete(left));
      this.leaving.add(left);
      if (this.open_.size === 0 && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
      this.hooks.changed();
    };
    // The other side hears that nobody comes back, and need not wait for the link. The window is gone at once all the same.
    w.on('close', (e) => {
      if (goodbye === 'said' || w.webContents.isCrashed()) return;
      e.preventDefault();
      if (goodbye === 'saying') return;
      goodbye = 'saying';
      w.hide();
      w.webContents.send('desk:leave');
      forget();
      setTimeout(() => {
        goodbye = 'said';
        if (!w.isDestroyed()) w.close();
      }, GOODBYE_MS);
    });
    w.once('closed', forget);
    this.timer ??= setInterval(() => void this.pollClipboard(), CLIPBOARD_MS);
    void w.loadURL(`${DESK_ORIGIN}/desktop.html`).catch((e: Error) => {
      if (!w.isDestroyed()) console.error(`cannot load desktop: ${e.message}`);
    });
    this.hooks.changed();
  }

  get count(): number {
    return this.open_.size;
  }

  /** The windows that are open, oldest first. */
  get windows(): { key: string; name: string; hostId: string }[] {
    return [...this.open_.values()].map((o) => {
      const d = this.desks.find((x) => deskKey(x) === o.key);
      return { key: o.key, name: d?.alias || d?.name || '', hostId: o.hostId };
    });
  }

  /** Only the window in front gets the clipboard: what is copied elsewhere is none of the other computers' business. */
  private async pollClipboard(): Promise<void> {
    const o = [...this.open_.values()].reverse().find(inFront);
    const { io } = this.hooks.clipboard;
    const seq = io.sequence();
    if (!o || seq === o.seen) return;
    o.seen = seq;
    let copied: Copied | null = null;
    try {
      if (!io.isPrivate()) copied = await this.hooks.clipboard.look(seq);
    } catch {
      // Another program holds it; the next look may get it.
      o.seen = -1;
      return;
    }
    if (io.sequence() !== seq || o.window.isDestroyed()) return;
    o.tools.offer(copied && 'items' in copied && !this.tools.ours(seq, copied) ? copied : null);
    if (copied?.kind !== 'text') return;
    const text = copied.text.replace(/\r\n?/g, '\n');
    if (text === this.received || text.length > MAX_CLIPBOARD_CHARS) return;
    this.received = '';
    o.window.webContents.send('desk:clipboard', text);
  }

  /** Resolves when their files are complete. */
  async closeAll(): Promise<void> {
    const all = [...this.open_.values()].map((o) => new Promise<void>((r) => {
      o.window.once('closed', r);
      o.window.close();
    }));
    const done = Promise.all(all).then(() => Promise.all(this.leaving));
    await Promise.race([done, new Promise((r) => setTimeout(r, LEAVE_MS))]);
  }
}

/** Windows of a test are out of sight and never in front, but then the clipboard is not the real one either. */
const inFront = ({ window }: Open): boolean => !window.isDestroyed() && (window.isFocused() || env.dryInput);
/** Otherwise another program is in front, whose user did not copy this. */
const mayWrite = (o: Open): boolean => inFront(o) || Date.now() - o.blurredAt <= AFTER_BLUR_MS;

async function showFolder(dir: string): Promise<void> {
  await fs.promises.mkdir(dir, { recursive: true });
  await shell.openPath(dir);
}

export const clientDir = (): string =>
  app.isPackaged ? path.join(process.resourcesPath, 'client') : path.resolve(app.getAppPath(), '..', 'client', 'dist');
