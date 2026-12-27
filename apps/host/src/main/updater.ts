import { spawn } from 'node:child_process';
import path from 'node:path';
import { app, net, powerMonitor, shell } from 'electron';
import { t } from '@jrydesk/i18n';
import { MAX_UPDATE_BYTES, updatePath, type UpdateInfo } from '@jrydesk/protocol';
import type { UpdateView } from '../shared/ipc.ts';
import { config } from '../shared/config.ts';
import { env } from './env.ts';
import type { Settings } from './settings.ts';
import pkg from '../../package.json' with { type: 'json' };
import { download, fetchUpdate, isOffer, matches, readPublicKey, UpdateError, type Fetch } from './update-core.ts';

const FIRST_MS = 5000;
const EVERY_MS = 3600_000;
/** Opening the window looks again when the last look is older than this. */
const AGAIN_MS = 10 * 60_000;
const IDLE_SECONDS = 600;
/** A forced update that is not there yet is looked for this often. */
const FORCED_MS = 10 * 60_000;
/** What people see. The version stays, the number in brackets grows with every build. */
export const BUILD: number = pkg.release;

export interface UpdaterHooks {
  changed(): void;
  /** Someone controls this PC, or it controls another one. */
  inUse(): boolean;
  /** Is the main window open? Then nothing starts again by itself, and after an update it comes back. */
  visible(): boolean;
  quit(): void;
  /** The server asks for the newest version. */
  forced(): boolean;
  /** A new version is there, for the first time. */
  tell(): void;
}

const request: Fetch = (url, init) => net.fetch(url, init as RequestInit) as Promise<Response>;

/** Spec 5. Everything that decides what is acceptable lives in update-core.ts. */
export class Updater {
  private readonly key = readPublicKey(env.updateKey ?? config.updateKey);
  private readonly folder = env.updatesFolder ?? config.updatesFolder;
  /** Installing means running the setup over the installed copy; other copies can only point to the new one. */
  private readonly installed = (app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE) || env.updateKey !== null;
  private view_: UpdateView = { state: 'idle', version: '', notes: [], progress: 0, checkedAt: null, detail: '', ask: false, forced: false };
  private info: NonNullable<UpdateInfo['windows']> | null = null;
  private file: string | null = null;
  private working = false;
  private shown = 0;
  private looked = 0;
  /** The version that is offered in the window now. */
  private asking = '';
  private launched = false;
  private wanted = false;

  constructor(private readonly settings: Settings, private readonly hooks: UpdaterHooks) {}

  start(): void {
    setTimeout(() => void this.first(), FIRST_MS);
    // Not while the question is on the screen.
    setInterval(() => void (this.view().ask || this.check()), EVERY_MS);
    setInterval(() => this.installWhenIdle(), 60_000);
  }

  private get server(): string | null {
    return this.settings.get('mode') === 'internet' ? this.settings.get('serverUrl') || null : null;
  }

  view(): UpdateView {
    if (!this.key || !this.server) return { ...this.view_, state: 'off', version: '' };
    const { state, version } = this.view_;
    const forced = this.hooks.forced();
    return { ...this.view_, forced, ask: version !== '' && (forced || version === this.asking) && (state === 'ready' || state === 'manual') };
  }

  /** The window with the offer can be seen: next time it is only a line in the settings. */
  seen(): void {
    if (this.view().ask && this.settings.get('updateAsked') !== this.asking) void this.settings.set({ updateAsked: this.asking });
  }

  later(): void {
    this.seen();
    this.asking = '';
    this.hooks.changed();
  }

  private offer(state: 'ready' | 'manual', wanted: boolean): void {
    const { version } = this.view_;
    const fresh = this.settings.get('updateAsked') !== version && this.asking !== version;
    if (wanted || fresh) this.asking = version;
    this.set({ state });
    if (fresh) this.hooks.tell();
  }

  /** The window was opened. */
  opened(): void {
    if (this.view_.state !== 'ready' && this.view_.state !== 'manual' && Date.now() - this.looked > AGAIN_MS) void this.check();
  }

  /** Somebody pressed the button, so the answer comes as a question, also when it was put off before. */
  async ask(): Promise<void> {
    this.wanted = true;
    await this.check();
  }

