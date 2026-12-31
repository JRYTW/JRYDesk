import type { InputMessage } from '@jrydesk/protocol';
import { describe, expect, it } from 'vitest';
import { DryBackend, toRawEvents } from '../src/main/input/backends.ts';
import { InputDevice, type InputAction, type InputBackend } from '../src/main/input/controller.ts';
import { toAbsolute, toNormalized, toPhysical, union, type Point, type Rect } from '../src/main/input/coords.ts';
import { KEY_CODES, lookupKey } from '../src/main/input/keymap.ts';
import { KEY, MOUSE, packInputs } from '../src/main/input/pack.ts';

const primary: Rect = { x: 0, y: 0, width: 2560, height: 1440 };
const right: Rect = { x: 2560, y: 120, width: 2560, height: 1600 };
const leftAbove: Rect = { x: -1920, y: -300, width: 1920, height: 1080 };

describe('coordinates', () => {
  it('reaches every edge of a display, also at negative origins', () => {
    for (const r of [primary, right, leftAbove]) {
      expect(toPhysical(0, 0, r)).toEqual({ x: r.x, y: r.y });
      expect(toPhysical(1, 1, r)).toEqual({ x: r.x + r.width - 1, y: r.y + r.height - 1 });
    }
    expect(toPhysical(0.5, 0.5, leftAbove)).toEqual({ x: -960, y: 240 });
    expect(toPhysical(7, -3, primary)).toEqual({ x: 2559, y: 0 });
  });

  it('round-trips between pixels and 0..1', () => {
    for (const p of [{ x: -1920, y: 779 }, { x: -1, y: -300 }, { x: -777, y: 13 }]) {
      const n = toNormalized(p, leftAbove);
      expect(n.inside).toBe(true);
      expect(toPhysical(n.x, n.y, leftAbove)).toEqual(p);
    }
    expect(toNormalized({ x: 0, y: 0 }, leftAbove)).toMatchObject({ x: 1, inside: false });
  });

  it('hits exactly the requested pixel after Windows converts back', () => {
    const v = union([primary, right, leftAbove]);
    expect(v).toEqual({ x: -1920, y: -300, width: 7040, height: 2020 });
    for (let x = v.x; x < v.x + v.width; x += 1) {
      const a = toAbsolute({ x, y: 0 }, v);
      expect(a.x).toBeLessThanOrEqual(65535);
      if (Math.floor((a.x * v.width) / 65536) + v.x !== x) throw new Error(`missed ${x}`);
    }
  });
});

describe('key map', () => {
  const COMMON = [
    ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((c) => `Key${c}`),
    ...Array.from({ length: 10 }, (_, i) => [`Digit${i}`, `Numpad${i}`]).flat(),
    ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
    'Escape', 'Tab', 'CapsLock', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight',
    'Space', 'Enter', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
    'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Backquote', 'Comma', 'Period', 'Slash', 'IntlBackslash',
    'PrintScreen', 'ScrollLock', 'Pause', 'NumLock', 'NumpadAdd', 'NumpadSubtract', 'NumpadMultiply', 'NumpadDivide', 'NumpadDecimal', 'NumpadEnter',
    'ContextMenu', 'AudioVolumeUp', 'AudioVolumeDown', 'AudioVolumeMute', 'MediaPlayPause', 'MediaTrackNext', 'MediaTrackPrevious',
  ];

  it('covers all common codes without two keys sharing one scan code', () => {
    for (const c of COMMON) expect(lookupKey(c), c).not.toBeNull();
    const seen = new Set(KEY_CODES.map((c) => JSON.stringify(lookupKey(c))));
    expect(seen.size).toBe(KEY_CODES.length);
  });

  it('tells left from right and marks extended keys', () => {
    expect(lookupKey('ShiftLeft')).toEqual({ scan: 0x2a, extended: false });
    expect(lookupKey('ShiftRight')).toEqual({ scan: 0x36, extended: false });
    expect(lookupKey('ControlRight')).toEqual({ scan: 0x1d, extended: true });
    expect(lookupKey('ArrowLeft')).toEqual({ scan: 0x4b, extended: true });
    expect(lookupKey('Numpad4')).toEqual({ scan: 0x4b, extended: false });
  });

  it('ignores unknown and inherited names', () => {
    for (const c of ['Nope', 'constructor', 'toString']) expect(lookupKey(c)).toBeNull();
  });
});

