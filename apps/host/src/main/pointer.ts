import fs from 'node:fs';
import path from 'node:path';
import type { MouseKeys, Win32 } from './input/winapi.ts';

type PointerApi = Pick<Win32, 'mousePresent' | 'mice' | 'cursorFlags' | 'mouseKeys' | 'setMouseKeys'>;

/** Where the setting from before waits in case this program ends without putting it back. */
export interface PointerStore {
  read(): MouseKeys | null;
  /** On the disk when it returns. */
  write(before: MouseKeys | null): void;
}

const SHOWN = 1;
const SUPPRESSED = 2;
/**
 * MKF_MOUSEKEYSON | MKF_AVAILABLE: without a tray icon, a sound or the shortcut, and Num Lock keeps its digits. The smallest
 * speeds that Windows takes, by which this setting is known again; nobody is meant to use them.
 */
const OURS: MouseKeys = { flags: 3, maxSpeed: 10, timeToMaxSpeed: 1000, ctrlSpeed: 0 };
/** The upper bits report a state and cannot be set. */
const SETTINGS = 0xff;
/** Right after a move Windows has not decided yet. */
const LOOK_MS = 120;
const TICK_MS = 1000;

/**
 * Windows hides the pointer while no mouse is attached, also from whoever sits in front of the screen. Mouse Keys, a help
 * for people without a mouse, bring it back. They are on only while they are needed and never saved, so signing out ends
 * them as well. A pointer that a program hid stays hidden.
 */
export class Pointer {
  private wanted = false;
  /** The setting to go back to; null while nothing was changed. */
  private before: MouseKeys | null;
  /** Attached when Mouse Keys were turned on. They count as a mouse themselves, so one more device is what tells. */
  private mice = 0;
  private hasMoved = false;
  private suppressed = 0;
  private tick: NodeJS.Timeout | null = null;
  private look: NodeJS.Timeout | null = null;

  /** Without `api` it does nothing: for tests on somebody's PC. */
  constructor(private readonly api: PointerApi | null, private readonly store: PointerStore) {
    this.before = api && store.read();
    // Left over from a crash. When it does not work now, use(false) tries again.
    this.restore();
  }

  /** Whether anybody may move the pointer. False also when the program ends. */
  use(on: boolean): void {
    if (!this.api || on === this.wanted) return;
    this.wanted = on;
    this.suppressed = 0;
    this.hasMoved = false;
    if (this.look) clearTimeout(this.look);
    this.look = null;
    this.tick ??= setInterval(() => this.check(), TICK_MS).unref();
    this.check();
  }

  /** Somebody far away moved it. Cheap, for every single move. */
  moved(): void {
    if (!this.wanted || this.before) return;
    this.hasMoved = true;
    this.look ??= setTimeout(() => {
      this.look = null;
      this.check();
    }, LOOK_MS).unref();
  }

  private check(): void {
    const api = this.api!;
    if (this.before) {
      const mice = api.mice();
      if (!this.wanted || mice > this.mice) this.restore();
      else this.mice = mice;
    } else if (this.wanted && this.missing()) {
      this.show();
    }
    if (!this.wanted && !this.before && this.tick) {
      clearInterval(this.tick);
      this.tick = null;
    }
  }

  private missing(): boolean {
    const flags = this.api!.cursorFlags();
    // Null: another desktop has the screen, which draws its own.
    if (flags === null || flags === SHOWN) {
      this.suppressed = 0;
      return false;
    }
    if (!this.api!.mousePresent()) return true;
    // With a mouse, 0 is the wish of a program. After touch or pen it is suppressed until something moves it.
    if (flags !== SUPPRESSED || !this.hasMoved) return false;
    this.hasMoved = false;
    return ++this.suppressed >= 2;
  }

  private show(): void {
    const api = this.api!;
    const now = api.mouseKeys();
    // Somebody uses them already.
    if (!now || now.flags & 1) return;
    this.store.write(now);
    if (api.setMouseKeys(OURS)) {
      this.before = now;
      this.mice = api.mice();
    } else {
      this.store.write(null);
    }
  }

  private restore(): void {
    const { api, before } = this;
    if (!api || !before) return;
    const now = api.mouseKeys();
    if (!now) return;
    // Whoever changed it since then knows better, and after signing in again it is as it was anyway.
    const ours = (now.flags & 1) !== 0 && now.maxSpeed === OURS.maxSpeed && now.timeToMaxSpeed === OURS.timeToMaxSpeed;
    if (ours && !api.setMouseKeys({ ...before, flags: before.flags & SETTINGS })) return;
    this.before = null;
    this.suppressed = 0;
    this.store.write(null);
  }
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;

/** In a small file of its own, because it has to be there before anything changes. */
export function pointerStore(dir: string): PointerStore {
  const file = path.join(dir, 'pointer.json');
  return {
    read() {
      try {
        const o = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Record<keyof MouseKeys, unknown>>;
        const { flags, maxSpeed, timeToMaxSpeed, ctrlSpeed } = o;
        return isNumber(flags) && isNumber(maxSpeed) && isNumber(timeToMaxSpeed) && isNumber(ctrlSpeed) ? { flags, maxSpeed, timeToMaxSpeed, ctrlSpeed } : null;
      } catch {
        return null;
      }
    },
    write(before) {
      try {
        if (before) fs.writeFileSync(file, JSON.stringify(before));
        else fs.rmSync(file, { force: true });
      } catch { /* Signing out puts it back as well. */ }
    },
  };
}
