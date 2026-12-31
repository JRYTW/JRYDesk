import { FOREVER, type BlockedView } from '../shared/ipc.ts';

/** `deviceId` is empty for a phone that wanted to show its screen: it is known by its name and address only. */
export interface Blocked { deviceId: string; name: string; ip: string; until: number }
type Who = Omit<Blocked, 'until'>;
const MAX = 50;

export function readBlocks(v: unknown): Blocked[] {
  return (Array.isArray(v) ? v : []).filter((b): b is Blocked =>
    typeof b === 'object' && b !== null && typeof b.deviceId === 'string' && typeof b.name === 'string' && typeof b.ip === 'string' && typeof b.until === 'number').slice(-MAX);
}

/** Devices that are refused without a question, for a while or for good. */
export class Blocks {
  constructor(private readonly load: () => Blocked[], private readonly save: (all: Blocked[]) => void, private readonly now: () => number = Date.now) {}

  /** An app that was installed again has another id, but not at once another name and address. */
  left(who: Who): number {
    const b = this.current().find((b) => (b.deviceId !== '' && b.deviceId === who.deviceId) || (b.name === who.name && b.ip === who.ip));
    return b ? b.until - this.now() : 0;
  }

  add(who: Who, ms: number): void {
    const others = this.current().filter((b) => key(b) !== key(who));
    this.save([...others, { deviceId: who.deviceId, name: who.name, ip: who.ip, until: ms === FOREVER ? FOREVER : this.now() + ms }].slice(-MAX));
  }

  remove(id: string): void {
    this.save(this.current().filter((b) => key(b) !== id));
  }

  view(): BlockedView[] {
    return this.current().map((b) => ({ id: key(b), name: b.name, ip: b.ip, until: b.until })).reverse();
  }

  private current(): Blocked[] {
    return this.load().filter((b) => b.until > this.now());
  }
}

const key = (b: Who): string => b.deviceId || `${b.ip} ${b.name}`;
