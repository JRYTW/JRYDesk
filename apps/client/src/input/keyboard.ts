/** Text entry through a hidden textarea. Pure: field values in, key operations out. */

const ZWSP = '\u200b';
/** Always present before the caret, so that Backspace in an "empty" field still produces an event. */
export const SENTINEL = ZWSP.repeat(4);
const MAX_BUFFER = 120;

export type KeyOp = { t: 'text'; s: string } | { t: 'press'; code: string };

export interface KeyboardResult {
  ops: KeyOp[];
  /** Value to put in the field now (caret at the end), or null to leave it alone. */
  reset: string | null;
}

function commonPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  const prev = i > 0 ? a.charCodeAt(i - 1) : 0;
  return prev >= 0xd800 && prev <= 0xdbff ? i - 1 : i;
}

/**
 * Compares the field with what was already sent. Because only the difference counts, the order of `input`
 * and `compositionend` does not matter: Chrome fires the final input first, WebKit replaces the composition
 * through extra delete/insert events, and either way the text is sent once.
 */
export class KeyboardBuffer {
  private value = SENTINEL;
  composing = false;

  compositionStart(): void {
    this.composing = true;
  }

  /**
   * Never asks for a reset: an input event with the full value may still follow, and after a reset it would
   * look like new text. Call trim() in a later task instead.
   */
  compositionEnd(value: string): KeyOp[] {
    this.composing = false;
    return this.diff(value);
  }

  input(value: string): KeyboardResult {
    if (this.composing) return { ops: [], reset: null };
    const ops = this.diff(value);
    const reset = ops.some((o) => o.t === 'press' && o.code === 'Enter');
    return { ops, reset: reset ? this.clear() : this.trim() };
  }

  /** The value to put in the field if it has grown long or lost its sentinel, else null. */
  trim(): string | null {
    if (this.composing || (this.value.startsWith(SENTINEL) && this.value.length <= MAX_BUFFER)) return null;
    return this.clear();
  }

  clear(): string {
    this.composing = false;
    this.value = SENTINEL;
    return SENTINEL;
  }

  private diff(value: string): KeyOp[] {
    const old = this.value;
    this.value = value;
    const prefix = commonPrefix(old, value);
    const removed = [...old.slice(Math.max(prefix, SENTINEL.length))].length;
    const inserted = value.slice(prefix).replaceAll(ZWSP, '').replace(/\r\n?/g, '\n');
    // Deleting into the sentinel means "delete something this field no longer knows": one Backspace per event.
    const deletes = removed || (prefix < SENTINEL.length && !inserted ? 1 : 0);

    const ops: KeyOp[] = Array.from({ length: deletes }, () => ({ t: 'press', code: 'Backspace' }));
    for (const part of inserted.split(/([\n\t])/)) {
      if (part === '\n') ops.push({ t: 'press', code: 'Enter' });
      else if (part === '\t') ops.push({ t: 'press', code: 'Tab' });
      else if (part) ops.push({ t: 'text', s: part });
    }
    return ops;
  }
}

// ------------------------------------------------------------- modifiers

export const MODIFIERS = ['ControlLeft', 'AltLeft', 'ShiftLeft', 'MetaLeft'] as const;
export type Modifier = (typeof MODIFIERS)[number];
export type StickyState = 'off' | 'once' | 'locked';

/** Tap: once. A second tap soon after: locked. Any other tap: off. */
export class StickyModifiers {
  private state: Record<Modifier, StickyState> = { ControlLeft: 'off', AltLeft: 'off', ShiftLeft: 'off', MetaLeft: 'off' };
  private tappedAt = -Infinity;
  private listeners = new Set<() => void>();

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  snapshot = (): Record<Modifier, StickyState> => this.state;

  tap(m: Modifier, t: number): void {
    const s = this.state[m];
    const quick = t - this.tappedAt < 400;
    this.set({ [m]: s === 'off' ? 'once' : s === 'once' && quick ? 'locked' : 'off' });
    this.tappedAt = t;
  }

