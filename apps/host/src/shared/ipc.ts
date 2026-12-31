import type { Look } from '@jrydesk/paper';
import type {
  AccountDevice, IceCandidate, IceServer, Me, MouseButton, News, PermissionKey, Permissions, Plan, QualityPreset,
} from '@jrydesk/protocol';
import type { Entry, Role } from './roles.ts';

// ---------------------------------------------------------------- look

/** Every window of ours gets this before its first paint, see renderer/look.ts. */
export interface LookInfo {
  look: Look;
  /** Languages of Windows, the preferred one first. */
  locales: string[];
}
export interface LookApi extends LookInfo {
  /** The text size is the zoom factor of the window. After another language the page is loaded again. */
  onLook(fn: (look: Look) => void): void;
}

// ---------------------------------------------------- main window state

export type ServerMode = 'lan' | 'internet';
/**
 * `replaced`: another copy with the same identity is online; only a manual retry reconnects.
 * `standby`: another user of this PC is at the screen, and their JRYDesk is online.
 */
export type ServerStatus = 'starting' | 'connecting' | 'online' | 'replaced' | 'standby' | 'error';

export interface AddressView { address: string; label: string; virtual: boolean }
/** `role`: only for this device; '' is the usual one. */
export interface BlockedView { id: string; name: string; ip: string; until: number }
export interface TrustedView { deviceId: string; name: string; createdAt: number; lastUsedAt: number; role: string }
export interface ChatItem { from: 'me' | 'peer'; name: string; text: string; at: number }

/** A computer in the address book. */
export interface DeskView {
  /** Unique in the list; made of server and id. */
  key: string;
  hostId: string;
  /** null: the server this app uses itself. */
  server: string | null;
  name: string;
  alias: string;
  favorite: boolean;
  lastAt: number;
  /** Connects without a password. */
  remembered: boolean;
  /** A window that controls it is open. */
  open: boolean;
  /** null: nobody knows, for example without the internet. */
  online: boolean | null;
  /** Another number means another picture; see cover(). */
  cover: number;
}

export type UpdateState = 'off' | 'idle' | 'checking' | 'downloading' | 'ready' | 'manual' | 'error';
/**
 * Synchronisation of the address book. `available`: this PC uses a server on the internet. `account`: it is the book of the
 * account and comes and goes with it, so there is nothing to switch and no code to show.
 */
export interface BookView { available: boolean; on: boolean; account: boolean; busy: boolean; at: number; error: string }

export interface UpdateView {
  state: UpdateState;
  /** The version offered; empty when there is none. */
  version: string;
  notes: string[];
  /** 0..1 while downloading. */
  progress: number;
  checkedAt: number | null;
  detail: string;
  /** Offer this version in the middle of the window, with "later". True for each version only once; installUpdate() or updateLater() ends it. */
  ask: boolean;
  /** The server asks for the newest version: no "later". */
  forced: boolean;
}

// ------------------------------------------------------------- account

/** What the badge and the key of the address book are good for is nothing that a page needs. */
export type MeView = Omit<Me, 'badge' | 'book'>;
export interface AccountView {
  /**
   * `off`: there is nothing to sign in to: no server on the internet in use, or one without accounts.
   * `out`: not signed in. `me` is there all the same when a licence code is active on this PC.
   * `signing`: the browser is open and may be waited for up to five minutes; cancelSignIn() ends it.
   * `in`: `me.account` is set. Also without the internet, as it was last.
   */
  state: 'off' | 'out' | 'signing' | 'in';
  /** They signed in just now and have not been back at the window since; arrived() ends it, and so do two minutes. */
  fresh: boolean;
  /** Google is set up on the server. Without it only licence codes work. null: not known yet. */
  signIn: boolean | null;
  /** On this server connections of the free plan end after a while. */
  limits: boolean;
  me: MeView | null;
  /** What went wrong last, as one sentence with its code; '' when nothing did. */
  error: string;
  /** Something is on its way to the server. */
  busy: boolean;
  /** On the way to deleting the account: `asking` waits for the browser, `sure` knows that it is the same person. */
  erase: 'no' | 'asking' | 'sure';
}

/** Of a request that needs the server. */
export type Answer<T> = { ok: true; value: T } | { ok: false; error: string };

/** How this computer is reached. AppState.status says whether it is. */
export interface LinkView {
  way: ServerMode;
  /** Host name of the server on the internet; '' when this PC is its own. */
  server: string;
  /** Online without a break since then; null while it is not. */
  since: number | null;
  /** Also reached directly from its own network, without the server. */
  lan: boolean;
}

