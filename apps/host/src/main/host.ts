import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import QRCode from 'qrcode';
import { t } from '@jrydesk/i18n';
import { formatHostId, MAX_CHAT_CHARS, normalizeJoinCode, normalizeServer, parseWakeInfo, PERMISSION_KEYS, presenceProof, randomToken, socketUrl, toBase32, totpUri, type FileEntry, type HostPlan, type PermissionKey, type SystemAction, type WakeInfo, type WakeRecord } from '@jrydesk/protocol';
import type { RunningServer } from '@jrydesk/server';
import { cleanRoleName, ENTRIES, FULL, MAX_ROLES, NOTHING, shownRole, STANDARD, VIEW, type Entry, type Role } from '../shared/roles.ts';
import type { AppState, ChatItem, DisplayPick, HardwareMode, IndicatorInfo, SecretCode, ServerMode, ServerStatus } from '../shared/ipc.ts';
import type { Account } from './account.ts';
import { BUILD } from './updater.ts';
import { HostAuth, isWeakPassword, MAIN, MIN_UNATTENDED_CHARS, type Origin } from './auth.ts';
import { Blocks } from './blocks.ts';
import { Blackout, type Screens } from './blackout.ts';
import { ClipFolders } from './clip-folders.ts';
import { ClipboardHub } from './clipboard-sync.ts';
import { Displays } from './displays.ts';
import { DrawWindows } from './draw-windows.ts';
import type { Desk } from './desk-book.ts';
import { graphicsCards } from './encoder.ts';
import { env } from './env.ts';
import { FakeClipboard } from './fake-clipboard.ts';
import { Detours } from './detour.ts';
import { dialServer, obstacle } from './dial.ts';
import { FakeDesktop } from './fake-desktop.ts';
import { hostFeatures } from './features.ts';
import { mergeRecovery, packGrants, packStore, parseGrants, parseStore } from './handover.ts';
import { DryBackend, RoutedBackend, ServiceBackend, Win32Backend } from './input/backends.ts';
import { InputDevice, type InputBackend } from './input/controller.ts';
import { union } from './input/coords.ts';
import type { Win32 } from './input/winapi.ts';
import { isLanSession, LanDoor } from './lan-door.ts';
import { LinkLog } from './link-log.ts';
import { FIRST_PORT, LAST_PORT, startLanServer } from './lan-server.ts';
import type { DisplaySource } from './live-session.ts';
import { notify } from './notify.ts';
import { parseProfiles, powershell, PROFILE_QUERY, rankAddresses, type LanAddress, type Profile } from './network.ts';
import { Pointer, pointerStore } from './pointer.ts';
import { PrintJobs } from './print.ts';
import { fakeWallpaper, Wallpaper } from './wallpaper.ts';
import { AccessLog } from './access-log.ts';

import { SecureDesk } from './secure-desk.ts';
import { PRINT_FILE } from './service/installer.ts';
import { PrivacyScreen, privacySupported } from './service/privacy-screen.ts';
import { ServiceLink } from './service/service-link.ts';
import type { Presence } from './discovery.ts';
import { GuestTime } from './session-limit.ts';
import type { Peer } from './session-manager.ts';
import { Sessions, type SeatDeps } from './sessions.ts';
import type { Settings } from './settings.ts';
import { SignalingClient, type Announcement, type Identity, type Invitation } from './signaling-client.ts';
import { SYSTEM_COMMANDS } from './system-actions.ts';
import { nativeExe, SystemSetup } from './system-service.ts';
import { UploadStore } from './upload-store.ts';
import { Whiteboard } from './whiteboard.ts';
import { windowsClipboard } from './win-clipboard.ts';
import { broadcasts, parseWakeHardware, sendUdp, WAKE_QUERY, wakeInfo, WakeHelper, wakeRecord, type SendUdp, type WakeHardware } from './wake.ts';

export interface HostUi {
  changed(): void;
  online(): void;
  ask(who: { name: string; ip: string }, signal: AbortSignal): Promise<Role | { blockMs: number } | null>;
  indicator(info: IndicatorInfo): void;
}

const MAX_CHAT = 200;
/** For `bye` and session:end to leave. */
const GOODBYE_MS = 300;
/** Asking the graphics card for its name takes a moment, which nobody should wait for. */
const CARDS_MS = 15_000;

/** The router may not have been talked to yet right after Windows starts. */
const GATEWAY_RETRY_MS = 30_000;
const GATEWAY_ATTEMPTS = 3;

const isBuiltIn = (id: string) => id === FULL || id === STANDARD || id === VIEW;
const print = (line: string): void => void process.stdout.write(`${line}\n`);
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** In tests nothing goes out to the network that the PC is in. */
export const sendMagic: SendUdp = env.dryInput
  ? async (packet, targets) => void print(`WAKE ${JSON.stringify({ mac: Buffer.from(packet.slice(6, 12)).toString('hex'), to: targets.map((t) => `${t.address}:${t.port}`) })}`)
  : sendUdp;

export class Host {
  readonly auth: HostAuth;
  readonly sessions: Sessions;
  readonly service = new ServiceLink({
    role: 'app', version: app.getVersion(),
    ...(env.servicePipe ? { pipe: env.servicePipe, open: () => ({ ownedBySystem: true, close: () => {} }) } : {}),
  });
  readonly setup: SystemSetup;

