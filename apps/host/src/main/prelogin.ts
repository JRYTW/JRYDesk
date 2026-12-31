import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { t } from '@jrydesk/i18n';
import { fromBase64Url, PERMISSION_KEYS, socketUrl, type Feature, type HostPlan, type Permissions, type SystemAction } from '@jrydesk/protocol';
import type { RunningServer } from '@jrydesk/server';
import type { DisplayPick } from '../shared/ipc.ts';
import { HostAuth } from './auth.ts';
import { ClipFolders } from './clip-folders.ts';
import { ClipboardHub } from './clipboard-sync.ts';
import { Detours } from './detour.ts';
import { env } from './env.ts';
import { hostFeatures } from './features.ts';
import { packGrants, parseGrants, parseStore, type ResumeGrant, type SignInStore } from './handover.ts';
import { ServiceBackend } from './input/backends.ts';
import { InputDevice } from './input/controller.ts';
import { union } from './input/coords.ts';
import { startLanServer } from './lan-server.ts';

import type { PcClipboard } from './pc-clipboard.ts';
import { PRELOGIN_DATA } from './service/installer.ts';
import type { ServiceScreen } from './service/protocol.ts';
import { ServiceLink } from './service/service-link.ts';
import { GuestTime } from './session-limit.ts';
import { Sessions, type SeatDeps } from './sessions.ts';
import { dialServer } from './dial.ts';
import { SignalingClient } from './signaling-client.ts';
import { UploadStore } from './upload-store.ts';
import { lockDown, setSwitches } from './windows.ts';

const FEATURES: readonly Feature[] = ['people', 'auto', 'code', 'desk', 'sas'];
const GOODBYE_MS = 300;
const MAX_LOG = 200_000;

/** Nobody is signed in, so there is no clipboard. */
const noClipboard: PcClipboard = {
  sequence: () => 0, isPrivate: () => true, read: async () => '', write: async () => {},
  files: async () => null, writeFiles: async () => {}, image: async () => null, writeImage: async () => {},
};

/**
 * This computer while nobody is signed in: started by the system service in session 0, without a desktop of its own. It
 * shows and operates the sign-in screen through the service, and leaves as soon as JRYDesk of a user takes over.
 */
class SignInHost {
  private readonly link = new ServiceLink({
    role: 'prelogin', version: app.getVersion(),
    ...(env.servicePipe ? { pipe: env.servicePipe, open: () => ({ ownedBySystem: true, close: () => {} }) } : {}),
  });
  private raw = '';
  private store: SignInStore | null = null;
  private auth: HostAuth | null = null;
  private sessions: Sessions | null = null;
  private signaling: SignalingClient | null = null;
  private server: RunningServer | null = null;
  private hostId: string | null = null;
  private grants: ResumeGrant[] = [];
  private screens = '';
  private leaving = false;
  /** Newer than the one in the store. */
  private plan: HostPlan | null = null;
  private readonly backend = new ServiceBackend(this.link, () => union(this.link.state?.screens ?? []));

  async run(): Promise<void> {
    const { link } = this;
    link.on('store', (blob) => {
      this.raw = blob;
      this.store = parseStore(blob);
    });
    link.on('handoff', (blob) => {
      this.grants = parseGrants(blob);
      console.log(`${this.grants.length} sessions to go on with`);
      // The app may be slower to leave than this host is to start.
      this.goOn();
    });
    link.on('picture', (p, done) => (this.sessions ? this.sessions.rtc.picture(p, done) : done()));
    link.on('state', () => this.stateChanged());
    link.on('inputFailed', () => this.tellAll(t('目前畫面不接受輸入（PD-704）')));
    link.on('failed', () => this.tellAll(t('無法執行（PD-708）')));
    link.on('standDown', (why) => {
      console.log('leaving', why);
      void this.leave();
    });
    link.on('mode', (mode) => {
      if (mode === 'active') void this.online().catch((e: Error) => this.fail(e));
      else if (mode === 'absent') void this.leave();
    });
    link.start();
    await link.ready();
    if (link.mode === 'absent') await this.leave();
  }

  private fail(e: Error): void {
    console.error('sign-in host', e.stack ?? e.message);
    app.exit(1);
  }

  private tellAll(why: string): void {
    for (const s of this.sessions?.all ?? []) s.live.sayFailed(why);
  }

  private screen(id: string): ServiceScreen | null {
    return this.link.state?.screens.find((s) => String(s.id) === id) ?? null;
  }