  /** An update that was fetched before the program was closed is installed now, unless somebody is waiting for the program. */
  private async first(): Promise<void> {
    let fetched = false;
    await this.check(() => (fetched = true));
    if (!fetched && this.mayInstall() && !this.hooks.visible()) await this.install();
  }

  private set(patch: Partial<UpdateView>): void {
    this.view_ = { ...this.view_, ...patch };
    this.hooks.changed();
  }

  async check(loading: () => void = () => {}): Promise<void> {
    const { key, server } = this;
    if (!key || !server || this.working) return;
    this.working = true;
    this.looked = Date.now();
    this.set({ state: 'checking', detail: '' });
    try {
      const offer = (await fetchUpdate(server, this.folder, key, request)).windows;
      if (!offer || !isOffer(offer, { version: app.getVersion(), build: BUILD })) {
        this.info = this.file = null;
        return this.set({ state: 'idle', version: '', notes: [], checkedAt: Date.now() });
      }
      this.info = offer;
      this.set({ version: offer.build ? `${offer.shown ?? offer.version} (${offer.build})` : offer.version, notes: offer.notes, checkedAt: Date.now() });
      if (!this.installed) return this.offer('manual', this.wanted);
      this.set({ state: 'downloading', progress: 0 });
      this.file = await download(server, this.folder, offer.setup, path.join(app.getPath('userData'), 'updates'), request, (progress) => {
        loading();
        if (Date.now() - this.shown < 400) return;
        this.shown = Date.now();
        this.set({ progress });
      });
      this.set({ progress: 1 });
      this.offer('ready', this.wanted);
    } catch (e) {
      this.info = this.file = null;
      // Chromium's own messages (net::ERR_…) mean nothing to people.
      this.set({ state: 'error', version: '', detail: e instanceof UpdateError ? e.message : t('無法取得更新（PD-844）') });
    } finally {
      this.working = this.wanted = false;
    }
  }

  async install(): Promise<void> {
    const { info, server } = this;
    if (this.view_.state === 'manual' && info && server) {
      this.later();
      await shell.openExternal(server + updatePath(this.folder, (info.portable ?? info.setup).file));
      return;
    }
    if (await this.launch(true)) this.hooks.quit();
  }

  /** The program is closed anyway: the next start is the new version. */
  async installAtExit(): Promise<void> {
    if (this.mayInstall()) await this.launch(false);
  }

  /** `again`: the setup starts the app when it is done. */
  private async launch(again: boolean): Promise<boolean> {
    const { info, file } = this;
    if (this.view_.state !== 'ready' || !info || !file || this.working || this.launched) return false;
    this.working = true;
    try {
      // The file has been lying around in a folder that other programs can write to.
      if (info.setup.size > MAX_UPDATE_BYTES || !(await matches(file, info.setup))) {
        this.file = null;
        this.set({ state: 'error', detail: t('安裝檔已被更動（PD-845）') });
        return false;
      }
      await this.settings.set({ updateTried: this.view_.version, updateAsked: this.view_.version, updateReopen: this.hooks.visible() });
      if (env.updateKey !== null) {
        console.log(`E2E_INSTALL ${file}${again ? '' : ' at exit'}`);
        return false;
      }
      // The setup waits for this process to end and replaces the files. With --force-run it starts the app again, with --updated.
      const child = spawn(file, ['--updated', '/S', ...(again ? ['--force-run'] : [])], { detached: true, stdio: 'ignore' });
      await new Promise<void>((ok, no) => child.once('spawn', ok).once('error', no));
      child.unref();
      return (this.launched = true);
    } catch {
      this.set({ state: 'error', detail: t('無法啟動安裝程式（PD-846）') });
      return false;
    } finally {
      this.working = false;
    }
  }

  /** By itself. One attempt for each version: a setup that fails must not restart the PC's host every ten minutes. */
  private mayInstall(): boolean {
    return this.view_.state === 'ready' && (this.settings.get('autoUpdate') || this.hooks.forced()) && !this.hooks.inUse() && this.settings.get('updateTried') !== this.view_.version;
  }

  private installWhenIdle(): void {
    const forced = this.hooks.forced(), { state } = this.view_;
    if (forced && (state === 'idle' || state === 'error') && Date.now() - this.looked > FORCED_MS) void this.check();
    if (this.mayInstall() && (forced || powerMonitor.getSystemIdleTime() >= IDLE_SECONDS)) void this.install();
  }
}