  /** Small copy of the desktop background; '' without one. */
  readonly wallpaper: () => Promise<string>;
  readonly log: AccessLog;
  readonly blocks: Blocks;
  readonly board: Whiteboard;
  private readonly desk: SecureDesk;
  private readonly blackout: Blackout;
  private readonly prints: PrintJobs;
  readonly hostName = (os.hostname() || 'Windows').slice(0, 64);
  private readonly displays: DisplaySource;
  /** Tests run on a PC that someone is using. */
  private readonly testClipboard = env.dryInput ? new FakeClipboard(print, path.join(app.getPath('userData'), 'fake-clipboard.json')) : null;
  private readonly fake: FakeDesktop | null = env.fakeScreen ? new FakeDesktop((state) => this.sessions.rtc.command({ c: 'fake', state }), print, this.testClipboard!) : null;
  private readonly backend: InputBackend;
  /** One for all sessions: releases that Windows refused are retried after the session is over. */
  private readonly input: InputDevice;
  /** Of this PC, for sessions and controller windows alike. */
  readonly clipboard: ClipboardHub;
  private readonly uploads = new UploadStore(path.join(app.getPath('userData'), 'uploads.json'));
  private server: RunningServer | null = null;
  private signaling: SignalingClient | null = null;
  private hostId: string | null = null;
  private onlineSince: number | null = null;
  private readonly pointer: Pointer;
  /** The setting that Chromium was started with. */
  private readonly hardwareMode: HardwareMode;
  /** The server wants a join code. */
  private unknown = false;
  private looking = false;
  private status: ServerStatus = 'starting';
  private detail = '';
  private chat: ChatItem[] = [];
  private hardware: WakeHardware | null = null;
  private wakeKey = '';
  /** Beside the internet server: whoever is on the same network comes in here. */
  private readonly door = new LanDoor({
    hostName: this.hostName,
    key: () => this.settings.secretKey('lanKey'),
    events: {
      sessionNew: (id, ip, ice) => this.sessions.manager.sessionNew(id, ip, env.ice ?? ice),
      relay: (id, data) => this.sessions.manager.relay(id, data),
      sessionEnd: (id) => this.sessions.manager.sessionEnd(id),
      lost: () => this.sessions.manager.signalingLost(isLanSession),
    },
    changed: () => this.sayLan(),
  });
  /** What the server was told last. */
  private announced = '';
  private readonly helper = new WakeHelper(sendMagic, () => broadcasts(os.networkInterfaces()));
  private addresses: LanAddress[] = [];
  private profiles: Profile[] = [];
  private qr: { text: string; image: string } | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private restarting: Promise<void> = Promise.resolve();
  private readySaid = false;
  /** What this computer is for its server; null while it is offline. */
  private known: { identity: Identity; serverKey: string | null } | null = null;
  private stored = '';

  constructor(
    private readonly settings: Settings,
    win32: Win32,
    private readonly ui: HostUi,
    private readonly account: Account,
  ) {
    const { fake } = this;
    this.hardwareMode = settings.get('hardware');
    this.pointer = new Pointer(env.dryInput ? null : win32, pointerStore(app.getPath('userData')));
    const wallpaper = new Wallpaper(() => win32.wallpaper());
    this.blocks = new Blocks(() => settings.get('blocked'), (blocked) => void settings.set({ blocked }));
    this.log = new AccessLog(env.userData ?? app.getPath('userData'), () => this.changed());
    this.wallpaper = env.dryInput ? async () => fakeWallpaper() : () => wallpaper.read();
    this.displays = fake ?? new Displays(win32, () => {
      this.sessions.rtc.refreshSources();
      for (const s of this.sessions.all) s.live.displaysChanged();
      this.desk.watch();
    });
    const direct = fake ? new DryBackend(print, fake.win32, (a) => fake.apply(a)) : env.dryInput ? new DryBackend(print, win32) : new Win32Backend(win32);
    const virtual = () => (fake ? union(fake.list().map((d) => fake.bounds(d.id)!)) : win32.virtualScreen());
    const hidden = () => (fake ? false : win32.desktopHidden());
    this.desk = new SecureDesk(this.service, {
      hidden,
      watched: () => this.sessions.watched.map((id) => this.displays.bounds(id)).filter((b) => b !== null),
      idle: () => this.sessions.rtc.command({ c: 'forget-pictures' }),
    });
    this.desk.onChange = (moved) => this.placeChanged(moved);
    this.backend = new RoutedBackend(
      direct, new ServiceBackend(this.service, virtual, () => win32.buttonsSwapped()),
      () => this.desk.helped, () => (fake ? this.desk.place.where !== 'user' : hidden()),
    );
    this.input = new InputDevice(this.backend);
    this.clipboard = new ClipboardHub(this.testClipboard ?? windowsClipboard(win32), new ClipFolders(path.join(env.userData ?? app.getPath('temp'), 'JRYDesk', 'clip')));
    this.auth = new HostAuth(settings.get('salt'));
    const links = new LinkLog(env.userData ?? app.getPath('userData'));
    this.sessions = new Sessions({
      auth: this.auth,
      hostName: this.hostName,
      // The door to the local network is open before the server has answered.
      hostId: () => this.hostId ?? this.known?.identity.hostId ?? null,
      roleFor: (origin, deviceId) => this.roleFor(origin, deviceId),
      role: (id) => settings.get('roles').find((r) => r.id === id),
      allowPrompt: () => settings.get('allowPrompt'),
      allowMany: () => this.allowsMany,
      ask: (who, signal) => ui.ask(who, signal),
      blocks: this.blocks,
      signaling: (id) => (isLanSession(id) ? this.door : this.signaling),
      live: (peer) => this.liveDeps(peer),
      plan: () => this.plan,
      note: (id, text) => links.add(id, text),
      guest: new GuestTime(this.settings.get('guest'), (guest) => void this.settings.set({ guest })),
      detours: new Detours(this.settings.get('detours'), (detours) => void this.settings.set({ detours })),
      pick: (id) => this.pick(id),
      people: () => this.peopleChanged(),
      looks: () => this.desk.watch(),
      entered: (live) => {
        const { id, name, ip, origin, deviceId } = live.peer;
        this.log.came(id, name, ip, origin);
        this.prints.each(deviceId, (offer, file) => live.offerPrint(offer, file));
      },
      badged: (peer, badge) => void this.meet(peer, badge),
      refused: (who) => this.log.refused(who.name, who.ip),
      left: (peer) => {
        this.log.left(peer.id);
        this.board.clear(peer.id);
        this.blackout.drop(peer.id);
      },
      changed: () => this.changed(),
    });
    this.board = new Whiteboard(
      fake ? { send: (display, ink) => this.sessions.rtc.command({ c: 'ink', display, ink }), close: () => {} } : new DrawWindows(),
      () => this.showIndicator(),
    );
    this.blackout = new Blackout(env.dryInput ? dryScreens : new PrivacyScreen(nativeExe(), this.service), {
      names: () => this.sessions.manager.peers.filter((p) => p.connected).map((p) => p.name),
      changed: () => {
        for (const s of this.sessions.all) s.live.sayPrivacy();
        this.showIndicator();
      },
      refused: (id, why) => this.sessions.live(id)?.sayFailed(why),
      exit: () => this.disconnect(),
    });
    // Tests bring a folder of their own.
    this.prints = new PrintJobs(env.userData ? path.join(env.userData, 'print', 'output.pdf') : PRINT_FILE, {
      offer: (offer, file) => this.sessions.all.filter((s) => s.live.offerPrint(offer, file)).map((s) => s.peer.deviceId),
      gone: (id) => {
        for (const s of this.sessions.all) s.live.printGone(id);
      },
    });

    this.setup = new SystemSetup(this.service, { changed: () => this.changed(), autostart: () => app.setLoginItemSettings({ openAtLogin: true, ...loginItem() }) });
  }

