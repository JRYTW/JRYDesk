import os from 'node:os';
import { app, BrowserWindow, clipboard, dialog, Menu, nativeImage, protocol, shell, Tray } from 'electron';
import { t } from '@jrydesk/i18n';
import { readLook, type Look } from '@jrydesk/paper';
import { formatSyncKey, syncLink } from '@jrydesk/protocol';
import type { AppState, IndicatorInfo, PromptInfo } from '../shared/ipc.ts';
import { ENTRIES, shownRole, type Entry, type Role } from '../shared/roles.ts';
import { Account } from './account.ts';
import { FORMER_LOGIN_ITEM, startedWithWindows, takeOver } from './before.ts';
import { env } from './env.ts';
import { clientDir, DeskWindows } from './desk-windows.ts';
import { Host, isPermission, loginItem, qrImage, recordingDir, sendMagic, uploadDir, type HostUi } from './host.ts';
import { loadWin32 } from './input/winapi.ts';
import { NewsReader } from './news.ts';
import { notify } from './notify.ts';
import { PROMPT_MS } from './session-manager.ts';
import { Settings } from './settings.ts';
import { Updater } from './updater.ts';
import { printPdf } from './print-pdf.ts';
import { asset, createIndicatorWindow, createMainWindow, createPromptWindow, lockDown, PageIpc, setLook, setSwitches, sizeIndicator } from './windows.ts';

