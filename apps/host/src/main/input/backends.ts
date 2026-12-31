import { toAbsolute, type Point, type Rect } from './coords.ts';
import type { InputAction, InputBackend } from './controller.ts';
import { lookupKey } from './keymap.ts';
import { INPUT_SIZE, KEY, MOUSE, packInputs, type RawEvent } from './pack.ts';
import type { Win32 } from './winapi.ts';
import type { ServiceLink } from '../service/service-link.ts';

const BUTTONS = {
  left: [MOUSE.LEFTDOWN, MOUSE.LEFTUP],
  right: [MOUSE.RIGHTDOWN, MOUSE.RIGHTUP],
  middle: [MOUSE.MIDDLEDOWN, MOUSE.MIDDLEUP],
} as const;

const keyEvent = (scan: number, ext: boolean, down: boolean, vk?: number): RawEvent => ({
  k: 'key',
  scan,
  ...(vk ? { vk } : {}),
  flags: (vk ? 0 : KEY.SCANCODE) | (ext ? KEY.EXTENDED : 0) | (down ? 0 : KEY.UP),
});

function textEvents(s: string): RawEvent[] {
  const out: RawEvent[] = [];
  // for..of walks code points, so a surrogate pair stays together: both down, then both up.
  for (const ch of s.replace(/\r\n?/g, '\n')) {
    if (ch === '\n' || ch === '\t') {
      const k = lookupKey(ch === '\n' ? 'Enter' : 'Tab')!;
      out.push(keyEvent(k.scan, k.extended, true), keyEvent(k.scan, k.extended, false));
      continue;
    }
    const units = Array.from({ length: ch.length }, (_, i) => ch.charCodeAt(i));
    for (const scan of units) out.push({ k: 'key', scan, flags: KEY.UNICODE });
    for (const scan of units) out.push({ k: 'key', scan, flags: KEY.UNICODE | KEY.UP });
  }
  return out;
}

export function toRawEvents(actions: readonly InputAction[], virtual: Rect, swapButtons = false): RawEvent[] {
  return actions.flatMap((a): RawEvent[] => {
    switch (a.t) {
      case 'move': {
        const p = toAbsolute({ x: a.px, y: a.py }, virtual);
        return [{ k: 'mouse', dx: p.x, dy: p.y, flags: MOUSE.MOVE | MOUSE.ABSOLUTE | MOUSE.VIRTUALDESK }];
      }
      case 'push':
        return [{ k: 'mouse', dx: a.dx, dy: a.dy, flags: MOUSE.MOVE }];
      case 'btn': {
        const b = swapButtons && a.b !== 'middle' ? (a.b === 'left' ? 'right' : 'left') : a.b;
        return [{ k: 'mouse', flags: BUTTONS[b][a.down ? 0 : 1] }];
      }
      case 'wheel':
        return [{ k: 'mouse', data: a.delta, flags: a.axis === 'y' ? MOUSE.WHEEL : MOUSE.HWHEEL }];
      case 'key':
        return [keyEvent(a.scan, a.ext, a.down, a.vk)];
      case 'text':
        return textEvents(a.s);
    }
  });
}

export class Win32Backend implements InputBackend {
  constructor(private readonly api: Win32) {}

  inject(actions: readonly InputAction[]): boolean {
    const events = toRawEvents(actions, this.api.virtualScreen(), this.api.buttonsSwapped());
    if (events.length === 0) return true;
    return this.api.sendInput(packInputs(events), events.length, INPUT_SIZE) === events.length;
  }

  cursor(): Point | null {
    return this.api.cursorPos();
  }

  overOwnWindow(p: Point): boolean {
    return this.api.ownWindowAt(p);
  }

  ownWindowFocused(): boolean {
    return this.api.ownWindowFocused();
  }
}

/** E2E: prints instead of injecting, and keeps a pretend cursor so relative moves add up. */
export class DryBackend implements InputBackend {
  private pos: Point | null = null;

  constructor(
    private readonly print: (line: string) => void,
    private readonly api: Pick<Win32, 'cursorPos' | 'ownWindowAt' | 'ownWindowFocused'>,
    private readonly seen: (a: InputAction) => void = () => {},
  ) {}

  inject(actions: readonly InputAction[], auto = false): boolean {
    for (const a of actions) {
      if (a.t === 'move') this.pos = { x: a.px, y: a.py };
      else if (a.t === 'push' && this.pos) this.pos = { x: this.pos.x + a.dx, y: this.pos.y + a.dy };
      this.print(`INPUT ${JSON.stringify(auto ? { ...a, auto } : a)}`);
      this.seen(a);
    }
    return true;
  }

  cursor(): Point | null {
    return this.pos ?? this.api.cursorPos();
  }

  overOwnWindow(p: Point): boolean {
    return this.api.ownWindowAt(p);
  }

  ownWindowFocused(): boolean {
    return this.api.ownWindowFocused();
  }
}

/** Through the system service, which reaches every desktop and also programs with administrator rights. */
export class ServiceBackend implements InputBackend {
  private at: Point | null = null;

  constructor(private readonly link: Pick<ServiceLink, 'input' | 'on'>, private readonly virtual: () => Rect, private readonly swapped: () => boolean = () => false) {
    link.on('cursor', (x, y) => (this.at = { x, y }));
  }

  inject(actions: readonly InputAction[]): boolean {
    const events = toRawEvents(actions, this.virtual(), this.swapped());
    return events.length === 0 || this.link.input(packInputs(events));
  }

  cursor(): Point | null {
    return this.at;
  }

  overOwnWindow(): boolean {
    return false;
  }

  ownWindowFocused(): boolean {
    return false;
  }
}

/**
 * Everything goes through the service while there is one. Windows does not tell when it swallows input for a program with
 * administrator rights, so there is no way to try the direct one first.
 */
export class RoutedBackend implements InputBackend {
  constructor(
    private readonly direct: InputBackend,
    private readonly service: InputBackend,
    private readonly helped: () => boolean,
    /** Our own windows are not on the desktop that is shown. */
    private readonly hidden: () => boolean,
  ) {}

  inject(actions: readonly InputAction[], auto?: boolean): boolean {
    return (this.helped() ? this.service : this.direct).inject(actions, auto);
  }

  cursor(): Point | null {
    return (this.hidden() && this.helped() ? this.service : this.direct).cursor();
  }

  overOwnWindow(p: Point): boolean {
    return !this.hidden() && this.direct.overOwnWindow(p);
  }

  ownWindowFocused(): boolean {
    return !this.hidden() && this.direct.ownWindowFocused();
  }
}