  /** The server asks for the newest version. */
  get mustUpdate(): boolean {
    return this.account.forced;
  }

  /** The window shows something else, and maybe the sign-in host has to know as well. */
  changed(): void {
    this.updateStore();
    this.ui.changed();
  }

  async start(): Promise<void> {
    const { auth, settings } = this;
    const twoFactor = await settings.twoFactor();
    if (twoFactor === 'broken') console.error('settings: two-step verification cannot be read, the unattended password stays off');
    else {
      auth.twoFactor.load(twoFactor);
      for (const { id, key } of await settings.passwordKeys()) auth.loadUnattended(key, id);
    }
    auth.onSecretUsed = (id) => {
      void settings.savePassword(id, { lastUsedAt: Date.now() });
      this.changed();
    };
    auth.twoFactor.onChange = () => {
      void settings.saveTwoFactor(auth.twoFactor.stored);
      this.changed();
    };
    auth.loadTrusted(await settings.trusted());
    auth.onTrustedChange = (list) => {
      void settings.saveTrusted(list);
      this.changed();
    };
    auth.onOneTimeChange = () => this.passwordChanged();
    this.wakeKey = await settings.secretKey('wakeKey');
    this.sessions.rtc.init();
    if (this.fake) this.sessions.rtc.command({ c: 'fake', state: this.fake.state });
    this.prints.start();
    await this.joinService();
    this.refreshAddresses();
    this.pollTimer = setInterval(() => {
      this.refreshAddresses();
      this.updateWake();
    }, 10_000);
    if (this.hardwareMode === 'auto') setTimeout(() => void graphicsCards().then((cards) => (this.sessions.cards = cards)), CARDS_MS).unref();
    await auth.rotateOneTime();
    await this.restart();
  }

  // -------------------------------------------------- server and signaling

  restart(): Promise<void> {
    this.restarting = this.restarting.then(async () => {
      this.sessions.manager.shutdown();
      this.signaling?.stop();
      this.signaling = null;
      await this.door.set(null);
      this.hostId = this.onlineSince = null;
      this.known = null;
      await this.server?.close().catch(() => {});
      this.server = null;
      if (this.service.mode === 'standby') return this.setStatus('standby', t('待命中'));
      this.setStatus('starting');
      let url: string;
      let key = 'lan';
      let serverKey: string | null = null;
      this.unknown = false;
      await this.account.use();
      if (this.settings.get('mode') === 'internet') {
        key = new URL(this.settings.get('serverUrl')).origin;
        url = socketUrl(key);
        serverKey = await this.settings.serverKey(key);
      } else {
        // The sign-in host may just be leaving.
        this.server = await startLanServer(this.service.mode === 'active');
        if (!this.server) return this.setStatus('error', t('無法使用連接埠 {ports}', { ports: `${FIRST_PORT}–${LAST_PORT}` }));
        url = `ws://127.0.0.1:${this.server.port}/ws`;
      }
      const identity = await this.settings.identity(key);
      // Before the server answers: a password that is changed meanwhile must not stay valid at the sign-in screen.
      this.known = { identity, serverKey };
      this.updateStore();
      this.signaling = new SignalingClient(url, this.hostName, identity, {
        online: (id, plan) => {
          this.hostId = id;
          this.unknown = false;
          this.onlineSince = Date.now();
          if (key !== 'lan') this.setPlan(key, plan);
          void this.settings.saveIdentity(key, identity);
          if (key !== 'lan') void this.door.set(id);
          this.setStatus('online');
          this.sayReady();
          this.ui.online();
        },
        plan: (plan) => {
          this.setPlan(key, plan);
          void this.account.refresh();
        },
        offline: () => {
          this.onlineSince = null;
          this.sessions.manager.signalingLost((id) => !isLanSession(id));
          this.setStatus('connecting');
        },
        replaced: () => this.setStatus('replaced', t('ID 已在別處使用（PD-821）')),
        sessionNew: (id, ip, ice) => this.sessions.manager.sessionNew(id, ip, env.ice ?? ice),
        relay: (id, data) => this.sessions.manager.relay(id, data),
        sessionEnd: (id) => this.sessions.manager.sessionEnd(id),
        sessionStop: (id) => this.sessions.manager.close(id, 'closed-by-host'),
        sessionLevel: (id, level) => this.sessions.setLevel(id, level),
        problem: (code) => {
          this.unknown = code === 'server-key';
          // Signed in, and still not let in: maybe this device was signed out somewhere else.
          if (this.unknown && this.account.view.state === 'in') void this.account.refresh();
          this.detail = {
            'bad-version': t('請更新 JRYDesk（PD-101）'), 'rate-limited': t('伺服器忙碌（PD-106）'),
            'server-key': t('需要加入碼（PD-107）'), blocked: t('已被伺服器停用（PD-109）'),
          }[code] ?? '';
          this.ui.changed();
        },
        unreachable: () => void this.explain(key),
        wake: (macs) => void this.helper.help(macs),
      }, serverKey, () => {
        const now = this.announcement;
        this.announced = JSON.stringify(now);
        return now;
      }, key === 'lan' ? undefined : dialServer(url));
      this.setStatus('connecting');
      this.signaling.start();
      // Without the internet, too, once there is an id.
      if (key !== 'lan' && identity.hostId) void this.door.set(identity.hostId);
    }).catch(() => this.setStatus('error', t('無法啟動服務')));
    return this.restarting;
  }

