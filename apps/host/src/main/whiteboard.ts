import type { InkCommand } from '../shared/ipc.ts';
import type { Drawing } from './live-session.ts';

/** Where strokes become visible: windows above the desktop, or the made-up desktop of the tests. */
export interface Surface {
  send(display: string, c: InkCommand): void;
  /** Nothing is drawn on this display any more. */
  close(display: string): void;
}

interface Stroke { person: string; display: string; id: number; numbers: number; open: boolean }

/** Numbers that one person may have on the screen; hours of writing, and still quick to paint. */
export const MAX_NUMBERS = 200_000;
/** An empty window stays for a moment: making a new one for every stroke would keep the PC busy. */
const EMPTY_MS = 2000;

/** Whose strokes are where. The strokes themselves are kept by what shows them. */
export class Whiteboard {
  private strokes: Stroke[] = [];
  private readonly emptied = new Map<string, NodeJS.Timeout>();

  constructor(private readonly surface: Surface, private readonly changed: () => void) {}

  has(person?: string): boolean {
    return person === undefined ? this.strokes.length > 0 : this.strokes.some((s) => s.person === person);
  }

  /** False when this person has drawn too much. */
  handle(person: { id: string; name: string }, display: string, m: Drawing): boolean {
    const { id } = person;
    if (m.t === 'draw-clear') this.clear(id);
    else if (m.t === 'draw-undo') this.undo(id);
    else {
      const mine = this.strokes.filter((s) => s.person === id);
      if (mine.reduce((n, s) => n + s.numbers + 2, 0) + m.points.length > MAX_NUMBERS) return false;
      let stroke = mine.at(-1);
      const first = mine.length === 0;
      if (!stroke?.open || stroke.id !== m.id || stroke.display !== display) {
        if (m.points.length === 0) return true;
        this.strokes.push((stroke = { person: id, display, id: m.id, numbers: 0, open: true }));
      }
      stroke.numbers += m.points.length;
      stroke.open = !m.end;
      const { color, width, points, end } = m;
      this.surface.send(display, { c: 'stroke', person: id, name: person.name, id: m.id, color, width, points, end });
      if (first) this.changed();
    }
    return true;
  }

  private undo(person: string): void {
    const at = this.strokes.map((s) => s.person).lastIndexOf(person);
    if (at < 0) return;
    const { display } = this.strokes[at]!;
    this.surface.send(display, { c: 'undo', person });
    this.keep((_, i) => i !== at);
  }

  /** Everything this person drew, or everything there is. */
  clear(person?: string): void {
    if (!this.has(person)) return;
    for (const display of new Set(this.strokes.filter((s) => person === undefined || s.person === person).map((s) => s.display))) {
      this.surface.send(display, { c: 'clear', person: person ?? null });
    }
    this.keep((s) => person !== undefined && s.person !== person);
  }

  private keep(stays: (s: Stroke, index: number) => boolean): void {
    const before = new Set(this.strokes.map((s) => s.display));
    this.strokes = this.strokes.filter(stays);
    for (const display of before) if (!this.used(display) && !this.emptied.has(display)) this.emptied.set(display, setTimeout(() => this.closeEmpty(display), EMPTY_MS));
    this.changed();
  }

  private used(display: string): boolean {
    return this.strokes.some((s) => s.display === display);
  }

  /** Away with the empty window, unless someone has drawn again. */
  private closeEmpty(display: string): void {
    this.emptied.delete(display);
    if (!this.used(display)) this.surface.close(display);
  }
}
