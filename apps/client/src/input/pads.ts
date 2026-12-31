import type { MouseButton, TouchPhase } from '@jrydesk/protocol';

/**
 * Keys on the screen, as in an emulator. On a phone that controls a computer they are buttons for the fingers; in a window that
 * controls a phone they are the places that the real keys touch. Pads.kt and Pads.swift have the same data.
 */
export const PAD_KINDS = ['key', 'stick', 'look', 'mouse'] as const;
export type PadKind = (typeof PAD_KINDS)[number];
export interface Pad {
  id: number;
  kind: PadKind;
  /** The middle, 0 to 1 of the screen. */
  x: number;
  y: number;
  /** Width, in 1/400 of the short side of the screen. */
  size: number;
  /** KeyboardEvent.code; of a stick: up, left, down, right. `look`: the key that locks the mouse, only in a window. */
  codes: string[];
  button: MouseButton;
  /** A tap holds it, the next one lets go. */
  hold: boolean;
}
export interface PadSet { id: number; name: string; /** 0.2 to 1 */ opacity: number; pads: Pad[] }
export interface PadBook {
  sets: PadSet[];
  /** Which one is in use with a device; none: 0 or missing. */
  used: Record<string, number>;
}
export const NO_PADS: PadBook = { sets: [], used: {} };
export const PAD_SIZE = { min: 36, max: 260 };
export const MAX_PADS = 30;
export const MAX_SETS = 20;
const MAX_NAME = 30;
const WASD = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
const CODE = /^[A-Za-z0-9]{1,24}$/;

const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const num = (v: unknown, min: number, max: number, or: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : or);
const id = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 && (v as number) < 2 ** 31 ? (v as number) : 0);

export const newPad = (id: number, kind: PadKind, x: number, y: number, o: Partial<Pad> = {}): Pad => ({
  id, kind, x, y, size: kind === 'stick' ? 130 : kind === 'look' ? 190 : 56, codes: kind === 'stick' ? [...WASD] : kind === 'look' ? ['Backquote'] : kind === 'key' ? ['Space'] : [], button: 'left', hold: false, ...o,
});

function readPad(v: unknown): Pad[] {
  const o = obj(v);
  const kind = PAD_KINDS.find((k) => k === o.kind);
  if (!kind || !id(o.id)) return [];
  const usual = newPad(id(o.id), kind, num(o.x, 0, 1, 0.5), num(o.y, 0, 1, 0.5));
  const codes = Array.isArray(o.codes) ? o.codes.filter((c): c is string => typeof c === 'string' && CODE.test(c)) : [];
  return [{
    ...usual, size: num(o.size, PAD_SIZE.min, PAD_SIZE.max, usual.size), codes: codes.length === usual.codes.length ? codes : usual.codes,
    button: o.button === 'right' || o.button === 'middle' ? o.button : 'left', hold: o.hold === true,
  }];
}
export function readPads(v: unknown): PadBook {
  const o = obj(v);
  const sets = (Array.isArray(o.sets) ? o.sets : []).slice(0, MAX_SETS).flatMap((s: unknown): PadSet[] => {
    const p = obj(s);
    if (!id(p.id) || typeof p.name !== 'string') return [];
    return [{ id: id(p.id), name: p.name.slice(0, MAX_NAME), opacity: num(p.opacity, 0.2, 1, 0.6), pads: (Array.isArray(p.pads) ? p.pads : []).slice(0, MAX_PADS).flatMap(readPad) }];
  });
  const used = Object.fromEntries(Object.entries(obj(o.used)).filter((e): e is [string, number] => sets.some((s) => s.id === e[1])));
  return { sets, used };
}

export const nextId = (all: readonly { id: number }[]): number => all.reduce((n, a) => Math.max(n, a.id), 0) + 1;
export const usedSet = (book: PadBook, host: string): PadSet | null => book.sets.find((s) => s.id === book.used[host]) ?? null;
export function useSet(book: PadBook, host: string, set: number | null): PadBook {
  const { [host]: _, ...used } = book.used;
  return { ...book, used: set === null ? used : { ...used, [host]: set } };
}
export const saveSet = (book: PadBook, set: PadSet): PadBook => ({ ...book, sets: book.sets.some((s) => s.id === set.id) ? book.sets.map((s) => (s.id === set.id ? set : s)) : [...book.sets, set] });
export const dropSet = (book: PadBook, set: number): PadBook => ({ sets: book.sets.filter((s) => s.id !== set), used: Object.fromEntries(Object.entries(book.used).filter(([, v]) => v !== set)) });