  /** The network of a school or a company may be the reason, and then somebody has to know which. */
  private async explain(server: string): Promise<void> {
    if (server === 'lan' || this.looking) return;
    this.looking = true;
    const what = await obstacle(server).finally(() => (this.looking = false));
    if (this.status !== 'connecting' || this.unknown || this.origin !== server) return;
    this.detail = what === null ? '' : {
      'no-network': t('這台電腦沒有連上網路（PD-410）'), 'no-name': t('這個網路找不到伺服器（PD-411）'), 'no-way': t('這個網路連不到伺服器（PD-412）'),
      certificate: t('連線的憑證不受信任（PD-413）'), proxy: t('代理伺服器不放行（PD-414）'), stranger: t('這個網路封鎖了伺服器（PD-415）'),
    }[what];
    this.changed();
  }

  private get origin(): string | null {
    return this.settings.get('mode') === 'internet' ? new URL(this.settings.get('serverUrl')).origin : null;
  }

  // ------------------------------------------------------ account and plan

  /** What the server said last about this computer: it counts without the internet, too. */
  /** Several people at once is part of a membership, wherever there are any. */
  private get allowsMany(): boolean {
    return this.settings.get('allowMany') && !(this.plan?.limits && this.plan.plan === 'free');
  }

  get plan(): HostPlan | null {
    const { origin } = this;
    return origin ? this.settings.plan(origin) : null;
  }

  private setPlan(origin: string, plan: HostPlan | null): void {
    void this.settings.savePlan(origin, plan);
    this.sessions.limits.update();
    this.changed();
  }

  /** The server has to hear of another account or licence. It may also let this computer in because of it. */
  passChanged(): void {
    if (this.status === 'online') return this.announceAgain();
    // Also with an id: a computer that was signed out keeps it, but the server does not let it in.
    if (!this.signaling || this.status === 'replaced') return;
    this.unknown = false;
    this.detail = '';
    this.signaling.retryNow();
    this.changed();
  }

  private get announcement(): Announcement {
    const wake = this.wakeRecord, own = { app: app.getVersion(), ...(wake ? { wake } : {}) };
    // Behind its own server there is nobody left to ask once this computer sleeps.
    return this.settings.get('mode') === 'internet' ? { pass: this.account.pass, presence: presenceProof(this.wakeKey), ...own } : own;
  }

  /** Somebody who is signed in is shown with their name and what their phone calls itself. */
  private async meet(peer: Peer, badge: string): Promise<void> {
    const person = await this.account.person(badge);
    if (!person || !this.sessions.live(peer.id)) return;
    const device = peer.device ?? peer.name;
    const name = t('{name}的{device}', { name: person.name, device }).slice(0, 64);
    Object.assign(peer, { device, name, picture: person.picture });
    this.log.renamed(peer.id, name);
    this.auth.renamed(peer.deviceId, name);
    this.sessions.peopleChanged();
    this.changed();
  }

  /** While somebody is just coming in it has to wait; the next look at the network tries again. */
  private announceAgain(): void {
    if (this.settings.get('mode') !== 'internet' || !this.sessions.manager.quiet) return;
    if (this.hostId && JSON.stringify(this.announcement) !== this.announced) this.signaling?.refresh();
  }

  /** This computer as the other devices of the account may have it in their list. */
  get entry(): Pick<Desk, 'server' | 'hostId' | 'name' | 'presence' | 'wake'> | null {
    const { origin, hostId } = this;
    const wake = parseWakeInfo(this.wakeInfo);
    return origin && hostId ? { server: origin, hostId, name: this.hostName, presence: this.wakeKey, ...(wake ? { wake } : {}) } : null;
  }

  /** Where phones send their screen; null: nowhere. */
  castPort: number | null = null;

  /** For devices on the same network. */
  get presence(): Presence | null {
    const { url, hostId } = this;
    return url && hostId ? { hostId, name: this.hostName, server: url, cast: this.castPort } : null;
  }

  /** A code with which another computer can use the server. */
  async invite(): Promise<Invitation | null> {
    return this.settings.get('mode') === 'internet' && this.signaling ? this.signaling.invite() : null;
  }

  async join(code: string): Promise<string | null> {
    if (!this.signaling || !code) return t('加入碼不正確（PD-107）');
    return (await this.signaling.join(normalizeJoinCode(code))) ? null : this.unknown ? t('加入碼不正確或已過期（PD-107）') : this.detail || t('無法連線到伺服器（PD-401）');
  }

  reconnect(): void {
    if (this.service.mode === 'standby') return;
    if (this.signaling) {
      this.setStatus('connecting');
      this.signaling.retryNow();
    } else void this.restart();
  }

  private setStatus(s: ServerStatus, detail = ''): void {
    this.status = s;
    if (s !== 'connecting' || detail) this.detail = detail;
    this.changed();
  }

  private sayReady(): void {
    if (!env.e2e || this.readySaid) return;
    this.readySaid = true;
    print(`E2E_READY ${JSON.stringify({ id: this.hostId, password: this.auth.oneTimePassword, port: this.server?.port ?? null })}`);
  }

  private passwordChanged(): void {
    if (env.e2e && this.readySaid) print(`E2E_PASSWORD ${JSON.stringify({ password: this.auth.oneTimePassword })}`);
    this.changed();
  }

  // ------------------------------------------------------ system service

  private async joinService(): Promise<void> {
    const link = this.service;
    link.on('mode', (mode) => {
      // The service came or went while this host is online: nobody has to notice.
      if (mode === 'standby' || this.status === 'standby') void this.restart();
      this.changed();
    });
    link.on('state', () => this.changed());
    link.on('standDown', () => this.handOver());
    link.on('handoff', (blob) => {
      const grants = parseGrants(blob);
      this.auth.importResume(grants);
      for (const g of grants) if (g.since) this.sessions.limits.goOn(g.deviceId, g.since);
    });
    link.on('store', (blob) => {
      const { twoFactor } = this.auth;
      const merged = mergeRecovery(twoFactor.stored, parseStore(blob)?.twoFactor ?? null);
      if (merged) {
        twoFactor.load(merged);
        void this.settings.saveTwoFactor(merged);
      }
      // Always: the service keeps what it hears last.
      this.updateStore(true);
      this.ui.changed();
    });
    link.on('picture', (picture, done) => this.sessions.rtc.picture(picture, done));
    link.on('inputFailed', () => this.tellAll(t('目前畫面不接受輸入（PD-704）')));
    link.on('failed', () => this.tellAll(t('無法執行（PD-708）')));
    if (!app.isPackaged && !env.servicePipe) return;
    link.start();
    await link.ready();
  }