describe('INPUT layout', () => {
  it('is 40 bytes with the union at offset 8', () => {
    const b = packInputs([
      { k: 'mouse', dx: 11, dy: -2, data: -120, flags: MOUSE.WHEEL },
      { k: 'key', scan: 0x4b, flags: KEY.SCANCODE | KEY.EXTENDED | KEY.UP },
    ]);
    expect(b.length).toBe(80);
    expect([b.readUInt32LE(0), b.readInt32LE(8), b.readInt32LE(12), b.readInt32LE(16), b.readUInt32LE(20)]).toEqual([0, 11, -2, -120, 0x800]);
    expect([b.readUInt32LE(40), b.readUInt16LE(48), b.readUInt16LE(50), b.readUInt32LE(52)]).toEqual([1, 0, 0x4b, 0x0b]);
  });

  it('sends text as unicode, keeps surrogate pairs together, and turns newlines into Enter', () => {
    const raw = toRawEvents([{ t: 'text', s: '你😀\r\n' }], primary);
    expect(raw.map((e) => (e.k === 'key' ? [e.scan, e.flags] : null))).toEqual([
      [0x4f60, 4], [0x4f60, 6], [0xd83d, 4], [0xde00, 4], [0xd83d, 6], [0xde00, 6], [0x1c, 8], [0x1c, 10],
    ]);
  });

  it('swaps buttons for left-handed users, because Windows swaps them again', () => {
    expect(toRawEvents([{ t: 'btn', b: 'left', down: true }], primary, true)).toEqual([{ k: 'mouse', flags: MOUSE.RIGHTDOWN }]);
  });
});

class Recorder implements InputBackend {
  log: InputAction[] = [];
  pos: Point = { x: 100, y: 100 };
  inject(a: readonly InputAction[]) {
    this.log.push(...a);
    for (const x of a) if (x.t === 'move') this.pos = { x: x.px, y: x.py };
    return true;
  }
  cursor() {
    return this.pos;
  }
  overOwnWindow() {
    return false;
  }
  ownWindowFocused() {
    return false;
  }
  take() {
    return this.log.splice(0);
  }
}
const make = (bounds = primary) => {
  const rec = new Recorder();
  const c = new InputDevice(rec, () => 0).controller(() => bounds);
  return { rec, c, send: (...m: InputMessage[]) => m.forEach((x) => c.handle(x)) };
};
const brief = (l: InputAction[]) => l.map((a) => (a.t === 'key' ? `${a.code}${a.down ? '+' : '-'}` : a.t === 'btn' ? `${a.b}${a.down ? '+' : '-'}` : a.t));

