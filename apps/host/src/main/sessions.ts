import { powerSaveBlocker } from 'electron';
import { t } from '@jrydesk/i18n';
import { GUEST_DAY_MS, PERMISSION_KEYS, planLimit, type HostPlan, type IceCandidate, type PermissionKey, type SessionLevel, type SessionNote } from '@jrydesk/protocol';
import type { DisplayPick, EncoderView, RtcEvent } from '../shared/ipc.ts';
import { levelOf, type Role } from '../shared/roles.ts';
import type { HostAuth } from './auth.ts';
import { encoderView } from './encoder.ts';
import { Detours, SILENT_MS } from './detour.ts';
import { env } from './env.ts';
import { Gateway, candidateOf, type Way } from './gateway.ts';
import { isLanSession } from './lan-door.ts';
import { LiveSession, type LiveDeps } from './live-session.ts';
import { RtcBridge } from './rtc-bridge.ts';
import { SessionManager, type CloseCause, type ManagerDeps, type Peer } from './session-manager.ts';
import { SessionLimits, type GuestTime } from './session-limit.ts';
import type { SignalingClient } from './signaling-client.ts';

/** A session with everything that belongs to it alone. */
export interface Seat {
  peer: Peer;
  live: LiveSession;
  dropTimer: NodeJS.Timeout | null;
  video: string;
  /** null until the first picture has been sent. */
  encoder: EncoderView | null;
  /** Milliseconds there and back, once a second. */
  ways: number[];
  /** The first seconds, one by one: width, frames, kbps sent, kbps possible, ms there and back. For the log. */
  begun: string[];
  /** Nothing has come from the client for so long. */
  silentMs: number;
  /** The last thing it did was to let go of everything, as an app does that goes to the background. */
  away: boolean;
  route: string;
  /** Captures that showed nothing. */
  blank: number;
  /** What the owner of the server took away. */
  held: Set<PermissionKey>;
}

/** What a session gets from the program around it; the rest is the same for the app and the sign-in host. */
export type SeatDeps = Omit<LiveDeps, 'auth' | 'hostName' | 'send' | 'video' | 'bye' | 'changed' | 'limit' | 'badge'>;

export interface SessionsDeps extends Pick<ManagerDeps, 'refused' | 'blocks' | 'hostId' | 'roleFor' | 'role' | 'allowPrompt' | 'allowMany' | 'ask'> {
  auth: HostAuth;
  hostName: string;
  /** The way that this session came in. */
  signaling(id: string): Pick<SignalingClient, 'relay' | 'endSession'> | null;
  live(peer: Peer): SeatDeps;
  /** What the server says about this computer; null without one. */
  plan(): HostPlan | null;
  /** Time without an account that was used up, see SessionLimits. */
  guest: GuestTime;
  /** Which devices the direct way does not last for. */
  detours?: Detours;
  pick(display: string): DisplayPick;
  /** Someone came, left, or may do something else now. */
  people(): void;
  /** Someone looks at another display. */
  looks(): void;
  /** Messages arrive from now on. */
  entered(live: LiveSession): void;
  /** It showed a genuine badge: the server may know whose device it is. */
  badged?(peer: Peer, badge: string): void;
  left(peer: Peer): void;
  /** Something that only the window shows. */
  changed(): void;
  /** For support. */
  note?(session: string, text: string): void;
}

/** So many seconds of each connection are in the log one by one. */
const BEGIN_S = 40;
/** Chrome often recovers from `disconnected` by itself; if not, it reports `failed` later. */
const DISCONNECTED_MS = 12_000;
const RECAPTURE_MS = 1500;

/** Everyone who is connected, and the hidden window that carries them. The same for the app and the sign-in host. */
export class Sessions {
  readonly manager: SessionManager;
  readonly rtc = new RtcBridge();
  readonly limits: SessionLimits;
  lastEncoder: EncoderView | null = null;
  /** Names of the graphics cards, once they are known. */
  cards: string[] = [];
  private readonly seats = new Map<string, Seat>();
  private awake: number | null = null;
  /** Not in tests: the router is a real one. */
  private readonly gateway = env.e2e || env.fakeScreen || env.dryInput ? null : new Gateway((text) => console.warn(text));
  private readonly ways = new Map<string, Way[]>();
  private readonly opening = new Map<string, Promise<unknown>>();
  /** What the owner of the server left to a device. It holds when the device comes back by itself after a broken link. */
  private readonly levels = new Map<string, SessionLevel>();