  private tellAll(why: string): void {
    for (const s of this.sessions.all) if (s.peer.permissions.input) s.live.sayFailed(why);
  }

  /** The user signs out, and the sign-in host will go on. */
  sessionEnds(): void {
    if (this.service.mode === 'active') this.handOver();
  }

  /** Another host of this computer goes on: the sign-in host, or that of another user. */
  private handOver(): void {
    this.blackout.end();
    this.sessions.manager.shutdown('handoff');
    const grants = this.auth.exportResume(true).map((g) => ({ ...g, since: this.sessions.limits.since(g.deviceId) ?? undefined }));
    if (grants.length > 0) this.service.handoff(packGrants(grants));
  }

  /** The sign-in host is this computer while nobody is signed in, so it always gets the newest settings. */
  private updateStore(again = false): void {
    const { settings, auth, known } = this;
    if (!known) return;
    const before = (role: Role) => ({ input: role.permissions.input, system: role.permissions.system });
    const { input, system } = before(this.passwordRole(MAIN));
    const others = settings.passwords.flatMap(({ id }) => {
      const key = id === MAIN ? null : auth.unattended(id);
      return key ? [{ id, key, ...before(this.passwordRole(id)) }] : [];
    });
    const special = auth.trustedDevices.filter((d) => d.role || (d.by && d.by !== MAIN)).map((d) => {
      const { permissions: p } = this.roleFor('persistent', d.deviceId);
      return [d.deviceId, { input: p.input, system: p.system }];
    });
    const lan = settings.get('mode') === 'lan';
    const blob = packStore({
      mode: settings.get('mode'), server: lan ? '' : new URL(settings.get('serverUrl')).origin, serverKey: known.serverKey, identity: known.identity,
      wake: this.wakeRecord, salt: settings.get('salt'), unattended: auth.unattended(), ...(others.length > 0 ? { others } : {}), twoFactor: auth.twoFactor.stored,
      trusted: auth.trustedDevices, allowMany: this.allowsMany, input, system, ...(special.length > 0 ? { special: Object.fromEntries(special) } : {}),
      ...(lan ? {} : { presence: presenceProof(this.wakeKey), ...(this.plan ? { plan: this.plan } : {}) }),
    });
    if (blob === this.stored && !again) return;
    this.stored = blob;
    this.service.store(blob);
  }

  /** Lock screen, permission prompt, or back to the desktop. */
  private placeChanged(moved: boolean): void {
    for (const { live } of this.sessions.all) {
      // Whatever is held down would be stuck on the desktop that was left.
      live.pause();
      if (moved) live.recapture();
      live.sayPlace();
    }
  }

  // -------------------------------------------------------------- session

  private liveDeps(peer: Peer): SeatDeps {
    if (this.sessions.all.length === 0) this.chat = [];
    return {
      features: hostFeatures((f) => (f === 'privacy' ? privacySupported() : f === 'sas' ? this.service.mode === 'active' : true)),
      displays: this.displays,
      input: this.input,
      cursor: () => this.backend.cursor(),
      wake: () => this.wakeInfo,
      // The server that this PC is by itself is gone together with it.
      presence: () => (this.settings.get('mode') === 'internet' ? this.wakeKey : null),
      moved: () => this.pointer.moved(),
      lan: () => this.door.info(this.addresses.filter((a) => !a.virtual).map((a) => a.address)),
      wallpaper: () => this.wallpaper(),
      clipboard: this.clipboard,
      files: { roots: () => fileRoots(), uploadDir, store: this.uploads },
      system: async (a) => (a === 'sas' ? this.service.sas() : runSystem(a)),
      chat: (text, at) => this.incomingChat(peer, text, at),
      draw: (m) => {
        const live = this.sessions.live(peer.id);
        // The lock screen and the like are nobody's paper.
        if (!live || this.desk.place.where !== 'user') return;
        if (!this.board.handle(peer, live.displayId, m)) live.sayFailed(t('筆畫太多，請先清除（PD-709）'));
      },
      privacy: { on: () => this.blackout.on, set: (on) => void this.blackout.request(peer.id, on) },
      place: () => this.desk.place,
      trusts: true,
    };
  }

  /** Someone came, left, or may do something else now. */
  private peopleChanged(): void {
    for (const { peer } of this.sessions.all) {
      if (!peer.permissions.draw) this.board.clear(peer.id);
      if (!peer.permissions.privacy) this.blackout.drop(peer.id);
    }
    this.pointer.use(this.sessions.all.some(({ peer }) => peer.connected && peer.permissions.input));
    this.blackout.people();
    this.desk.watch();
    this.showIndicator();
    this.signaling?.report(this.sessions.notes(isLanSession));
    this.changed();
  }

  private showIndicator(): void {
    this.ui.indicator({
      people: this.sessions.manager.peers.map((p) => ({
        id: p.id, name: p.name, startedAt: p.startedAt,
        notes: [...(p.recording ? [t('錄影中')] : []), ...(p.tunneling ? [t('通道使用中')] : []), ...(this.blackout.by === p.id ? [t('黑屏中')] : [])],
      })),
      drawing: this.board.has(),
    });
  }

  private pick(id: string): DisplayPick {
    const b = this.displays.bounds(id);
    const service = this.desk.screen(b);
    return { id, longSide: b ? Math.max(b.width, b.height) : 0, ...(service === null ? {} : { service }), ...(this.fake && b ? { fake: b } : {}) };
  }

  private incomingChat(peer: Peer, text: string, at: number): void {
    this.chat = [...this.chat, { from: 'peer' as const, name: peer.name, text, at }].slice(-MAX_CHAT);
    for (const s of this.sessions.all) if (s.peer !== peer) s.live.sendChat(`${peer.name}：${text}`, at);
    if (!env.e2e) notify(peer.name, text.slice(0, 200), true);
    this.changed();
  }

