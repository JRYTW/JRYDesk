import type { ViewTransform } from '../input/view.ts';
import { HIGHLIGHTER_WIDTH, type Pen } from '../input/pen.ts';

/** Shows fresh strokes at once and lets go of them when the video has caught up. */
export class Ink {
  private readonly canvas: HTMLCanvasElement;
  private readonly view: ViewTransform;
  private readonly pen: Pen;
  private readonly delay: () => number;
  private frame = 0;

  constructor(canvas: HTMLCanvasElement, view: ViewTransform, pen: Pen, delay: () => number) {
    this.canvas = canvas;
    this.view = view;
    this.pen = pen;
    this.delay = delay;
    pen.onInk = () => (this.frame ||= requestAnimationFrame(this.paint));
  }

  dispose(): void {
    this.pen.onInk = null;
    cancelAnimationFrame(this.frame);
  }

  private paint = (): void => {
    const { canvas, view } = this;
    const k = devicePixelRatio;
    const [w, h] = [Math.round(canvas.clientWidth * k), Math.round(canvas.clientHeight * k)];
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
    const g = canvas.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    g.scale(k, k);
    g.lineCap = g.lineJoin = 'round';
    const strokes = this.pen.echo(this.delay());
    for (const s of strokes) {
      g.globalAlpha = s.width >= HIGHLIGHTER_WIDTH ? 0.4 : 1;
      g.strokeStyle = s.color;
      g.lineWidth = Math.max(1, s.width * view.contentHeight);
      g.beginPath();
      s.points.forEach((p, i) => {
        const [x, y] = [view.left + p.x * view.contentWidth, view.top + p.y * view.contentHeight];
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      });
      // A dot is a line to where it already is.
      if (s.points.length === 1) g.lineTo(view.left + s.points[0]!.x * view.contentWidth, view.top + s.points[0]!.y * view.contentHeight);
      g.stroke();
    }
    this.frame = strokes.length ? requestAnimationFrame(this.paint) : 0;
  };
}