  constructor(private readonly d: SessionsDeps) {
    const { auth, hostName, hostId, roleFor, role, allowPrompt, allowMany, ask, refused, blocks } = d;
    this.manager = new SessionManager({
      auth, hostName, hostId, roleFor, role, allowPrompt, allowMany, ask, ...(refused ? { refused } : {}), ...(blocks ? { blocks } : {}),
      relay: (id, m) => {
        d.signaling(id)?.relay(id, m);
        if (m.t === 'auth-fail') d.changed();
      },
      end: (id, reason) => d.signaling(id)?.endSession(id, reason),
      rtc: {
        start: (p) => {
          const live = this.seats.get(p.id)?.live;
          if (live) this.rtc.start({ c: 'start', session: p.id, iceServers: p.iceServers, quality: live.quality, display: d.pick(live.displayId), tunnel: live.has('tunnel') });
        },
        answer: (id, sdp) => this.rtc.command({ c: 'answer', session: id, sdp }),
        ice: (id, candidate) => this.rtc.command({ c: 'ice', session: id, candidate }),
      },
      detour: (device, ip) => d.detours?.wanted(device, ip) ?? false,
      opened: (p) => this.opened(p),
      closed: (p, cause) => this.closed(p, cause),
    });
    this.limits = new SessionLimits({
      plan: () => d.plan(),
      limit: (plan) => (planLimit(plan) === null ? null : env.sessionMs ?? planLimit(plan)),
      guest: d.guest, guestMs: env.sessionMs ?? GUEST_DAY_MS,
      over: (id, why) => this.manager.close(id, why),
      changed: (id) => this.live(id)?.sayLimit(),
    });
    this.rtc.onEvent = (e) => this.onRtc(e);
  }

  get all(): Seat[] {
    return [...this.seats.values()];
  }

  live(id: string): LiveSession | undefined {
    return this.seats.get(id)?.live;
  }

  /** Displays that someone is looking at. */
  get watched(): string[] {
    return [...new Set(this.all.map((s) => s.live.displayId))];
  }

  private opened(peer: Peer): void {
    if (!isLanSession(peer.id)) void this.gateway?.ready();
    this.limits.came(peer);
    const live = new LiveSession(peer, {
      ...this.d.live(peer),
      auth: this.d.auth,
      hostName: this.d.hostName,
      send: (channel, data) => this.rtc.send(peer.id, channel, data),
      video: {
        quality: (quality) => this.rtc.command({ c: 'quality', session: peer.id, quality }),
        behind: (fps) => this.rtc.command({ c: 'behind', session: peer.id, fps }),
        display: (id) => {
          this.d.looks();
          this.rtc.command({ c: 'display', session: peer.id, display: this.d.pick(id) });
        },
        audio: (enabled) => this.rtc.command({ c: 'audio', session: peer.id, enabled }),
      },
      limit: () => this.limits.leftMs(peer.id),
      badge: (badge) => void (this.limits.badge(peer.id, badge) && this.d.badged?.(peer, badge)),
      bye: () => this.manager.close(peer.id, 'client-left'),
      changed: () => this.peopleChanged(),
    });
    this.seats.set(peer.id, { peer, live, dropTimer: null, video: '', encoder: null, ways: [], begun: [], silentMs: 0, away: false, route: '', blank: 0, held: new Set() });
    this.awake ??= powerSaveBlocker.start('prevent-display-sleep');
    const level = this.levels.get(peer.deviceId);
    if (level) this.hold(peer.id, level);
    this.peopleChanged();
  }

  peopleChanged(): void {
    const people = this.manager.peers.filter((p) => p.connected).map((p) => ({ id: p.id, name: p.name, input: p.permissions.input, recording: p.recording }));
    for (const s of this.seats.values()) s.live.sayPeople(people);
    this.d.people();
  }

  private noteBegin(seat: Seat): void {
    if (seat.begun.length) this.d.note?.(seat.peer.id, `begin ${seat.begun.join(' ')}`);
  }