describe('controller', () => {
  it('releases everything that is held, once', () => {
    const { rec, c, send } = make();
    send({ t: 'key', code: 'ShiftLeft', down: true }, { t: 'key', code: 'KeyA', down: true }, { t: 'btn', b: 'left', down: true });
    rec.take();
    c.releaseAll();
    expect(brief(rec.take())).toEqual(['left-', 'KeyA-', 'ShiftLeft-']);
    c.releaseAll();
    expect(rec.take()).toEqual([]);
    expect(c.held).toEqual({ keys: [], buttons: [] });
  });

  it('repeats held keys but never sends an up without a down', () => {
    const { rec, send } = make();
    send({ t: 'key', code: 'KeyA', down: false }, { t: 'btn', b: 'right', down: false });
    expect(rec.take()).toEqual([]);
    send({ t: 'key', code: 'KeyA', down: true }, { t: 'key', code: 'KeyA', down: true }, { t: 'key', code: 'KeyA', down: false });
    expect(brief(rec.take())).toEqual(['KeyA+', 'KeyA+', 'KeyA-']);
  });

  it('presses a combo in order, releases in reverse, and leaves held modifiers alone', () => {
    const { rec, c, send } = make();
    send({ t: 'combo', codes: ['ControlLeft', 'ShiftLeft', 'Escape'] });
    expect(brief(rec.take())).toEqual(['ControlLeft+', 'ShiftLeft+', 'Escape+', 'Escape-', 'ShiftLeft-', 'ControlLeft-']);
    send({ t: 'key', code: 'ControlLeft', down: true }, { t: 'combo', codes: ['ControlLeft', 'KeyC'] });
    expect(brief(rec.take())).toEqual(['ControlLeft+', 'KeyC+', 'KeyC-']);
    expect(c.held.keys).toEqual(['ControlLeft']);
  });

  it('moves and presses in one step', () => {
    const { rec, send } = make(leftAbove);
    send({ t: 'btn', b: 'left', down: true, x: 1, y: 0 });
    expect(rec.take()).toEqual([{ t: 'move', px: -1, py: -300 }, { t: 'btn', b: 'left', down: true }]);
  });

  it('adds up fractions and keeps relative moves on the display', () => {
    const { rec, send } = make();
    send({ t: 'rel', dx: 0.4, dy: 0 }, { t: 'rel', dx: 0.4, dy: 0 });
    expect(rec.take()).toEqual([]);
    send({ t: 'rel', dx: 0.4, dy: -3 });
    expect(rec.take()).toEqual([{ t: 'move', px: 101, py: 97 }]);
    send({ t: 'rel', dx: 9999, dy: 9999 });
    expect(rec.take()).toEqual([{ t: 'move', px: 2559, py: 1439 }]);
  });

  it('converts the wheel to the Windows direction without losing small steps', () => {
    const { rec, send } = make();
    send({ t: 'wheel', dx: 0, dy: 120 }, { t: 'wheel', dx: 120, dy: 0 });
    expect(rec.take()).toEqual([{ t: 'wheel', axis: 'y', delta: -120 }, { t: 'wheel', axis: 'x', delta: 120 }]);
    for (let i = 0; i < 4; i++) send({ t: 'wheel', dx: 0, dy: 0.5 });
    expect(rec.take().reduce((n, a) => n + (a.t === 'wheel' ? a.delta : 0), 0)).toBe(-2);
  });

  describe('with several people', () => {
    const pair = () => {
      const rec = new Recorder();
      const device = new InputDevice(rec, () => 0);
      return { rec, a: device.controller(() => primary), b: device.controller(() => right) };
    };

    it('lets go only of what the one who leaves was holding', () => {
      const { rec, a, b } = pair();
      a.handle({ t: 'key', code: 'ShiftLeft', down: true });
      a.handle({ t: 'key', code: 'KeyA', down: true });
      b.handle({ t: 'key', code: 'ShiftLeft', down: true });
      b.handle({ t: 'key', code: 'KeyB', down: true });
      rec.take();
      a.close();
      expect(brief(rec.take())).toEqual(['KeyA-']);
      expect(b.held.keys).toEqual(['ShiftLeft', 'KeyB']);
      b.handle({ t: 'key', code: 'ShiftLeft', down: false });
      expect(brief(rec.take())).toEqual(['ShiftLeft-']);
    });

    it('does not let a shortcut of one lift the key that another holds', () => {
      const { rec, a, b } = pair();
      a.handle({ t: 'key', code: 'ControlLeft', down: true });
      b.handle({ t: 'combo', codes: ['ControlLeft', 'KeyC'] });
      expect(brief(rec.take())).toEqual(['ControlLeft+', 'KeyC+', 'KeyC-']);
    });

    it('turns the view of a game without a detour over the screen', () => {
      const { rec, a, b } = pair();
      a.handle({ t: 'move', x: 0.5, y: 0.5 });
      rec.take();
      a.handle({ t: 'rel', dx: 12, dy: -7, raw: true });
      expect(rec.take()).toEqual([{ t: 'push', dx: 12, dy: -7 }]);
      expect(toRawEvents([{ t: 'push', dx: 12, dy: -7 }], primary)).toEqual([{ k: 'mouse', dx: 12, dy: -7, flags: MOUSE.MOVE }]);
      a.handle({ t: 'btn', b: 'right', down: true });
      rec.take();
      b.handle({ t: 'rel', dx: 5, dy: 5, raw: true });
      expect(rec.take()).toEqual([]);
    });

    it('gives the mouse to whoever is pressing a button, but leaves the keyboards alone', () => {
      const { rec, a, b } = pair();
      a.handle({ t: 'btn', b: 'left', down: true, x: 0.5, y: 0.5 });
      rec.take();
      const all: InputMessage[] = [
        { t: 'move', x: 0, y: 0 }, { t: 'rel', dx: 50, dy: 0 }, { t: 'wheel', dx: 0, dy: 120 }, { t: 'btn', b: 'right', down: true }, { t: 'btn', b: 'left', down: false },
      ];
      for (const m of all) expect(b.handle(m)).toBe('ok');
      expect(rec.take()).toEqual([]);
      b.handle({ t: 'text', s: 'x' });
      expect(brief(rec.take())).toEqual(['text']);
      a.releaseAll();
      rec.take();
      b.handle({ t: 'move', x: 0, y: 0 });
      expect(rec.take()).toEqual([{ t: 'move', px: right.x, py: right.y }]);
    });
  });

  it('prints instead of injecting in dry mode', () => {
    const lines: string[] = [];
    const c = new InputDevice(new DryBackend((l) => lines.push(l), { cursorPos: () => null, ownWindowAt: () => false, ownWindowFocused: () => false })).controller(() => right);
    c.handle({ t: 'move', x: 0, y: 0 });
    c.handle({ t: 'rel', dx: 5, dy: 6 });
    c.handle({ t: 'key', code: 'KeyA', down: true });
    c.releaseAll();
    expect(lines).toEqual([
      'INPUT {"t":"move","px":2560,"py":120}', 'INPUT {"t":"move","px":2565,"py":126}',
      'INPUT {"t":"key","code":"KeyA","down":true,"scan":30,"ext":false}',
      'INPUT {"t":"key","code":"KeyA","down":false,"scan":30,"ext":false,"auto":true}',
    ]);
  });
});