type Row = [PadKind, number, number, number, string?, MouseButton?];
const FINGERS: Row[] = [
  ['stick', 0.13, 0.7, 130], ['look', 0.66, 0.42, 190], ['mouse', 0.85, 0.57, 72, undefined, 'left'], ['mouse', 0.78, 0.78, 58, undefined, 'right'], ['key', 0.92, 0.84, 62, 'Space'],
  ['key', 0.05, 0.36, 50, 'ShiftLeft'], ['key', 0.29, 0.86, 50, 'ControlLeft'], ['key', 0.67, 0.87, 50, 'KeyE'], ['key', 0.56, 0.87, 50, 'KeyR'], ['key', 0.05, 0.1, 44, 'Escape'],
];
const KEYS: Row[] = [
  ['stick', 0.15, 0.7, 130], ['look', 0.6, 0.45, 190], ['mouse', 0.86, 0.6, 72, undefined, 'left'], ['mouse', 0.93, 0.42, 56, undefined, 'right'], ['key', 0.92, 0.82, 60, 'Space'],
  ['key', 0.76, 0.86, 52, 'KeyE'], ['key', 0.66, 0.9, 52, 'KeyR'], ['key', 0.78, 0.68, 52, 'KeyQ'],
];
/** Something to begin with, which fits most games. `window`: for the keys of a computer. */
export const starter = (id: number, name: string, window: boolean): PadSet => ({
  id, name, opacity: window ? 0.5 : 0.6,
  pads: (window ? KEYS : FINGERS).map(([kind, x, y, size, code, button], i) => newPad(i + 1, kind, x, y, { size, ...(code ? { codes: [code] } : {}), ...(button ? { button } : {}) })),
});

const NAMES: Record<string, string> = {
  Space: 'Space', Enter: 'Enter', Escape: 'Esc', Backspace: '⌫', Tab: 'Tab', CapsLock: 'Caps', ShiftLeft: 'Shift', ShiftRight: 'Shift R', ControlLeft: 'Ctrl', ControlRight: 'Ctrl R', AltLeft: 'Alt', AltRight: 'Alt R',
  MetaLeft: 'Win', ArrowUp: '↑', ArrowLeft: '←', ArrowDown: '↓', ArrowRight: '→', Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
  Comma: ',', Period: '.', Slash: '/', Delete: 'Del', Insert: 'Ins', PageUp: 'PgUp', PageDown: 'PgDn',
};
export const codeName = (code: string): string => NAMES[code] ?? code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');
/** What one may choose on a phone. */
export const PAD_CODES: readonly string[] = [
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((c) => `Key${c}`), ...'1234567890'.split('').map((c) => `Digit${c}`),
  'Space', 'Enter', 'Escape', 'Tab', 'Backspace', 'ShiftLeft', 'ControlLeft', 'AltLeft', 'CapsLock', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight',
  'Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Semicolon', 'Quote', 'Comma', 'Period', 'Slash', 'Backslash', 'Insert', 'Delete', 'Home', 'End', 'PageUp', 'PageDown',
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
];

/** Which of up, left, down, right a stick means, from how far it is pushed (1: to its edge). */
export function stickKeys(dx: number, dy: number): [boolean, boolean, boolean, boolean] {
  const far = Math.hypot(dx, dy);
  if (far < 0.25) return [false, false, false, false];
  // Eight directions of the same width.
  const part = Math.sin(Math.PI / 8) * far;
  return [dy < -part, dx < -part, dy > part, dx > part];
}

// ------------------------------------------------- real keys → touches

export interface PadFingers { touch(id: number, p: TouchPhase, x: number, y: number): void }

/** Holds the fingers that the keys of a computer put on the screen of a phone. */
export class PadHands {
  /** Pad → finger, with where it is now. */
  private readonly down = new Map<number, { finger: number; x: number; y: number }>();
  private readonly held = new Set<string>();
  private readonly holding = new Set<number>();
  private pads: readonly Pad[] = [];
  /** Width by height of the phone. */
  private aspect = 1;
  private locked = false;

  constructor(private readonly out: PadFingers) {}