if (env.userData) app.setPath('userData', env.userData);
const before = app.isPackaged ? takeOver(app.getPath('userData')) : 'nothing';
if (before === 'busy') {
  dialog.showErrorBox('JRYDesk', t('請先結束 PalmDesk，再開啟 JRYDesk。'));
  process.exit(0);
}
app.setAppUserModelId(app.isPackaged ? 'app.jrydesk.host' : 'app.jrydesk.host.dev');
const settings = new Settings(app.getPath('userData'));
setSwitches(settings.get('hardware') === 'auto');
protocol.registerSchemesAsPrivileged([{ scheme: 'jrydesk', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let mainWindow: BrowserWindow | null = null;
let promptWindow: BrowserWindow | null = null;
let indicatorWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let host: Host;
let desks: DeskWindows;
let updater: Updater;
let quitting = false;
let restarting = false;

const mainIpc = new PageIpc('main', () => mainWindow);
const promptIpc = new PageIpc('prompt', () => promptWindow);
const indicatorIpc = new PageIpc('indicator', () => indicatorWindow);

function showMain(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  host?.refreshNetwork();
}

const mainVisible = () => mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized();

// ----------------------------------------------------------------- account

const account = new Account({
  origin: () => {
    const own = host.ownServer;
    return 'origin' in own ? new URL(own.origin).origin : null;
  },
  load: (origin) => settings.account(origin),
  save: (origin, saved) => settings.saveAccount(origin, saved),
  device: () => ({ id: settings.get('deviceId'), name: os.hostname().slice(0, 64), kind: 'windows' }),
  browse: (url) => (env.e2e ? Promise.resolve(void process.stdout.write(`E2E_BROWSE ${url}\n`)) : shell.openExternal(url)),
  changed: () => {
    pushState();
    if (account.book !== undefined) void desks?.book.follow(account.book);
  },
  passChanged: () => host.passChanged(),
});

const news = new NewsReader({
  origin: () => {
    const own = host.ownServer;
    return 'origin' in own ? new URL(own.origin).origin : null;
  },
  changed: () => pushState(),
});

/** The devices of the account find this PC in their list by themselves. */
let listing = false;
async function enlist(): Promise<void> {
  const { entry } = host;
  if (listing || !entry || !desks.book.view.account) return;
  listing = true;
  await desks.enlist(entry).finally(() => (listing = false));
}

// ------------------------------------------------------------- main window

const appState = async (): Promise<AppState> => ({ ...(await host.state()), desks: desks.view(), update: updater.view(), news: news.items, book: { available: 'origin' in host.ownServer, ...desks.book.view } });

let pushTimer: NodeJS.Timeout | null = null;
function pushState(): void {
  pushTimer ??= setTimeout(() => {
    pushTimer = null;
    updateTray();
    void appState().then((s) => mainIpc.send('state', s));
    void enlist();
    if (mainVisible()) updater.seen();
  }, 30);
}

function openMain(): void {
  mainWindow = createMainWindow();
  mainWindow.on('session-end', () => host?.sessionEnds());
  mainWindow.on('focus', () => void desks?.book.sync());
  for (const e of ['show', 'restore'] as const) {
    mainWindow.on(e as 'show', () => {
      void desks?.presence.look();
      updater?.opened();
      if (updater) void news.look();
      if (updater) pushState();
    });
  }
  mainWindow.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    mainWindow?.hide();
    if (!settings.get('trayHintShown')) {
      void settings.set({ trayHintShown: true });
      notify(t('JRYDesk 仍在執行'), t('在系統匣圖示按右鍵可以結束。'));
    }
  });
  // After an update the window comes back only if it was open before.
  const hidden = process.argv.includes('--hidden') || (process.argv.includes('--updated') && !settings.get('updateReopen'));
  if (!hidden && !env.e2e) mainWindow.once('ready-to-show', showMain);
}

/** For the windows, the tray and the texts of this process. */
function applyLook(look: Look): void {
  const [size, other] = [settings.get('look').size !== look.size, setLook(look)];
  trayKey = '-';
  updateTray();
  // It is made again by itself, with the right size.
  if ((size || other) && indicatorWindow && !indicatorWindow.isDestroyed()) indicatorWindow.destroy();
  if (other) mainWindow?.webContents.reload();
}

function wireMain(): void {
  const obj = (v: unknown) => (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  const on = (v: unknown) => v === true;
  const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 4000) : '');
  mainIpc.handle('getState', appState);
  mainIpc.handle('copy', (what) => {
    const text = what === 'id' || what === 'password' || what === 'link' ? host.copyText(what) : '';
    return text ? clipboard.writeText(text) : undefined;
  });
  mainIpc.handle('rotatePassword', async () => void (await host.auth.rotateOneTime()));
  mainIpc.handle('reconnect', () => host.reconnect());
  mainIpc.handle('selectAddress', (a) => host.selectAddress(str(a)));
  mainIpc.handle('setSessionPermission', (id, k, v) => {
    if (isPermission(k)) host.setSessionPermission(str(id), k, on(v));
  });
  mainIpc.handle('setSessionRole', (id, role) => host.setSessionRole(str(id), str(role)));
  mainIpc.handle('setRolePermission', (id, k, v) => (isPermission(k) ? host.setRolePermission(str(id), k, on(v)) : undefined));
  mainIpc.handle('saveRole', (id, name) => host.saveRole(id === null ? null : str(id), str(name)));
  mainIpc.handle('removeRole', (id) => host.removeRole(str(id)));
  mainIpc.handle('setEntry', (entry, role) => (ENTRIES.includes(entry as Entry) ? host.setEntry(entry as Entry, str(role)) : undefined));
  mainIpc.handle('setDeviceRole', (id, role) => host.setDeviceRole(str(id), str(role)));
  mainIpc.handle('setDeveloper', async (v) => {
    await settings.set({ developer: on(v) });
    pushState();
  });
  mainIpc.handle('disconnect', (id) => host.disconnect(id === undefined ? undefined : str(id)));
  mainIpc.handle('sendChat', (t) => host.sendChat(str(t)));
  mainIpc.handle('setUnattended', (p) => host.setUnattended(str(p)));
  mainIpc.handle('savePassword', (id, name, password, role) => host.savePassword(id === null ? null : str(id), str(name), str(password), str(role)));
  mainIpc.handle('removePassword', (id) => host.removePassword(str(id)));
  mainIpc.handle('offerTwoFactor', () => host.offerTwoFactor());
  mainIpc.handle('confirmTwoFactor', (code) => host.confirmTwoFactor(str(code)));
  mainIpc.handle('disableTwoFactor', () => host.disableTwoFactor());
  mainIpc.handle('setAllowPrompt', async (v) => {
    await settings.set({ allowPrompt: on(v) });
    pushState();
  });
  mainIpc.handle('setAllowMany', async (v) => {
    await settings.set({ allowMany: on(v) });
    host.changed();
  });
  mainIpc.handle('setOpenAtLogin', (v) => {
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: on(v), ...loginItem() });
    pushState();
  });
  mainIpc.handle('setServer', async (mode, url, key) => {
    const error = await host.setServer(mode === 'internet' ? 'internet' : 'lan', str(url), typeof key === 'string' ? key.trim().slice(0, 128) : undefined);
    if (!error) void updater.check();
    return error;
  });
  mainIpc.handle('invite', () => host.invite());
  mainIpc.handle('join', (code) => host.join(str(code).slice(0, 128)));
  mainIpc.handle('openDesk', (a) => desks.openAddress(str(a)));
  mainIpc.handle('openKnownDesk', (k) => desks.openKnown(str(k)));
  mainIpc.handle('cover', async (k) => {
    const image = k === null ? await host.wallpaper() : await desks.covers.read(str(k));
    return image && `data:image/jpeg;base64,${image}`;
  });
  mainIpc.handle('editDesk', (k, patch) => {
    const p = obj(patch);
    return desks.editDesk(str(k), {
      ...(typeof p.alias === 'string' ? { alias: p.alias.trim().slice(0, 40) } : {}),
      ...(typeof p.favorite === 'boolean' ? { favorite: p.favorite } : {}),
    });
  });
  mainIpc.handle('forgetDesk', (k) => desks.forget(str(k)));
  mainIpc.handle('removeDesk', (k) => desks.remove(str(k)));
  // The book of the account comes and goes with it.
  const own = <T>(run: () => Promise<T>) => (desks.book.view.account ? null : run());
  mainIpc.handle('createBook', () => own(() => desks.book.create()));
  mainIpc.handle('joinBook', (code) => own(() => desks.book.join(str(code))));
  mainIpc.handle('eraseBook', () => own(() => desks.book.erase()));
  mainIpc.handle('stopBook', () => own(() => desks.book.stop()));
  mainIpc.handle('bookCode', async () => {
    const s = desks.book.view.account ? null : desks.book.secret;
    return s && { qr: await qrImage(syncLink(s.origin, s.key)), key: formatSyncKey(s.key) };
  });
  mainIpc.handle('checkUpdate', () => updater.ask());
  mainIpc.handle('installUpdate', () => updater.install());
  mainIpc.handle('updateLater', () => updater.later());
  mainIpc.handle('setAutoUpdate', async (v) => {
    await settings.set({ autoUpdate: on(v) });
    pushState();
  });
  mainIpc.handle('clearLog', () => host.log.clear());
  mainIpc.handle('revoke', (id) => host.revoke(str(id)));

  mainIpc.handle('setService', (v) => (on(v) ? host.setup.enable() : host.setup.disable()));
  mainIpc.handle('setPrinter', (v) => (on(v) ? host.setup.addPrinter() : host.setup.removePrinter()));
  mainIpc.handle('unlock', () => {
    host.auth.lockout.reset();
    pushState();
  });
  mainIpc.handle('setLook', async (patch) => {
    const look = readLook({ ...settings.get('look'), ...obj(patch) });
    applyLook(look);
    await settings.set({ look });
    pushState();
  });
  mainIpc.handle('setHardware', async (mode) => {
    await settings.set({ hardware: mode === 'off' ? 'off' : 'auto' });
    pushState();
  });
  mainIpc.handle('restart', () => {
    restarting = true;
    app.quit();
  });

  mainIpc.handle('signIn', async () => {
    const error = await account.signIn();
    // Back from the browser.
    if (!error && account.view.state === 'in' && !env.e2e) showMain();
    return error;
  });
  mainIpc.handle('cancelSignIn', () => account.cancelSignIn());
  mainIpc.handle('signOut', () => account.signOut());
  mainIpc.handle('deleteAccount', () => account.deleteAccount());
  mainIpc.handle('accountDevices', () => account.devices());
  mainIpc.handle('removeAccountDevice', (id) => account.removeDevice(str(id)));
  mainIpc.handle('activateLicence', (code) => account.activateLicence(str(code)));
  mainIpc.handle('removeLicence', () => account.removeLicence());
  mainIpc.handle('refreshAccount', () => account.refresh());
  mainIpc.handle('openWebsite', () => shell.openExternal('https://desk.jrytw.com/'));
  mainIpc.handle('openNews', async (id) => {
    const link = news.link(str(id));
    if (link) await shell.openExternal(link);
  });
  mainIpc.handle('newsPicture', (image) => news.picture(str(image)));
  mainIpc.handle('setNewsFolded', async (v) => {
    await settings.set({ newsFolded: on(v) });
    pushState();
  });
}

