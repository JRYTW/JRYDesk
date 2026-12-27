import type { DisplayInfo } from '@jrydesk/protocol';
import type { FakeState } from '../shared/ipc.ts';
import { FakeClipboard } from './fake-clipboard.ts';
import type { InputAction } from './input/controller.ts';
import { contains, type Point, type Rect } from './input/coords.ts';
import type { Win32 } from './input/winapi.ts';
import type { DisplaySource } from './live-session.ts';

/** Tests may ask for a larger one, such as 2560x1440. */
const [W = 1920, H = 1080] = (process.env.JRYDESK_FAKE_SIZE ?? '').split('x').filter(Boolean).map(Number);
const DISPLAYS: { info: DisplayInfo; rect: Rect }[] = [
  { info: { id: 'fake-1', name: '測試螢幕 1', width: W, height: H, primary: true }, rect: { x: 0, y: 0, width: W, height: H } },
  { info: { id: 'fake-2', name: '測試螢幕 2', width: 1280, height: 1024, primary: false }, rect: { x: W, y: 0, width: 1280, height: 1024 } },
];
/** Where the picture shows a JRYDesk window, so that clients can see such a press being refused. */
export const FAKE_OWN_WINDOW: Rect = { x: 1604, y: 968, width: 300, height: 56 };
const PAUSE_BUTTON: Rect = { x: 1450, y: 606, width: 90, height: 36 };
const MAX_MARKS = 24;
const MAX_TEXT = 2000;

/** What the made-up desktop of JRYDESK_FAKE_SCREEN looks like after the input that dry mode swallowed. Drawn by renderer/rtc/fake.ts. */
export class FakeDesktop implements DisplaySource {
  readonly state: FakeState = { cursor: { x: 960, y: 540 }, buttons: [], marks: [], text: '', scroll: 0, paused: false, pause: PAUSE_BUTTON, own: FAKE_OWN_WINDOW };
  private readonly keys = new Set<string>();
  /** Ctrl+A was pressed: the next character replaces everything. */
  private selected = false;

  /** `print` gets a line for every change of the editor and the clipboard, so that tests can read them. */
  constructor(private readonly changed: (s: FakeState) => void, private readonly print: (line: string) => void, /** Never the real one. */ readonly clipboard = new FakeClipboard(print)) {}

  list(): DisplayInfo[] {
    return DISPLAYS.map((d) => ({ ...d.info }));
  }

  bounds(id: string): Rect | null {
    return DISPLAYS.find((d) => d.info.id === id)?.rect ?? null;
  }

  /** The user's own mouse and windows have nothing to do with this desktop. */
  readonly win32: Pick<Win32, 'cursorPos' | 'ownWindowAt' | 'ownWindowFocused'> = {
    cursorPos: () => this.state.cursor,
    ownWindowAt: (p: Point) => contains(FAKE_OWN_WINDOW, p),
    ownWindowFocused: () => false,
  };

  apply(a: InputAction): void {
    const s = this.state;
    switch (a.t) {
      case 'move':
        s.cursor = { x: a.px, y: a.py };
        break;
      case 'btn':
        s.buttons = a.down ? [...s.buttons, a.b] : s.buttons.filter((b) => b !== a.b);
        if (a.down && contains(PAUSE_BUTTON, s.cursor)) s.paused = !s.paused;
        if (a.down) s.marks = [...s.marks, { ...s.cursor, b: a.b }].slice(-MAX_MARKS);
        break;
      case 'wheel':
        if (a.axis === 'y') s.scroll = Math.max(0, s.scroll - a.delta);
        break;
      case 'text':
        this.type(a.s);
        break;
      case 'key':
        if (a.down) this.press(a.code);
        else this.keys.delete(a.code);
    }
    this.changed(s);
  }

  private held(...names: string[]): boolean {
    return names.some((n) => this.keys.has(`${n}Left`) || this.keys.has(`${n}Right`));
  }

  private press(code: string): void {
    this.keys.add(code);
    if (this.held('Control')) {
      if (code === 'KeyA') this.selected = true;
      else if (code === 'KeyC') void this.clipboard.write(this.state.text);
      else if (code === 'KeyV') this.type(this.clipboard.pasted);
      return;
    }
    if (this.held('Alt', 'Meta')) return;
    if (code === 'Backspace') this.edit((t) => (this.selected ? '' : [...t].slice(0, -1).join('')));
    else if (code === 'Enter' || code === 'NumpadEnter') this.type('\n');
    else if (code === 'Space') this.type(' ');
    else {
      const c = /^(?:Key|Digit|Numpad)([A-Z0-9])$/.exec(code)?.[1];
      if (c) this.type(this.held('Shift') ? c : c.toLowerCase());
    }
  }

  private type(s: string): void {
    this.edit((t) => (this.selected ? '' : t) + s.replace(/\r\n?/g, '\n'));
  }

  private edit(change: (text: string) => string): void {
    this.state.text = change(this.state.text).slice(-MAX_TEXT);
    this.selected = false;
    this.print(`FAKE_TEXT ${JSON.stringify(this.state.text)}`);
  }
}