  use(pads: readonly Pad[], aspect: number): void {
    if (pads !== this.pads) this.release();
    this.pads = pads;
    this.aspect = aspect || 1;
  }

  /** The key that locks the mouse. */
  get lockCode(): string | null {
    return this.pads.find((p) => p.kind === 'look')?.codes[0] ?? null;
  }

  /** True when the key belongs to one of them. */
  key(code: string, down: boolean): boolean {
    const mine = this.pads.filter((p) => p.kind !== 'mouse' && p.kind !== 'look' && p.codes.includes(code));
    if (!mine.length) return false;
    const was = this.held.has(code);
    if (was === down) return true;
    if (down) this.held.add(code);
    else this.held.delete(code);
    for (const p of mine) p.kind === 'stick' ? this.stick(p) : this.press(p, down);
    return true;
  }

  /** Only while the mouse is locked. */
  button(b: MouseButton, down: boolean): void {
    if (down && !this.locked) return;
    for (const p of this.pads) if (p.kind === 'mouse' && p.button === b) this.press(p, down);
  }

  lock(on: boolean): void {
    this.locked = on;
    if (on) return;
    for (const p of this.pads) if (p.kind === 'look' || p.kind === 'mouse') this.lift(p);
  }

  /** The locked mouse, in points of the short side (1/400). */
  look(dx: number, dy: number): void {
    const p = this.pads.find((q) => q.kind === 'look');
    if (!p || !this.locked) return;
    const at = this.down.get(p.id);
    const from = at ?? this.put(p, p.x, p.y);
    if (!from) return;
    const [ux, uy] = this.unit();
    const [x, y] = [from.x + dx * ux, from.y + dy * uy];
    // At the edge of its place the finger is lifted and starts from the middle again.
    if (Math.abs(x - p.x) > (p.size / 2) * ux + 1e-6 || Math.abs(y - p.y) > (p.size / 2) * uy + 1e-6) {
      this.lift(p);
      if (this.put(p, p.x, p.y)) this.shift(p, p.x + dx * ux, p.y + dy * uy);
      return;
    }
    this.shift(p, x, y);
  }

  release(): void {
    for (const p of this.pads) this.lift(p);
    this.down.clear();
    this.held.clear();
    this.holding.clear();
  }

  /** One point (1/400 of the short side) as a part of the width and of the height. */
  private unit(): [number, number] {
    return this.aspect < 1 ? [1 / 400, this.aspect / 400] : [1 / 400 / this.aspect, 1 / 400];
  }

  private press(p: Pad, down: boolean): void {
    if (p.hold) {
      if (!down) return;
      down = !this.holding.has(p.id);
      if (down) this.holding.add(p.id);
      else this.holding.delete(p.id);
    }
    if (!down) this.lift(p);
    else if (!this.down.has(p.id)) this.put(p, p.x, p.y);
  }

  private stick(p: Pad): void {
    const [up, left, down, right] = p.codes.map((c) => this.held.has(c)) as [boolean, boolean, boolean, boolean];
    const dx = Number(right) - Number(left);
    const dy = Number(down) - Number(up);
    if (!dx && !dy) return this.lift(p);
    if (!this.down.has(p.id) && !this.put(p, p.x, p.y)) return;
    const far = p.size / 2 / Math.hypot(dx, dy);
    const [ux, uy] = this.unit();
    this.shift(p, p.x + dx * far * ux, p.y + dy * far * uy);
  }

  private put(p: Pad, x: number, y: number): { finger: number; x: number; y: number } | null {
    const taken = [...this.down.values()].map((d) => d.finger);
    // From the last one down: the first ones belong to the mouse and to a touch screen.
    const finger = [9, 8, 7, 6, 5, 4, 3, 2, 1].find((n) => !taken.includes(n));
    if (finger === undefined) return null;
    const at = { finger, x, y };
    this.down.set(p.id, at);
    this.out.touch(finger, 'down', x, y);
    return at;
  }
  private shift(p: Pad, x: number, y: number): void {
    const at = this.down.get(p.id);
    if (!at) return;
    at.x = Math.min(1, Math.max(0, x));
    at.y = Math.min(1, Math.max(0, y));
    this.out.touch(at.finger, 'move', at.x, at.y);
  }
  private lift(p: Pad): void {
    const at = this.down.get(p.id);
    if (!at) return;
    this.down.delete(p.id);
    this.out.touch(at.finger, 'up', at.x, at.y);
  }
}