// ------------------------------------------------------- connection prompt

let promptInfo: PromptInfo | null = null;
let answerPrompt: ((role: Role | null) => void) | null = null;

const ask: HostUi['ask'] = (who, signal) =>
  new Promise((resolve) => {
    const finish = (role: Role | null) => {
      if (answerPrompt !== finish) return;
      answerPrompt = null;
      promptInfo = null;
      const w = promptWindow;
      promptWindow = null;
      if (w && !w.isDestroyed()) w.destroy();
      resolve(role);
    };
    answerPrompt = finish;
    promptInfo = { ...who, seconds: PROMPT_MS / 1000, roles: settings.get('roles').map(shownRole), role: settings.get('entries').prompt };
    promptWindow = createPromptWindow();
    promptWindow.on('closed', () => finish(null));
    signal.addEventListener('abort', () => finish(null), { once: true });
  });

promptIpc.handle('info', () => promptInfo);
promptIpc.on('answer', (id) => answerPrompt?.(settings.get('roles').find((r) => r.id === id) ?? null));

// --------------------------------------------------------------- indicator

let shared: IndicatorInfo = { people: [], drawing: false };

function showIndicator(info: IndicatorInfo): void {
  shared = info;
  if (info.people.length === 0) {
    const w = indicatorWindow;
    indicatorWindow = null;
    if (w && !w.isDestroyed()) w.destroy();
    return;
  }
  if (!indicatorWindow || indicatorWindow.isDestroyed()) {
    const w = (indicatorWindow = createIndicatorWindow(info));
    // It must not be possible to stay connected without the notice, whatever closed it.
    w.on('closed', () => {
      if (indicatorWindow !== w) return;
      indicatorWindow = null;
      if (shared.people.length > 0) showIndicator(shared);
    });
    w.webContents.on('render-process-gone', () => w.destroy());
  } else {
    sizeIndicator(indicatorWindow, info);
    indicatorIpc.send('info', info);
  }
}