/** `device`: as Windows calls it, when it is known. */
export interface EncoderView { encoder: 'hardware' | 'software'; codec: string; device?: string }
export interface HardwareView {
  /** `auto`: the graphics card encodes and decodes, and the processor does it when that fails or is too slow. */
  mode: HardwareMode;
  /** The mode was changed after the program started; see MainApi.restart(). */
  needsRestart: boolean;
  /** Of the last connection; null when there was none yet. */
  last: EncoderView | null;
}
export type HardwareMode = 'auto' | 'off';

/** The system service and the printer. */
export interface ServiceView {
  /** The portable build cannot install them. */
  available: boolean;
  service: boolean;
  printer: boolean;
  running: boolean;
  /** The service is older than this app. */
  outdated: boolean;
  busy: 'service' | 'printer' | null;
  problem: { of: 'service' | 'printer'; text: string } | null;
}


export interface SessionView {
  id: string;
  name: string;
  /** What the device calls itself, when `name` comes from the account; else ''. */
  device: string;
  /** data: URL or ''. */
  picture: string;
  ip: string;
  origin: 'one-time' | 'unattended' | 'persistent' | 'prompt';
  connected: boolean;
  startedAt: number;
  recording: boolean;
  /** partial: some windows are above the black, because there is no system service. */
  blackout: 'off' | 'full' | 'partial';
  permissions: Permissions;
  role: string;
  /** Something was switched since the role was given. */
  changed: boolean;
  video: string;
  /** What makes the pictures; null until the first one. */
  encoder: EncoderView | null;
  /** The free plan ends it then; null: never. */
  endsAt: number | null;
}

export interface AppState {
  hostName: string;
  version: string;
  hostId: string | null;
  password: string;
  status: ServerStatus;
  statusDetail: string;
  addresses: AddressView[];
  selectedAddress: string | null;
  link: LinkView;
  /** Address of the web client for this computer. Shown as text; never contains the password. */
  url: string | null;
  qr: string | null;
  firewallHint: boolean;
  /** The server does not know this computer yet and wants a join code. */
  needsCode: boolean;
  /** The server wants somebody to sign in on this computer, or a licence. */
  needsSignIn: boolean;
  /** Computers join this server with a code. Where people sign in, nobody needs one. */
  canInvite: boolean;
  lockedUntil: number | null;
  sessions: SessionView[];
  chat: ChatItem[];
  account: AccountView;
  /** Of the server, the newest first. */
  news: News[];
  look: Look;
  hardware: HardwareView;
  service: ServiceView;
  trusted: TrustedView[];
  /** Newest first. */
  blocked: BlockedView[];
  /** Newest first. */
  log: readonly AccessEntry[];
  desks: DeskView[];
  /** Windows that control others. `hostId` '': nobody has chosen a computer there yet. */
  windows: { key: string; name: string; hostId: string }[];
  /** Devices on this network. */
  found: { hostId: string; name: string; system: 'windows' | 'android' }[];
  update: UpdateView;
  book: BookView;
  settings: {
    unattended: boolean;
    passwords: PasswordView[];
    passwordsFull: boolean;
    /** Two-step verification: how many recovery codes are left, or null when it is off. */
    recoveryLeft: number | null;
    allowPrompt: boolean;
    allowMany: boolean;
    discoverable: boolean;
    /** Phones on the network may show their screen here. */
    allowCast: boolean;
    roles: Role[];
    entries: Record<Entry, string>;
    /** The hidden settings are shown. */
    developer: boolean;
    openAtLogin: boolean;
    openAtLoginAvailable: boolean;
    mode: ServerMode;
    serverUrl: string;
    /** A key for the server is stored; it is never shown again. */
    serverKey: boolean;
    autoUpdate: boolean;
    newsFolded: boolean;
    /** What a membership brings has been shown; setWelcomed() says so. */
    welcomed: boolean;
    /** The tour of the window was seen or left; setToured() says so. */
    toured: boolean;
    /** Network cards and whether Windows lets them wake the PC; null until that is known. */
    wake: { name: string; armed: boolean }[] | null;
    secureStorage: boolean;
  };
}

/** The way in, or that there was none. */
/** An unattended password. Itself it is never shown again. */
export interface PasswordView { id: string; name: string; role: string; createdAt: number; lastUsedAt: number }

export type AccessWay = 'one-time' | 'unattended' | 'persistent' | 'prompt' | 'refused';
/** `until`: null while still here. `count`: attempts of this address. */
export interface AccessEntry { at: number; until: number | null; name: string; ip: string; way: AccessWay; count: number }

