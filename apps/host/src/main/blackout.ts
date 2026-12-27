import { t } from '@jrydesk/i18n';
import { PrivacyError, type PrivacyScreen } from './service/privacy-screen.ts';
import type { PrivacyRefusal } from './service/protocol.ts';

const REFUSED: Record<PrivacyRefusal, () => string> = {
  unsupported: () => t('那台電腦不支援黑屏（PD-711）'),
  capture: () => t('無法開啟黑屏（PD-712）'),
  input: () => t('無法開啟黑屏（PD-713）'),
  start: () => t('黑屏無法開啟'),
};

export type Screens = Pick<PrivacyScreen, 'show' | 'hide' | 'on' | 'strength'>;

export interface BlackoutDeps {
  /** Everyone who is connected; the black screens say who it is. */
  names(): string[];
  /** All clients and the indicator have to know. */
  changed(): void;
  refused(session: string, why: string): void;
  /** Someone at the PC wants everybody gone. */
  exit(): void;
}

/** Black screens for the time that one client asks for them (spec 2.6). */
export class Blackout {
  /** Who wants it; a new one for each request. */
  private owner: { session: string } | null = null;
  private black = false;
  private shown = '';

  constructor(private readonly screens: Screens, private readonly d: BlackoutDeps) {
    screens.on('exit', () => d.exit());
    screens.on('gone', () => this.over());
  }

  get on(): boolean {
    return this.black;
  }

  /** The session that wanted it, while it is black. */
  get by(): string | null {
    return (this.black && this.owner?.session) || null;
  }

  /** Start and programs with administrator rights are above the black. */
  get partial(): boolean {
    return this.screens.strength?.above === false;
  }

  /** Anyone who may use it can also end it. */
  async request(session: string, on: boolean): Promise<void> {
    if (!on) return this.end();
    if (this.owner !== null) return;
    const owner = (this.owner = { session });
    const names = this.d.names();
    this.shown = JSON.stringify(names);
    try {
      await this.screens.show(names);
    } catch (e) {
      if (this.owner !== owner) return;
      this.owner = null;
      return this.d.refused(session, REFUSED[e instanceof PrivacyError ? e.reason : 'start']());
    }
    if (this.owner !== owner) return;
    this.black = true;
    this.d.changed();
    // Someone may have come meanwhile.
    this.people();
  }

  /** Someone came or left. */
  people(): void {
    const names = this.d.names();
    if (!this.black || names.length === 0 || JSON.stringify(names) === this.shown) return;
    this.shown = JSON.stringify(names);
    void this.screens.show(names).catch(() => {});
  }

  /** This session is over, or may not do it any longer. */
  drop(session: string): void {
    if (this.owner?.session === session) this.end();
  }

  end(): void {
    if (this.owner === null) return;
    this.screens.hide();
    this.over();
  }

  private over(): void {
    const was = this.black;
    this.owner = null;
    this.black = false;
    if (was) this.d.changed();
  }
}