indicatorIpc.handle('info', () => shared);
indicatorIpc.on('clearDrawing', () => host.board.clear());
indicatorIpc.on('disconnect', (id) => host.disconnect(typeof id === 'string' ? id : undefined));

// -------------------------------------------------------------------- tray

let trayKey = '';
function updateTray(): void {
  if (!tray) return;
  const { peers } = host.sessions.manager;
  const key = peers.map((p) => p.id).join();
  if (key === trayKey) return;
  trayKey = key;
  const names = peers.map((p) => p.name);
  // Windows cuts a tooltip off at 127 characters.
  tray.setToolTip(names.length > 0 ? t('JRYDesk：{names} 正在遠端控制', { names: names.join(t('、')).slice(0, 80) }) : 'JRYDesk');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: t('開啟 JRYDesk'), click: showMain },
    { type: 'separator' },
    ...peers.map((p) => ({ label: t('中斷「{name}」', { name: p.name.replaceAll('&', '&&') }), click: () => host.disconnect(p.id) })),
    ...(peers.length === 1 ? [] : [{ label: peers.length > 1 ? t('全部中斷') : t('中斷連線'), enabled: peers.length > 1, click: () => host.disconnect() }]),
    { type: 'separator' },
    { label: t('結束'), click: () => app.quit() },
  ]));
}

