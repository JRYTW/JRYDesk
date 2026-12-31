import { HIGHLIGHTER_WIDTH } from '@jrydesk/protocol';
import type { InkCommand } from '../shared/ipc.ts';

type Ctx = CanvasRenderingContext2D;
interface Stroke { person: string; id: number; color: string; width: number; points: number[]; open: boolean }
interface Label { name: string; color: string; x: number; y: number; until: number }

const LABEL_MS = 2000;

/** Strokes on one display. Coordinates are 0..1, widths are fractions of the height. */
export class Ink {
  private strokes: Stroke[] = [];
  private readonly labels = new Map<string, Label>();
  /** Goes up with everything that changes the picture. */
  version = 0;

  apply(c: InkCommand, now: number): void {
    this.version++;
    if (c.c === 'clear') {
      this.strokes = this.strokes.filter((s) => c.person !== null && s.person !== c.person);
      if (c.person === null) this.labels.clear();
      else this.labels.delete(c.person);
      return;
    }
    if (c.c === 'undo') {
      const at = this.last(c.person);
      this.strokes = this.strokes.filter((_, i) => i !== at);
      this.labels.delete(c.person);
      return;
    }
    let s = this.strokes[this.last(c.person)];
    if (!s?.open || s.id !== c.id) this.strokes.push((s = { person: c.person, id: c.id, color: c.color, width: c.width, points: [], open: true }));
    s.points.push(...c.points);
    s.open = !c.end;
    const [x, y] = s.points.slice(-2);
    if (x !== undefined && y !== undefined) this.labels.set(c.person, { name: c.name, color: c.color, x, y, until: now + LABEL_MS });
  }

  private last(person: string): number {
    return this.strokes.map((s) => s.person).lastIndexOf(person);
  }

  /** Resolves to the time at which the picture changes by itself, or null. */
  paint(g: Ctx, width: number, height: number, now: number): number | null {
    g.save();
    g.lineCap = g.lineJoin = 'round';
    for (const s of this.strokes) {
      g.globalAlpha = s.width >= HIGHLIGHTER_WIDTH ? 0.4 : 1;
      g.strokeStyle = s.color;
      g.lineWidth = Math.max(1, s.width * height);
      g.beginPath();
      g.moveTo(s.points[0]! * width, s.points[1]! * height);
      // A dot is a line to where it already is.
      for (let i = s.points.length > 2 ? 2 : 0; i < s.points.length; i += 2) g.lineTo(s.points[i]! * width, s.points[i + 1]! * height);
      g.stroke();
    }
    g.globalAlpha = 1;
    let next: number | null = null;
    for (const [person, l] of this.labels) {
      if (l.until <= now) {
        this.labels.delete(person);
        this.version++;
        continue;
      }
      next = Math.min(next ?? Infinity, l.until);
      this.label(g, l, width, height);
    }
    g.restore();
    return next;
  }

  private label(g: Ctx, l: Label, width: number, height: number): void {
    const size = Math.max(13, Math.round(height / 60));
    g.font = `600 ${size}px "Segoe UI", "Microsoft JhengHei UI", sans-serif`;
    const w = Math.min(g.measureText(l.name).width, width / 3) + size * 1.2;
    const h = size * 1.7;
    const x = Math.min(Math.max(0, l.x * width + size), width - w);
    const y = Math.min(Math.max(0, l.y * height + size), height - h);
    g.shadowColor = 'rgb(0 0 0 / .35)';
    g.shadowBlur = size / 3;
    g.shadowOffsetY = 1;
    g.fillStyle = '#fffaf0';
    g.beginPath();
    g.roundRect(x, y, w, h, size / 3);
    g.fill();
    g.shadowColor = 'transparent';
    g.fillStyle = l.color;
    g.fillRect(x + size * 0.45, y + h - 3, w - size * 0.9, 2);
    g.fillStyle = '#25312f';
    g.textBaseline = 'middle';
    g.fillText(l.name, x + size * 0.6, y + h / 2, w - size * 1.2);
  }
}