  private closed(peer: Peer, cause: CloseCause): void {
    const seat = this.seats.get(peer.id);
    this.seats.delete(peer.id);
    // An app in the background is silent as well, and that says nothing about the way.
    const silent = seat !== undefined && peer.connected && !seat.away && seat.silentMs >= SILENT_MS && (cause === 'replaced' || cause === 'link-lost');
    const neverUp = peer.detour === true && cause === 'timeout';
    if ((silent || neverUp) && !isLanSession(peer.id)) this.d.detours?.lost(peer.deviceId, peer.ip, peer.detour === true);
    for (const w of this.ways.get(peer.id) ?? []) w.close();
    this.ways.delete(peer.id);
    this.opening.delete(peer.id);
    this.limits.left(peer, cause);
    if (seat && seat.begun.length < BEGIN_S) this.noteBegin(seat);
    if (seat?.ways.length) {
      const ms = seat.ways.sort((a, b) => a - b);
      this.d.note?.(peer.id, `end ${cause}, ${ms.length} s, there and back ${ms[0]}/${ms[ms.length >> 1]}/${ms.at(-1)} ms, ${seat.video}, ${seat.route}${peer.detour ? ' detour' : ''}${silent ? `, silent ${Math.round(seat.silentMs / 1000)} s` : ''}`);
    }
    if (seat?.dropTimer) clearTimeout(seat.dropTimer);
    seat?.live.end(cause === 'closed-by-host' || cause === 'time-limit' || cause === 'guest-limit' || cause === 'replaced' || cause === 'host-quit' || cause === 'handoff' ? cause : undefined);
    this.rtc.stop(peer.id);
    if (this.seats.size === 0 && this.awake !== null) {
      powerSaveBlocker.stop(this.awake);
      this.awake = null;
    }
    this.d.left(peer);
    this.peopleChanged();
  }

  setPermission(id: string, key: PermissionKey, on: boolean): void {
    const seat = this.seats.get(id);
    seat?.held.delete(key);
    seat?.live.setPermission(key, on);
  }

  /** From the owner of the server. It takes something away, or gives back what it took; never more than this computer gave. */
  setLevel(id: string, level: SessionLevel): void {
    const seat = this.seats.get(id);
    if (!seat) return;
    if (level === 'full') this.levels.delete(seat.peer.deviceId);
    else this.levels.set(seat.peer.deviceId, level);
    this.hold(id, level);
    this.peopleChanged();
  }

  private hold(id: string, level: SessionLevel): void {
    const seat = this.seats.get(id)!;
    const allowed = levelOf(level);
    for (const k of PERMISSION_KEYS) {
      if (!allowed[k] && seat.peer.permissions[k]) seat.held.add(k);
      else if (!allowed[k] || !seat.held.delete(k)) continue;
      seat.live.setPermission(k, allowed[k]);
    }
  }

  /** For a server whose owner wants to see it. */
  notes(isLan: (id: string) => boolean = () => false): SessionNote[] {
    return this.manager.peers.filter((p) => p.connected)
      .map((p) => ({ id: p.id, name: p.name.slice(0, 64), since: p.startedAt, level: this.levels.get(p.deviceId) ?? 'full', ...(isLan(p.id) ? { lan: true as const } : {}) }));
  }

  setRole(id: string, role: Role): void {
    const seat = this.seats.get(id);
    if (!seat) return;
    // Whoever sits at this computer decides.
    seat.held.clear();
    this.levels.delete(seat.peer.deviceId);
    Object.assign(seat.peer, { role: role.id, chosen: true, base: { ...role.permissions } });
    for (const k of PERMISSION_KEYS) seat.live.setPermission(k, role.permissions[k]);
    this.d.changed();
  }

  /** The phone may come in through the router, so that nothing has to go through the relay. */
  private async openWay(id: string, candidate: IceCandidate): Promise<void> {
    const way = await this.gateway?.open(candidate.candidate);
    if (!way) return;
    if (!this.seats.has(id)) return way.close();
    this.ways.set(id, [...(this.ways.get(id) ?? []), way]);
    this.manager.localIce(id, { ...candidate, candidate: candidateOf(way) });
  }