/** A secret for another device: `key` is for one that cannot scan. */
export interface SecretCode { qr: string; key: string }

/** What the main window may ask for. Arguments are checked again in the main process. */
export interface MainApi {
  getState(): Promise<AppState>;
  onState(fn: (s: AppState) => void): void;
  /** Something elsewhere in the program leads to this part of the window. */
  onGoto(fn: (where: 'account') => void): void;
  copy(what: 'id' | 'password' | 'link'): Promise<void>;
  rotatePassword(): Promise<void>;
  reconnect(): Promise<void>;
  selectAddress(address: string): Promise<void>;
  setSessionPermission(session: string, key: PermissionKey, on: boolean): Promise<void>;
  setSessionRole(session: string, role: string): Promise<void>;
  setRolePermission(role: string, key: PermissionKey, on: boolean): Promise<void>;
  /** null: a new one. */
  saveRole(role: string | null, name: string): Promise<void>;
  removeRole(role: string): Promise<void>;
  setEntry(entry: Entry, role: string): Promise<void>;
  setDeviceRole(deviceId: string, role: string): Promise<void>;
  setDeveloper(on: boolean): Promise<void>;
  /** Without an id: everyone. */
  disconnect(session?: string): Promise<void>;
  sendChat(text: string): Promise<void>;
  /** Empty removes it. Resolves to an error message or null. */
  setUnattended(password: string): Promise<string | null>;
  /** `id` null: a new one. `password` '': it stays. Resolves to what went wrong. */
  savePassword(id: string | null, name: string, password: string, role: string): Promise<string | null>;
  removePassword(id: string): Promise<void>;
  offerTwoFactor(): Promise<SecretCode>;
  /** Resolves to the recovery codes, or null when the code is wrong. */
  confirmTwoFactor(code: string): Promise<string[] | null>;
  disableTwoFactor(): Promise<void>;
  setAllowPrompt(on: boolean): Promise<void>;
  setAllowMany(on: boolean): Promise<void>;
  setOpenAtLogin(on: boolean): Promise<void>;
  /** key: undefined keeps the stored one, '' removes it. */
  setServer(mode: ServerMode, url: string, key?: string): Promise<string | null>;
  /** A code with which one more computer can use the server, or null. */
  invite(): Promise<{ code: string; expiresAt: number } | null>;
  /** Resolves to an error message or null. */
  join(code: string): Promise<string | null>;
  /** What was typed into the address bar. Resolves to an error message or null. */
  openDesk(address: string): Promise<string | null>;
  openKnownDesk(key: string): Promise<string | null>;
  openDesks(keys: string[]): Promise<string | null>;
  /** One of AppState.found. */
  openFound(hostId: string): Promise<string | null>;
  /** An empty window, in which a computer is chosen. */
  openWindow(): Promise<string | null>;
  focusWindow(key: string): Promise<void>;
  closeWindow(key: string): Promise<void>;
  setDiscoverable(on: boolean): Promise<void>;
  setAllowCast(on: boolean): Promise<void>;
  /** Desktop background of a computer in the list, or of this one, as data: URL. */
  cover(key: string | null): Promise<string | null>;
  editDesk(key: string, patch: { alias?: string; favorite?: boolean }): Promise<void>;
  forgetDesk(key: string): Promise<void>;
  removeDesk(key: string): Promise<void>;
  /** These three resolve to an error message or null. */
  createBook(): Promise<string | null>;
  joinBook(code: string): Promise<string | null>;
  eraseBook(): Promise<string | null>;
  stopBook(): Promise<void>;
  /** What another device needs to join. */
  bookCode(): Promise<SecretCode | null>;
  checkUpdate(): Promise<void>;
  installUpdate(): Promise<void>;
  /** The offered version was seen and is not wanted now. */
  updateLater(): Promise<void>;
  setAutoUpdate(on: boolean): Promise<void>;
  revoke(deviceId: string): Promise<void>;
  unblock(id: string): Promise<void>;
  /** Forget who was here. */
  clearLog(): Promise<void>;
  unlock(): Promise<void>;
  /** Both ask Windows for administrator rights. */
  setService(on: boolean): Promise<void>;
  setPrinter(on: boolean): Promise<void>;

  /** Whatever is missing keeps its value. All windows follow at once. */
  setLook(patch: Partial<Look>): Promise<void>;
  setHardware(mode: HardwareMode): Promise<void>;
  /** Starts the program again; connections end. */
  restart(): Promise<void>;