  private stateChanged(): void {
    const screens = JSON.stringify(this.link.state?.screens ?? []);
    const moved = screens !== this.screens;
    this.screens = screens;
    for (const { live } of this.sessions?.all ?? []) {
      live.pause();
      if (moved) live.displaysChanged();
      live.sayPlace();
    }
    this.watch();
  }

  private watch(): void {
    const ids = (this.sessions?.watched ?? []).map(Number).filter((id) => id > 0);
    this.link.watch(ids.length > 0, ids);
    if (this.sessions) this.signaling?.report(this.sessions.notes());
  }

  // --------------------------------------------------------------- online

  private async online(): Promise<void> {
    const { store } = this;
    if (this.sessions || this.leaving) return;
    if (!store) return this.fail(new Error('no settings'));
    const auth = (this.auth = new HostAuth(store.salt));
    auth.loadUnattended(store.unattended ? fromBase64Url(store.unattended) : null);
    for (const o of store.others ?? []) auth.loadUnattended(fromBase64Url(o.key), o.id);
    auth.twoFactor.load(store.twoFactor);
    auth.loadTrusted(store.trusted);
    // A recovery code is used up. Whatever a newer version keeps in there stays.
    auth.twoFactor.onChange = () => this.link.store(JSON.stringify({ ...(JSON.parse(this.raw) as object), twoFactor: auth.twoFactor.stored }));
    this.plan = store.plan ?? null;
    this.goOn();
    const input = new InputDevice(this.backend);
    const sessions = (this.sessions = new Sessions({
      auth, hostName: (os.hostname() || 'Windows').slice(0, 64),
      hostId: () => this.hostId,
      roleFor: (_origin, deviceId, epoch) => ({ id: 'sign-in', name: '', permissions: this.limited(deviceId, auth.secretAt(epoch)) }),
      role: () => undefined,
      allowPrompt: () => false,
      allowMany: () => store.allowMany,
      ask: async () => null,
      signaling: () => this.signaling,
      live: () => this.liveDeps(input),
      plan: () => (store.mode === 'internet' ? this.plan : null),
      guest: new GuestTime(),
      detours: new Detours(),
      pick: (id) => this.pick(id),
      people: () => this.watch(),
      looks: () => this.watch(),
      entered: () => console.log('someone is here'),
      left: () => console.log('someone left'),
      changed: () => {},
    }));
    for (const g of this.grants) if (g.since) sessions.limits.goOn(g.deviceId, g.since);
    sessions.rtc.init(false);

    let url = store.mode === 'internet' ? socketUrl(store.server) : '';
    if (store.mode === 'lan') {
      this.server = await startLanServer(true);
      if (!this.server) return this.fail(new Error('no port'));
      url = `ws://127.0.0.1:${this.server.port}/ws`;
    }
    if (this.leaving) return;
    this.signaling = new SignalingClient(url, (os.hostname() || 'Windows').slice(0, 64), { ...store.identity }, {
      online: (id, plan) => {
        this.hostId = id;
        this.plan = plan;
        sessions.limits.update();
        console.log('online');
        if (env.e2e) process.stdout.write(`E2E_READY ${JSON.stringify({ id, port: this.server?.port ?? null })}\n`);
      },
      plan: (plan) => {
        this.plan = plan;
        sessions.limits.update();
      },
      offline: () => sessions.manager.signalingLost(),
      replaced: () => console.error('replaced'),
      sessionNew: (id, ip, ice) => sessions.manager.sessionNew(id, ip, ice),
      relay: (id, data) => sessions.manager.relay(id, data),
      sessionEnd: (id) => sessions.manager.sessionEnd(id),
      sessionStop: (id) => sessions.manager.close(id, 'closed-by-host'),
      sessionLevel: (id, level) => sessions.setLevel(id, level),
      problem: (code) => console.error('server', code),
      wake: () => {},
      // Not a word about a pass: the server knows whose computer this is.
    }, store.serverKey, () => ({ app: app.getVersion(), ...(store.wake ? { wake: store.wake } : {}), ...(store.presence ? { presence: store.presence } : {}) }), store.mode === 'internet' ? dialServer(url) : undefined);
    this.signaling.start();
  }

