import { powerMonitor } from 'electron';
import type { DeskPlace } from '@jrydesk/protocol';
import type { Rect } from './input/coords.ts';
import type { ServiceLink } from './service/service-link.ts';

/** Without a service nobody tells when a permission prompt appears. */
const POLL_MS = 500;
/** Electron needs a moment to capture the desktop again; meanwhile the pictures of the service go on. */
const LINGER_MS = 5000;

const same = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** What Windows shows, and the pictures of the service while that is not the desktop of the user. */
export class SecureDesk {
  /** The pictures come from somewhere else now, or the clients have to hear something new. */
  onChange: (moved: boolean) => void = () => {};
  private locked = false;
  private poll: NodeJS.Timeout | null = null;
  private linger: NodeJS.Timeout | null = null;
  private last = '';
  private wanted = '';

  constructor(
    private readonly link: ServiceLink,
    private readonly d: {
      /** Another desktop than the one of the user has the screen: lock screen, permission prompt. */
      hidden(): boolean;
      /** Displays that someone is looking at. */
      watched(): Rect[];
      /** No pictures come any more. */
      idle(): void;
    },
  ) {
    link.on('state', () => this.check());
    link.on('mode', () => this.check());
    powerMonitor.on('lock-screen', () => this.lock(true));
    powerMonitor.on('unlock-screen', () => this.lock(false));
  }

  private lock(on: boolean): void {
    this.locked = on;
    this.check();
  }

  /** The service shows and operates every desktop. */
  get helped(): boolean {
    return this.link.mode === 'active' && this.link.state?.agent === true;
  }

  get place(): { where: DeskPlace; service: boolean } {
    const { state } = this.link;
    if (this.link.mode === 'active' && state) return { where: state.where, service: state.agent };
    return { where: this.locked ? 'lock' : this.d.hidden() ? 'secure' : 'user', service: false };
  }

  /** Screen of the service that takes the place of this display; null while Electron can capture it. */
  screen(display: Rect | null): number | null {
    const { where, service } = this.place;
    const screens = this.link.state?.screens ?? [];
    if (where === 'user' || !service || screens.length === 0) return null;
    return ((display && screens.find((s) => same(s, display))) ?? screens.find((s) => s.primary) ?? screens[0]!).id;
  }

  /** Also called when someone comes, leaves or looks at another display. */
  watch(): void {
    const displays = this.d.watched();
    if (displays.length > 0) this.poll ??= setInterval(() => this.link.mode === 'active' || this.check(), POLL_MS);
    else if (this.poll) {
      clearInterval(this.poll);
      this.poll = null;
    }
    const screens = [...new Set(displays.map((d) => this.screen(d)).filter((id) => id !== null))].sort((a, b) => a - b);
    if (screens.length > 0 || displays.length === 0) return this.want(screens);
    if (this.wanted) this.linger ??= setTimeout(() => this.want([]), LINGER_MS);
  }

  private want(screens: number[]): void {
    if (this.linger) clearTimeout(this.linger);
    this.linger = null;
    const key = screens.join();
    if (key === this.wanted) return;
    this.wanted = key;
    this.link.watch(screens.length > 0, screens);
    if (screens.length === 0) this.d.idle();
  }

  private check(): void {
    const { where, service } = this.place;
    const source = where !== 'user' && service ? this.link.state!.screens.map((s) => [s.id, s.x, s.y, s.width, s.height].join()).join(';') : '';
    const key = JSON.stringify([where, service, source]);
    if (key === this.last) return;
    const moved = source !== (this.last ? (JSON.parse(this.last) as string[])[2] : '');
    this.last = key;
    this.watch();
    this.onChange(moved);
  }

  stop(): void {
    if (this.poll) clearInterval(this.poll);
    if (this.linger) clearTimeout(this.linger);
    this.link.stop();
  }
}