  // ------------------------------------------------------------ UI actions

  /** Without an id: everyone. */
  disconnect(id?: string): void {
    if (id === undefined) this.sessions.manager.closeAll('closed-by-host');
    else this.sessions.manager.close(id, 'closed-by-host');
  }

  setSessionPermission(id: string, key: PermissionKey, on: boolean): void {
    this.sessions.setPermission(id, key, on);
  }

  setSessionRole(id: string, role: string): void {
    const r = this.settings.get('roles').find((x) => x.id === role);
    if (r) this.sessions.setRole(id, r);
  }

  /** The role that this way in leads to. */
  private roleFor(origin: Origin, deviceId?: string, epoch?: number): Role {
    const entries = this.settings.get('entries');
    if (origin === 'one-time' || origin === 'prompt') return this.role(origin === 'prompt' ? entries.prompt : entries.oneTime);
    const device = origin === 'persistent' ? this.auth.trustedDevices.find((d) => d.deviceId === deviceId) : undefined;
    if (device?.role) return this.role(device.role);
    return this.passwordRole(device ? device.by ?? MAIN : epoch === undefined ? MAIN : this.auth.secretAt(epoch));
  }

  private passwordRole(id: string | undefined): Role {
    return this.role(this.settings.passwords.find((p) => p.id === id)?.role || this.settings.get('entries').unattended);
  }

  /** One that is gone gives nothing. */
  private role(id: string): Role {
    return this.settings.get('roles').find((r) => r.id === id) ?? { id: '', name: '', permissions: NOTHING };
  }

  async setRolePermission(id: string, key: PermissionKey, on: boolean): Promise<void> {
    await this.saveRoles(this.settings.get('roles').map((r) => (r.id === id ? { ...r, permissions: { ...r.permissions, [key]: on } } : r)));
  }

  /** Without an id: a new one, with the permissions of the everyday role. */
  async saveRole(id: string | null, rawName: string): Promise<void> {
    const roles = this.settings.get('roles');
    const name = cleanRoleName(rawName);
    if (!name) return;
    if (id !== null) return this.saveRoles(roles.map((r) => (r.id === id && !isBuiltIn(id) ? { ...r, name } : r)));
    if (roles.length < MAX_ROLES) await this.saveRoles([...roles, { id: randomToken(8), name, permissions: { ...roles.find((r) => r.id === STANDARD)!.permissions } }]);
  }

  /** Whoever had it gets the role that can only look. */
  async removeRole(id: string): Promise<void> {
    if (isBuiltIn(id)) return;
    const entries = { ...this.settings.get('entries') };
    for (const k of ENTRIES) if (entries[k] === id) entries[k] = VIEW;
    for (const d of this.auth.trustedDevices) if (d.role === id) this.auth.setRole(d.deviceId, VIEW);
    for (const p of this.settings.passwords) if (p.role === id) await this.settings.savePassword(p.id, { role: VIEW });
    await this.settings.set({ entries });
    await this.saveRoles(this.settings.get('roles').filter((r) => r.id !== id));
  }

  async setEntry(entry: Entry, role: string): Promise<void> {
    if (!this.settings.get('roles').some((r) => r.id === role)) return;
    await this.settings.set({ entries: { ...this.settings.get('entries'), [entry]: role } });
    this.changed();
  }

  /** '': the usual one for the unattended password. */
  setDeviceRole(deviceId: string, role: string): void {
    if (role === '' || this.settings.get('roles').some((r) => r.id === role)) this.auth.setRole(deviceId, role);
  }

  private async saveRoles(roles: Role[]): Promise<void> {
    await this.settings.set({ roles });
    this.changed();
  }

  sendChat(text: string): void {
    if (!this.sessions.all.some((s) => s.peer.connected) || text.trim() === '') return;
    const at = Date.now();
    for (const s of this.sessions.all) s.live.sendChat(text, at);
    this.chat = [...this.chat, { from: 'me' as const, name: '', text: text.slice(0, MAX_CHAT_CHARS), at }].slice(-MAX_CHAT);
    this.changed();
  }

  /** The first one, without a name: what older versions had. */
  async setUnattended(password: string): Promise<string | null> {
    if (password !== '') return this.savePassword(MAIN, '', password, '');
    await this.removePassword(MAIN);
    return null;
  }

  async removePassword(id: string): Promise<void> {
    this.auth.clearUnattended(id);
    await this.settings.removePassword(id);
    this.changed();
  }

  async savePassword(id: string | null, rawName: string, password: string, role: string): Promise<string | null> {
    const { settings } = this;
    const change = { name: cleanRoleName(rawName), role: settings.get('roles').some((r) => r.id === role) ? role : '' };
    const known = settings.passwords.some((p) => p.id === id);
    if (!known && settings.passwordsFull) return t('最多 {n} 組密碼', { n: 10 });
    if (password === '' && !known) return t('請輸入密碼');
    if (password !== '') {
      if ([...password].length < MIN_UNATTENDED_CHARS) return t('密碼至少要 {n} 個字元', { n: MIN_UNATTENDED_CHARS });
      if (isWeakPassword(password)) return t('密碼太容易猜到（PD-211）');
      if (!this.settings.secureStorage) return t('無法安全儲存密碼（PD-823）');
      // The first one that is left free is the one that the sign-in host of older versions knows, too.
      const own = id ?? (settings.passwords.some((p) => p.id === MAIN) ? randomToken(8) : MAIN);
      const key = await this.auth.setUnattended(password, own);
      if (!key) return t('這組密碼已經用過');
      if (!(await settings.savePassword(own, change, key))) {
        this.auth.clearUnattended(own);
        return t('無法儲存密碼（PD-823）');
      }
      // One that could not be read is given up only here, where the window shows it as off.
      if (this.auth.twoFactor.recoveryLeft === null) await settings.saveTwoFactor(null);
    } else await settings.savePassword(id!, change);
    this.changed();
    return null;
  }

  async offerTwoFactor(): Promise<SecretCode> {
    const secret = this.auth.twoFactor.offer();
    return { qr: await qrImage(totpUri(secret, this.hostName)), key: toBase32(secret).replace(/(.{4})(?=.)/g, '$1 ') };
  }