  private goOn(): void {
    for (const g of this.sessions ? this.grants : []) if (g.since) this.sessions!.limits.goOn(g.deviceId, g.since);
    this.auth?.importResume(this.grants.filter((g) => g.origin === 'unattended' || g.origin === 'persistent')
      .map((g) => ({ ...g, permissions: g.permissions && this.limited(g.deviceId, g.by, g.permissions) })));
  }

  /** Only what the user allowed, and of that only what is possible here. */
  private limited(deviceId: string, secret?: string, p?: Permissions): Permissions {
    const role = this.store?.special?.[deviceId] ?? this.store?.others?.find((o) => o.id === secret) ?? this.store;
    const may: Partial<Permissions> = { input: role?.input === true && p?.input !== false, system: role?.system === true && p?.system !== false };
    return Object.fromEntries(PERMISSION_KEYS.map((k) => [k, may[k] === true])) as Permissions;
  }

  private liveDeps(input: InputDevice): SeatDeps {
    const { link } = this;
    return {
      features: hostFeatures((f) => FEATURES.includes(f)),
      displays: {
        list: () => (link.state?.screens ?? []).map((s) => ({ id: String(s.id), name: s.name, width: s.width, height: s.height, primary: s.primary })),
        bounds: (id) => this.screen(id),
      },
      input,
      cursor: () => this.backend.cursor(),
      wake: () => null,
      lan: () => null,
      presence: () => null,
      moved: () => {},
      wallpaper: async () => '',
      clipboard: new ClipboardHub(noClipboard, new ClipFolders(path.join(app.getPath('userData'), 'clip'))),
      files: { roots: async () => [], uploadDir: () => '', store: new UploadStore(null) },
      system: async (a: SystemAction) => (a === 'sas' ? link.sas() : (a === 'restart' || a === 'shutdown') && link.power(a)),
      chat: () => {},
      draw: () => {},
      privacy: { on: () => false, set: () => {} },
      place: () => ({ where: link.state?.where ?? 'login', service: link.state?.agent ?? false }),
      trusts: false,
    };
  }

  private pick(id: string): DisplayPick {
    const s = this.screen(id);
    return { id, longSide: s ? Math.max(s.width, s.height) : 0, service: Number(id) };
  }

  // -------------------------------------------------------------- leaving

  /** The service ends this program 5 s after it said to stand down. */
  private async leave(): Promise<void> {
    if (this.leaving) return;
    this.leaving = true;
    const { auth, sessions, link } = this;
    if (auth && sessions) {
      const active = sessions.all.length > 0;
      sessions.manager.shutdown('handoff');
      // What the user had allowed goes back unchanged; nothing was decided here.
      const known = new Map(this.grants.map((g) => [g.deviceId, g.permissions]));
      const grants = auth.exportResume(false).map((g) => ({ ...g, permissions: known.get(g.deviceId) ?? null, since: sessions.limits.since(g.deviceId) ?? undefined }));
      if (grants.length > 0) link.handoff(packGrants(grants));
      if (active) await new Promise((r) => setTimeout(r, GOODBYE_MS));
    }
    this.signaling?.stop();
    await Promise.race([this.server?.close().catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
    link.stop();
    app.exit(0);
  }
}

app.setPath('userData', env.userData ?? PRELOGIN_DATA);
setSwitches(false);
if (app.isPackaged) {
  // There is no console, and nobody who could look at one. Line by line, so that the last one before a crash is there too.
  const log = path.join(app.getPath('userData'), 'last.log');
  let room = MAX_LOG / 2;
  const write = (line: string, flag = 'a') => {
    if ((room -= line.length) < 0) return;
    try {
      fs.writeFileSync(log, line, { flag });
    } catch { /* It works without. */ }
  };
  const before = fs.statSync(log, { throwIfNoEntry: false })?.size ?? 0;
  write(`${new Date().toISOString()} started, ${app.getVersion()}\n`, before > MAX_LOG / 2 ? 'w' : 'a');
  for (const k of ['log', 'warn', 'error'] as const) console[k] = (...args: unknown[]) => write(`${new Date().toISOString()} ${args.map(String).join(' ')}\n`);
}
process.on('uncaughtException', (e) => console.error('uncaught', e.stack ?? e.message));
process.on('unhandledRejection', (e) => console.error('unhandled', e instanceof Error ? e.stack : typeof e));
app.on('window-all-closed', () => {});
void app.whenReady().then(() => {
  lockDown();
  return new SignInHost().run();
}).catch((e: Error) => {
  console.error('startup failed', e.stack);
  app.exit(1);
});