  /** The modifiers for one action; the ones set to `once` are used up. */
  take(): Modifier[] {
    const on = MODIFIERS.filter((m) => this.state[m] !== 'off');
    const used = on.filter((m) => this.state[m] === 'once');
    if (used.length) this.set(Object.fromEntries(used.map((m) => [m, 'off'])));
    return on;
  }

  clear(): void {
    this.set({ ControlLeft: 'off', AltLeft: 'off', ShiftLeft: 'off', MetaLeft: 'off' });
  }

  private set(patch: Partial<Record<Modifier, StickyState>>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }
}

const PLAIN: Record<string, string> = {
  ' ': 'Space', '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash',
  ';': 'Semicolon', "'": 'Quote', '`': 'Backquote', ',': 'Comma', '.': 'Period', '/': 'Slash',
};
const SHIFTED: Record<string, string> = {
  _: 'Minus', '+': 'Equal', '{': 'BracketLeft', '}': 'BracketRight', '|': 'Backslash', ':': 'Semicolon',
  '"': 'Quote', '~': 'Backquote', '<': 'Comma', '>': 'Period', '?': 'Slash', '!': 'Digit1', '@': 'Digit2',
  '#': 'Digit3', $: 'Digit4', '%': 'Digit5', '^': 'Digit6', '&': 'Digit7', '*': 'Digit8', '(': 'Digit9', ')': 'Digit0',
};

/** Physical key for a typed character on a US layout, or null if there is none. */
export function keyForChar(ch: string): { code: string; shift: boolean } | null {
  if (/^[a-z]$/.test(ch)) return { code: `Key${ch.toUpperCase()}`, shift: false };
  if (/^[A-Z]$/.test(ch)) return { code: `Key${ch}`, shift: true };
  if (/^\d$/.test(ch)) return { code: `Digit${ch}`, shift: false };
  if (PLAIN[ch]) return { code: PLAIN[ch], shift: false };
  if (SHIFTED[ch]) return { code: SHIFTED[ch], shift: true };
  return null;
}

/** Codes for a character typed while modifiers are on, or null when it can only be sent as text. */
export function comboForChar(mods: readonly string[], ch: string): string[] | null {
  const key = keyForChar(ch);
  if (!key || mods.length === 0) return null;
  const shift = key.shift && !mods.includes('ShiftLeft') ? ['ShiftLeft'] : [];
  return [...mods, ...shift, key.code];
}

// ------------------------------------------------------ hardware keyboard

const NON_TEXT = /^(Arrow(Up|Down|Left|Right)|F([1-9]|1\d|2[0-4])|Escape|Tab|Delete|Insert|Home|End|PageUp|PageDown|PrintScreen|ContextMenu|(Control|Alt|Shift|Meta)(Left|Right))$/;

/**
 * Decides whether a keydown is sent as a physical key. While the text field has focus, keys that produce text
 * (and Enter and Backspace) are left to it, so that input methods work and nothing is sent twice.
 */
export function isPhysicalKey(
  e: { code: string; ctrlKey: boolean; metaKey: boolean; isComposing: boolean; keyCode: number },
  textFieldFocused: boolean,
): boolean {
  if (e.isComposing || e.keyCode === 229) return false;
  if (!/^[A-Za-z0-9]{1,24}$/.test(e.code) || e.code === 'Unidentified' || e.code === 'CapsLock') return false;
  if (!textFieldFocused || NON_TEXT.test(e.code)) return true;
  // Option+letter types a character on Apple keyboards, so Alt alone does not make it a shortcut.
  return e.ctrlKey || e.metaKey;
}

/** Command is where Apple keyboards have Ctrl, and Win+C or Win+V would do something else entirely. */
export const mapHardwareCode = (code: string): string => (code === 'MetaLeft' || code === 'MetaRight' ? 'ControlLeft' : code);
