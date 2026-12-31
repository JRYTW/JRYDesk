/** Physical keyboard of a Windows PC → remote keys. Pure: key events in, steps out. */

export interface KeyInput {
  code: string;
  key: string;
  repeat: boolean;
  timeStamp: number;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  getModifierState(key: 'AltGraph'): boolean;
}
export type KeyStep = { code: string; down: boolean } | { text: string };

/** Windows reports only one half of these: no keyup for the first group, no keydown for the second. */
const NO_KEYUP = new Set(['Lang1', 'Lang2', 'KanaMode']);
const NO_KEYDOWN = new Set(['PrintScreen']);
/** The Ctrl that Windows makes up for AltGr comes in the same instant. */
const ALTGR_MS = 15;

const isCode = (code: string) => /^[A-Za-z0-9]{1,24}$/.test(code) && code !== 'Unidentified';

export class DeskKeyboard {
  private held = new Set<string>();
  private ctrlAt = -Infinity;

  down(e: KeyInput): KeyStep[] {
    const { code } = e;
    if (!isCode(code)) {
      // Dictation and the emoji panel type characters that no key stands for.
      return !code && [...e.key].length === 1 ? [{ text: e.key }] : [];
    }
    // A repeat of a key that is not held was pressed elsewhere, or is the Ctrl taken back below.
    if (e.repeat && !this.held.has(code)) return [];
    const out = this.sync(e);
    if (code === 'ControlLeft' && !e.repeat) this.ctrlAt = e.timeStamp;
    if (code === 'AltRight' && this.held.has('ControlLeft') && e.timeStamp - this.ctrlAt < ALTGR_MS) {
      // The PC adds this Ctrl by itself if its layout has AltGr; sent from here it would make Ctrl+Alt+key of it.
      this.held.delete('ControlLeft');
      out.push({ code: 'ControlLeft', down: false });
    }
    out.push({ code, down: true });
    if (NO_KEYUP.has(code)) out.push({ code, down: false });
    else this.held.add(code);
    return out;
  }

  up(e: Pick<KeyInput, 'code'>): KeyStep[] {
    const { code } = e;
    if (this.held.delete(code)) return [{ code, down: false }];
    return NO_KEYDOWN.has(code) ? [{ code, down: true }, { code, down: false }] : [];
  }

  /** Lets go of modifiers whose keyup went to another window (Win+L, Alt+Tab). */
  sync(e: Omit<KeyInput, 'key' | 'repeat' | 'timeStamp' | 'code'> & { code?: string }): KeyStep[] {
    const on = { Control: e.ctrlKey, Alt: e.altKey, Shift: e.shiftKey, Meta: e.metaKey };
    // While AltGr is down, browsers report neither Ctrl nor Alt.
    if (e.getModifierState('AltGraph')) on.Control = on.Alt = true;
    const out: KeyStep[] = [];
    for (const [name, active] of Object.entries(on)) {
      if (active || e.code?.startsWith(name)) continue;
      for (const code of [`${name}Left`, `${name}Right`]) if (this.held.delete(code)) out.push({ code, down: false });
    }
    return out;
  }

  holds(name: 'Control' | 'Shift'): boolean {
    return this.held.has(`${name}Left`) || this.held.has(`${name}Right`);
  }

  /** Everything was released by other means. */
  clear(): void {
    this.held.clear();
    this.ctrlAt = -Infinity;
  }
}
