import '../look.ts';
import type { DrawApi } from '../../shared/ipc.ts';
import { Ink } from '../ink.ts';

declare global {
  interface Window { draw: DrawApi }
}

const canvas = document.getElementById('ink') as HTMLCanvasElement;
const g = canvas.getContext('2d')!;
const ink = new Ink();
let frame = 0;
let timer = 0;

function paint(): void {
  frame = 0;
  const [w, h] = [Math.round(innerWidth * devicePixelRatio), Math.round(innerHeight * devicePixelRatio)];
  if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
  else g.clearRect(0, 0, w, h);
  const next = ink.paint(g, w, h, Date.now());
  clearTimeout(timer);
  if (next !== null) timer = window.setTimeout(later, next - Date.now() + 10);
}
const later = () => void (frame ||= requestAnimationFrame(paint));

window.draw.onInk((c) => {
  ink.apply(c, Date.now());
  later();
});
addEventListener('resize', later);
window.draw.ready();