  // Account. Those with a string resolve to an error message or null, and AccountView shows the result.

  /** Opens the browser. Resolves when people came back from there, or gave up: then without an error. */
  signIn(): Promise<string | null>;
  cancelSignIn(): Promise<void>;
  /** Is this window what people look at, in front of all other programs? */
  inFront(): Promise<boolean>;
  arrived(): Promise<void>;
  /** A licence code stays active. */
  signOut(): Promise<string | null>;
  /** The account with everything that the server has of it. */
  /** The same way through the browser as signIn(), once more. */
  confirmAccount(): Promise<string | null>;
  deleteAccount(email: string): Promise<string | null>;
  /** Of AccountView.erase. */
  keepAccount(): Promise<void>;
  /** This and the other devices of the account. */
  accountDevices(): Promise<Answer<AccountDevice[]>>;
  /** Signs that device out. */
  removeAccountDevice(id: string): Promise<string | null>;
  activateLicence(code: string): Promise<string | null>;
  removeLicence(): Promise<string | null>;
  /** Asks the server for the newest state, for example when the page of the account opens. */
  refreshAccount(): Promise<void>;
  /** Its link, in the browser. */
  openNews(id: string): Promise<void>;
  openWebsite(): Promise<void>;
  /** As data:, or null. */
  newsPicture(image: string): Promise<string | null>;
  setNewsFolded(on: boolean): Promise<void>;
  setToured(): Promise<void>;
  setWelcomed(): Promise<void>;
}

export const MAIN_INVOKE = [
  'getState', 'copy', 'rotatePassword', 'reconnect', 'selectAddress', 'setSessionPermission', 'setSessionRole', 'setRolePermission', 'saveRole', 'removeRole', 'setEntry', 'setDeviceRole', 'setDeveloper',
  'disconnect', 'sendChat', 'setUnattended', 'savePassword', 'removePassword', 'offerTwoFactor', 'confirmTwoFactor', 'disableTwoFactor', 'setAllowPrompt', 'setAllowMany', 'setOpenAtLogin', 'setServer', 'revoke', 'unblock', 'clearLog', 'unlock',
  'openDesk', 'openKnownDesk', 'openDesks', 'openFound', 'openWindow', 'focusWindow', 'closeWindow', 'setDiscoverable', 'setAllowCast', 'cover', 'editDesk', 'forgetDesk', 'removeDesk', 'createBook', 'joinBook', 'eraseBook', 'stopBook', 'bookCode', 'checkUpdate', 'installUpdate', 'setAutoUpdate',
  'setService', 'setPrinter', 'invite', 'join', 'updateLater', 'setLook', 'setHardware', 'restart',
  'signIn', 'cancelSignIn', 'inFront', 'arrived', 'signOut', 'confirmAccount', 'deleteAccount', 'keepAccount', 'accountDevices', 'removeAccountDevice', 'activateLicence', 'removeLicence', 'refreshAccount', 'openNews', 'openWebsite', 'newsPicture', 'setNewsFolded', 'setToured', 'setWelcomed',
] as const satisfies readonly Exclude<keyof MainApi, 'onState' | 'onGoto'>[];

// ------------------------------------------------------- small windows

/** `code`: a phone wants to show its screen here, and shows these digits, too. There are no roles then. */
export const FOREVER = Number.MAX_SAFE_INTEGER;
export const BLOCK_MS: readonly number[] = [600_000, 3_600_000, 86_400_000, FOREVER];
export interface PromptInfo { name: string; ip: string; seconds: number; code?: string; roles: { id: string; name: string; permissions: Permissions }[]; role: string }
export interface PromptApi {
  info(): Promise<PromptInfo | null>;
  /** The role to give, or null for no. `blockMs`: one of BLOCK_MS, no questions from there for so long. */
  answer(role: string | null, blockMs?: number): void;
}

export interface CastApi {
  ready(): void;
  /** How many pictures have been shown so far: the phone sends no more than the PC keeps up with. */
  shown(count: number): void;
  /** A whole picture is needed. */
  key(): void;
  size(width: number, height: number): void;
  full(on?: boolean): void;
  top(on: boolean): void;
  stop(): void;
  onConfig(fn: (c: { width: number; height: number; turn: number; sound: { rate: number; channels: number } | null; live?: boolean; only?: 'sound'; name?: string }) => void): void;
  onVideo(fn: (data: Uint8Array) => void): void;
  onSound(fn: (data: Uint8Array) => void): void;
}