  private onRtc(e: RtcEvent): void {
    if (e.e === 'ready' || e.e === 'sent' || e.e === 'pictured') return;
    if (e.e === 'failed' && e.session === '*') return this.manager.closeAll('error');
    const seat = this.seats.get(e.session);
    if (!seat) return;
    const { peer, live } = seat;
    switch (e.e) {
      case 'offer': return this.manager.localOffer(peer.id, e.sdp);
      case 'ice':
        if (e.candidate) this.manager.localIce(peer.id, e.candidate);
        if (this.gateway && !peer.detour && !isLanSession(peer.id)) {
          // The last word, null, waits until the router has answered.
          const before = this.opening.get(peer.id);
          this.opening.set(peer.id, Promise.all([before, e.candidate && this.openWay(peer.id, e.candidate)]).then(() => {
            if (!e.candidate) this.manager.localIce(peer.id, null);
          }));
        } else if (!e.candidate) this.manager.localIce(peer.id, null);
        return;
      case 'channel':
        live.channel(e.channel, e.open);
        if (e.open && e.channel === 'control') {
          this.manager.linkUp(peer.id);
          this.peopleChanged();
          this.d.entered(live);
        }
        // The phone closed its side, or the whole link is gone.
        if (!e.open) this.manager.close(peer.id, 'link-lost');
        return;
      case 'frame':
        seat.away = e.channel === 'input' && typeof e.data === 'string' && e.data.length < 40 && e.data.includes('"release"');
        return live.frame(e.channel, e.data);
      case 'state': return this.linkState(seat, e.state);
      case 'stats':
        if (env.e2e) process.stdout.write(`E2E_VIDEO ${JSON.stringify(e.stats)}\n`);
        seat.video = `${e.stats.codec} ${e.stats.width}×${e.stats.height} · ${e.stats.fps} fps · ${(e.stats.kbps / 1000).toFixed(1)} Mbps`;
        if (e.stats.rttMs > 0) seat.ways.push(e.stats.rttMs);
        [seat.silentMs, seat.route] = [e.stats.silentMs, e.stats.route];
        if (seat.begun.length < BEGIN_S) {
          seat.begun.push([e.stats.width, e.stats.fps, e.stats.kbps, e.stats.estimateKbps, e.stats.rttMs, ...(e.stats.silentMs >= 2000 ? [`s${Math.round(e.stats.silentMs / 1000)}`] : [])].join('/'));
          if (seat.begun.length === BEGIN_S) this.noteBegin(seat);
        }
        if (e.stats.codec) seat.encoder = this.lastEncoder = encoderView(e.stats, this.cards);
        return this.d.changed();
      case 'capture':
        // The capture dies when the desktop switches (UAC, lock screen) or a monitor goes away.
        if (!e.ok) {
          this.d.note?.(peer.id, `capture ${e.message}`);
          this.rtc.refreshSources();
          setTimeout(() => this.seats.has(peer.id) && live.recapture(), RECAPTURE_MS);
        }
        return;
      case 'sight': {
        const source = this.d.pick(live.displayId).service === undefined ? 'screen' : 'service';
        this.d.note?.(peer.id, `${e.sight} from ${source}, ${seat.video}, ${seat.encoder?.encoder ?? '?'}, ${e.route}`);
        if (e.sight === 'ok') return;
        live.sayFailed(e.sight === 'black' ? t('電腦的畫面是黑的（PD-710）') : t('電腦沒有送出畫面（PD-715）'));
        // Another try helps when the capture began at a bad moment.
        if (seat.blank++ > 0) return;
        this.rtc.refreshSources();
        live.recapture();
        return;
      }
      case 'failed': return this.manager.close(peer.id, 'error');
    }
  }

  private linkState(seat: Seat, state: RTCPeerConnectionState): void {
    if (seat.dropTimer) clearTimeout(seat.dropTimer);
    seat.dropTimer = null;
    if (state === 'failed' || state === 'closed') this.manager.close(seat.peer.id, 'link-lost');
    else if (state === 'disconnected') {
      seat.live.pause();
      seat.dropTimer = setTimeout(() => this.manager.close(seat.peer.id, 'link-lost'), DISCONNECTED_MS);
    }
  }
}