// --------------------------------------------------------------- lifecycle

/** The same program again, this time with its window. The portable build runs from a temp folder that is gone by then. */
const again = () => ({
  args: process.argv.slice(1).filter((a) => a !== '--hidden' && a !== '--updated'),
  ...(process.env.PORTABLE_EXECUTABLE_FILE ? { execPath: process.env.PORTABLE_EXECUTABLE_FILE } : {}),
});

// No crash dialogs: they would block a PC that nobody is sitting at.
process.on('uncaughtException', (e) => console.error('uncaught', e.stack ?? e.message));
process.on('unhandledRejection', (e) => console.error('unhandled', e instanceof Error ? e.stack : typeof e));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showMain);
  app.on('window-all-closed', () => {});
  app.on('before-quit', (e) => {
    if (quitting || !host) return;
    e.preventDefault();
    quitting = true;
    desks?.book.close();
    desks?.presence.close();
    account.close();
    void Promise.allSettled([desks?.closeAll(), host.stop()])
      .then(() => (restarting ? app.relaunch(again()) : updater?.installAtExit()))
      .finally(() => app.exit(0));
  });
  void app.whenReady().then(async () => {
    if (before === 'moved' && startedWithWindows()) {
      if (!process.env.PORTABLE_EXECUTABLE_FILE) app.setLoginItemSettings({ openAtLogin: true, ...loginItem() });
      app.setLoginItemSettings(FORMER_LOGIN_ITEM);
    }
    lockDown();
    Menu.setApplicationMenu(null);
    applyLook(settings.get('look'));
    await settings.init();
    const win32 = loadWin32();
    host = new Host(settings, win32, { changed: pushState, online: () => void desks?.book.sync(), ask, indicator: showIndicator }, account);
    desks = new DeskWindows(settings, clientDir(), {
      changed: pushState,
      server: () => host.ownServer,
      ownId: () => host.id,
      // In a test the window is there, but out of sight.
      visible: () => env.e2e || mainVisible(),
      badge: (server) => account.badge(server),
      openAccount: () => {
        if (!env.e2e) showMain();
        mainIpc.send('goto', 'account');
      },
      deviceName: os.hostname(),
      clipboard: host.clipboard,
      downloads: uploadDir,
      recordings: recordingDir,
      // Tests must not open a dialog on somebody's screen.
      print: env.dryInput ? async (file) => process.stdout.write(`PRINT ${file}\n`) : printPdf,
      sendMagic,
    });
    desks.init();
    desks.book.start(await settings.book());
    updater = new Updater(settings, {
      changed: pushState,
      inUse: () => host.sessions.manager.peers.length > 0 || desks.count > 0,
      visible: () => mainWindow?.isVisible() ?? false,
      quit: () => app.quit(),
      forced: () => host.mustUpdate,
      tell: () => {
        if (!mainVisible() || !mainWindow?.isFocused()) notify(t('JRYDesk 有新版本'), t('按一下查看'), false, showMain);
      },
    });
    wireMain();
    tray = new Tray(nativeImage.createFromPath(asset('icon.ico')));
    tray.on('click', showMain);
    trayKey = '-';
    updateTray();
    openMain();
    await host.start();
    updater.start();
    news.start();
  }).catch((e: Error) => {
    console.error('startup failed', e.stack);
    if (!env.e2e) dialog.showErrorBox(t('JRYDesk 無法啟動'), e.message);
    app.exit(1);
  });
}