/** `notes`: what this person is doing beyond watching and controlling, such as recording. */
export interface IndicatorPerson { id: string; name: string; startedAt: number; notes: string[] }
/** `drawing`: there are strokes on the screen. */
export interface IndicatorInfo { people: IndicatorPerson[]; drawing: boolean }
export interface IndicatorApi {
  info(): Promise<IndicatorInfo>;
  onInfo(fn: (info: IndicatorInfo) => void): void;
  /** Without an id: everyone. */
  disconnect(session?: string): void;
  clearDrawing(): void;
}

// ---------------------------------------------------------- whiteboard

/** `person` is the id of a session. A stroke goes on while its last one is open and has the same id. */
export type InkCommand =
  | { c: 'stroke'; person: string; name: string; id: number; color: string; width: number; points: number[]; end: boolean }
  /** The last stroke of this person. */
  | { c: 'undo'; person: string }
  /** null: everyone's. */
  | { c: 'clear'; person: string | null };

export interface DrawApi {
  onInk(fn: (c: InkCommand) => void): void;
  ready(): void;
}

// ---------------------------------------------------------- RTC window

export type ChannelName = 'input' | 'control' | 'file' | 'tunnel';

/** What to capture; `longSide` in physical pixels. */
export interface DisplayPick {
  id: string;
  longSide: number;
  /** Screen of the system service, whose pictures take the place of the display. */
  service?: number;
  /** Draw a made-up display with this place on the desktop instead. */
  fake?: { x: number; y: number; width: number; height: number };
}

/** The desktop of JRYDESK_FAKE_SCREEN, in pixels across both displays. */
export interface FakeState {
  cursor: { x: number; y: number };
  buttons: MouseButton[];
  marks: { x: number; y: number; b: MouseButton }[];
  text: string;
  scroll: number;
  /** The animation is stopped, so that nothing on the screen moves. */
  paused: boolean;
  /** Its button. */
  pause: { x: number; y: number; width: number; height: number };
  own: { x: number; y: number; width: number; height: number };
}

export type RtcCommand =
  | { c: 'start'; session: string; iceServers: IceServer[]; quality: QualityPreset; display: DisplayPick; tunnel: boolean }
  | { c: 'answer'; session: string; sdp: string }
  | { c: 'ice'; session: string; candidate: IceCandidate | null }
  | { c: 'quality'; session: string; quality: QualityPreset }
  | { c: 'behind'; session: string; fps: number }
  | { c: 'audio'; session: string; enabled: boolean }
  | { c: 'display'; session: string; display: DisplayPick }
  | { c: 'send'; session: string; channel: ChannelName; data: string | Uint8Array; seq: number }
  | { c: 'fake'; state: FakeState }
  /** Strokes on a made-up display. */
  | { c: 'ink'; display: string; ink: InkCommand }
  /** NV12 of a screen of the system service; answered with `pictured`. */
  | { c: 'picture'; screen: number; width: number; height: number; data: Uint8Array<ArrayBuffer> }
  | { c: 'forget-pictures' }
  | { c: 'stop'; session: string };

/** `encoder`: as Chromium calls it; `hardware`: it belongs to the graphics card. */
export interface RtcStats { codec: string; encoder: string; hardware: boolean; width: number; height: number; fps: number; kbps: number; targetKbps: number; estimateKbps: number; limitedBy: string; rttMs: number; sendMs: number; loss: number; qp: number | null; silentMs: number; route: string }

export type RtcEvent =
  | { e: 'ready' }
  | { e: 'offer'; session: string; sdp: string }
  | { e: 'ice'; session: string; candidate: IceCandidate | null }
  | { e: 'state'; session: string; state: RTCPeerConnectionState }
  | { e: 'channel'; session: string; channel: ChannelName; open: boolean }
  | { e: 'frame'; session: string; channel: ChannelName; data: string | ArrayBuffer }
  | { e: 'sent'; session: string; seq: number }
  | { e: 'stats'; session: string; stats: RtcStats }
  | { e: 'capture'; session: string; ok: boolean; message: string }
  /** Whether a capture shows anything, and the kinds of the two ends of the link. */
  | { e: 'sight'; session: string; sight: 'ok' | 'black' | 'none'; route: string }
  | { e: 'failed'; session: string; message: string }
  | { e: 'pictured'; screen: number };

export interface RtcApi {
  onCommand(fn: (c: RtcCommand) => void): void;
  /** Says what the next getDisplayMedia() is for. */
  pick(display: string): Promise<void>;
  emit(e: RtcEvent): void;
}