  /** Resolves to the recovery codes, or null when the code is wrong. */
  async confirmTwoFactor(code: string): Promise<string[] | null> {
    const { twoFactor } = this.auth;
    const codes = this.auth.confirmTwoFactor(code);
    if (codes && !(await this.settings.saveTwoFactor(twoFactor.stored))) {
      twoFactor.disable();
      return null;
    }
    this.changed();
    return codes;
  }

  async disableTwoFactor(): Promise<void> {
    this.auth.twoFactor.disable();
    await this.settings.saveTwoFactor(null);
    this.changed();
  }

  async setServer(mode: ServerMode, raw: string, key?: string): Promise<string | null> {
    let serverUrl = this.settings.get('serverUrl');
    if (mode === 'internet') {
      const origin = normalizeServer(raw);
      if (!origin) return t('位址不正確（PD-604）');
      if (!origin.startsWith('https:') && !env.e2e) return t('必須使用 https（PD-605）');
      serverUrl = origin;
      if (key !== undefined && !(await this.settings.saveServerKey(origin, key))) return t('無法安全儲存金鑰（PD-823）');
    }
    await this.settings.set({ mode, serverUrl });
    await this.restart();
    return null;
  }

  revoke(deviceId: string): void {
    this.sessions.manager.revoke(deviceId);
  }

  // --------------------------------------------------------------- network

  private readonly refreshAddresses = (): void => {
    const next = rankAddresses(os.networkInterfaces(), this.profiles);
    if (JSON.stringify(next) === JSON.stringify(this.addresses) && this.profiles.length > 0) return;
    const known = this.addresses.map((a) => a.address).join();
    this.addresses = next;
    this.changed();
    if (known !== next.map((a) => a.address).join()) this.refreshNetwork();
  };

  /** Also called when the window opens: the user may just have changed the network to private. */
  refreshNetwork(): void {
    void powershell(PROFILE_QUERY, 15_000).then((out) => {
      if (!out) return;
      this.profiles = parseProfiles(out);
      this.addresses = rankAddresses(os.networkInterfaces(), this.profiles);
      this.changed();
    });
    void this.refreshHardware();
  }

  private async refreshHardware(attempt = 1): Promise<void> {
    const out = await powershell(WAKE_QUERY, 30_000);
    this.hardware = (out && parseWakeHardware(out)) || this.hardware;
    this.updateWake();
    this.changed();
    if (!this.hardware?.gateway && attempt < GATEWAY_ATTEMPTS) setTimeout(() => void this.refreshHardware(attempt + 1), GATEWAY_RETRY_MS).unref();
  }

  private get wakeRecord(): WakeRecord | null {
    return this.hardware && wakeRecord(this.hardware, this.wakeKey);
  }

  private get wakeInfo(): WakeInfo | null {
    return this.hardware && wakeInfo(this.hardware, broadcasts(os.networkInterfaces()), this.wakeKey);
  }

  /** Clients and the server have to know before this computer falls asleep. */
  private updateWake(): void {
    for (const s of this.sessions.all) s.live.sayWake();
    this.sayLan();
    this.updateStore();
    this.announceAgain();
  }

  private sayLan(): void {
    for (const s of this.sessions.all) s.live.sayLan();
  }

  private get selected(): LanAddress | null {
    const wanted = this.settings.get('adapter');
    return this.addresses.find((a) => a.adapter === wanted) ?? this.addresses[0] ?? null;
  }

  selectAddress(address: string): void {
    const a = this.addresses.find((x) => x.address === address);
    if (a) void this.settings.set({ adapter: a.adapter }).then(() => this.changed());
  }

  /** Where the web client for this computer is. */
  get url(): string | null {
    if (!this.hostId) return null;
    if (this.settings.get('mode') === 'internet') return this.settings.get('serverUrl');
    return this.server && this.selected ? `http://${this.selected.address}:${this.server.port}` : null;
  }

  private async linkImage(): Promise<string | null> {
    if (!this.url || !this.hostId) return null;
    const text = `${this.url}/#id=${this.hostId}&pw=${this.auth.oneTimePassword}`;
    if (this.qr?.text !== text) {
      this.qr = { text, image: await qrImage(text) };
    }
    return this.qr.image;
  }

  /** Where an id typed without a server is looked up. */
  get ownServer(): { origin: string } | { problem: string } {
    const url = this.settings.get('serverUrl');
    if (this.settings.get('mode') === 'internet' && url) return { origin: url };
    return { problem: t('區域網路模式請輸入「ID@IP」（PD-607）') };
  }

  /** Also while it is offline. */
  get id(): string | null {
    return this.hostId ?? this.settings.hostIdAt(this.origin ?? 'lan');
  }

  private get needsSignIn(): boolean {
    return this.unknown && this.account.required && this.account.view.state !== 'in';
  }

  async state(): Promise<Omit<AppState, 'desks' | 'update' | 'book' | 'news' | 'windows' | 'found'>> {
    const { settings, auth } = this;
    const lan = settings.get('mode') === 'lan';
    return {
      hostName: this.hostName,
      version: `${app.getVersion()} (${BUILD})`,
      hostId: this.hostId,
      password: auth.oneTimePassword,
      status: this.status,
      statusDetail: !this.unknown || this.account.open ? this.detail : this.needsSignIn ? t('請先登入（PD-911）') : '',
      addresses: lan ? this.addresses.map((a) => ({ address: a.address, label: `${a.adapter} · ${a.address}`, virtual: a.virtual })) : [],
      selectedAddress: this.selected?.address ?? null,
      link: {
        way: lan ? 'lan' : 'internet', server: this.origin ? new URL(this.origin).host : '', since: this.onlineSince, lan: lan ? this.hostId !== null : this.door.port !== null,
      },
      url: this.url,
      qr: await this.linkImage(),
      firewallHint: lan && this.selected?.category === 'Public',
      // As long as nobody knows how to get in, nothing is asked for.
      needsCode: this.unknown && this.account.open,
      needsSignIn: this.needsSignIn,
      canInvite: this.settings.get('mode') === 'internet' && this.hostId !== null && this.account.open,
      lockedUntil: auth.lockout.lockedUntil,
      sessions: this.sessions.all.map(({ peer: p, video, encoder }) => ({
        id: p.id, name: p.name, device: p.device ?? '', picture: p.picture ?? '', ip: p.ip, origin: p.origin, connected: p.connected, startedAt: p.startedAt, recording: p.recording,
        blackout: this.blackout.by !== p.id ? 'off' : this.blackout.partial ? 'partial' : 'full',
        permissions: { ...p.permissions }, role: p.role, changed: PERMISSION_KEYS.some((k) => p.permissions[k] !== p.base[k]), video, encoder,
        endsAt: this.sessions.limits.endsAt(p.id),
      })),
      chat: this.chat,
      account: this.account.view,
      look: settings.get('look'),
      hardware: { mode: settings.get('hardware'), needsRestart: settings.get('hardware') !== this.hardwareMode, last: this.sessions.lastEncoder },
      service: this.setup.view(),
      log: this.log.list.slice(0, 50),
      trusted: auth.trustedDevices.map(({ deviceId, name, createdAt, lastUsedAt, role }) => ({ deviceId, name, createdAt, lastUsedAt, role: role ?? '' })),
      blocked: this.blocks.view(),
      settings: {
        unattended: auth.hasUnattended,
        passwords: settings.passwords.map((p) => ({ ...p, role: this.passwordRole(p.id).id })),
        passwordsFull: settings.passwordsFull,
        recoveryLeft: auth.twoFactor.recoveryLeft,
        allowPrompt: settings.get('allowPrompt'),
        allowMany: settings.get('allowMany'),
        discoverable: settings.get('discoverable'),
        allowCast: settings.get('allowCast'),
        roles: settings.get('roles').map(shownRole),
        entries: settings.get('entries'),
        developer: settings.get('developer'),
        openAtLogin: app.isPackaged && app.getLoginItemSettings(loginItem()).openAtLogin,
        openAtLoginAvailable: app.isPackaged,
        mode: settings.get('mode'),
        serverUrl: settings.get('serverUrl'),
        serverKey: settings.hasServerKey(settings.get('serverUrl')),
        autoUpdate: settings.get('autoUpdate'),
        newsFolded: settings.get('newsFolded'),
        welcomed: settings.get('welcomed'),
        toured: settings.get('toured'),
        wake: this.hardware?.adapters.map(({ name, armed }) => ({ name, armed })) ?? null,
        secureStorage: settings.secureStorage,
      },
    };
  }

  copyText(what: 'id' | 'password' | 'link'): string {
    if (what === 'id') return this.hostId ? formatHostId(this.hostId) : '';
    return what === 'password' ? this.auth.oneTimePassword : this.url ?? '';
  }

  async stop(): Promise<void> {
    if (this.pollTimer) clearInterval(this.pollTimer);
    const active = this.sessions.all.length > 0;
    this.blackout.end();
    this.prints.stop();
    this.sessions.manager.shutdown();
    this.pointer.use(false);
    if (active) await pause(GOODBYE_MS);
    this.signaling?.stop();
    this.desk.stop();
    await Promise.race([this.door.set(null), pause(1500)]);
    await Promise.race([this.server?.close().catch(() => {}), pause(1500)]);
    this.uploads.close();
    this.log.flush();
    await this.settings.save();
    this.sessions.rtc.destroy();
  }
}

/** Prints what would become black. */
const dryScreens: Screens = {
  show: async (names) => print(`PRIVACY ${JSON.stringify({ on: true, names })}`),
  hide: () => print(`PRIVACY ${JSON.stringify({ on: false })}`),
  strength: null,
  on: () => dryScreens as never,
};

export async function qrImage(text: string): Promise<string> {
  const svg = await QRCode.toString(text, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

/** The portable build runs from a temp folder; Windows must start the original file instead. */
export const loginItem = () => ({ path: process.env.PORTABLE_EXECUTABLE_FILE ?? process.execPath, args: ['--hidden'] });

export function runSystem(action: Exclude<SystemAction, 'sas'>): Promise<boolean> {
  if (env.dryInput) {
    print(`SYSTEM ${JSON.stringify({ action })}`);
    return Promise.resolve(true);
  }
  const { file, args } = SYSTEM_COMMANDS[action];
  return new Promise((resolve) => {
    // Sleep returns only after waking up, so success means "started", not "finished".
    const child = execFile(file, [...args], { windowsHide: true }, (err) => resolve(!err));
    child.once('spawn', () => setTimeout(() => resolve(true), 5000));
  });
}

export const recordingDir = (): string => path.join(env.userData ? path.join(env.userData, 'Videos') : app.getPath('videos'), 'JRYDesk');

export function uploadDir(): string {
  // Tests get an isolated data folder and must not write to the user's Downloads.
  return path.join(env.userData ? path.join(env.userData, 'Downloads') : app.getPath('downloads'), 'JRYDesk');
}

const within = <T>(p: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);

async function fileRoots(): Promise<FileEntry[]> {
  const folders = ([
    [t('桌面'), 'desktop'], [t('下載'), 'downloads'], [t('文件'), 'documents'], [t('圖片'), 'pictures'], [t('影片'), 'videos'], [t('音樂'), 'music'],
  ] as const).map(async ([name, id]): Promise<FileEntry | null> => {
    const dir = app.getPath(id);
    const s = await within(fs.promises.stat(dir), 1500);
    return s?.isDirectory() ? { name, path: dir, kind: 'dir', size: 0, modified: Math.max(0, Math.round(s.mtimeMs)) } : null;
  });
  const drives = Array.from({ length: 26 }, async (_, i): Promise<FileEntry | null> => {
    const root = `${String.fromCharCode(65 + i)}:\\`;
    // A disconnected network drive can block for a long time.
    const s = await within(fs.promises.statfs(root), 1500);
    return s ? { name: root.slice(0, 2), path: root, kind: 'drive', size: s.blocks * s.bsize, modified: 0 } : null;
  });
  return (await Promise.all([...folders, ...drives])).filter((x) => x !== null);
}

export const isPermission = (v: unknown): v is PermissionKey => PERMISSION_KEYS.includes(v as PermissionKey);
