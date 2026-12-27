import type { Palette, Sheet } from './scene.ts';

const NS = 'http://www.w3.org/2000/svg';
const el = <K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string> = {}): SVGElementTagNameMap[K] => {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};

/** `cut`: wandering edge and shadow for sheets. `hole`: letters cut through a sheet. Call once per page. */
export function installFilters(): void {
  if (document.getElementById('paper-filters')) return;
  const svg = el('svg', { id: 'paper-filters', width: '0', height: '0', 'aria-hidden': 'true' });
  svg.style.position = 'absolute';
  const add = (parent: Element, name: string, attrs: Record<string, string>) => {
    const e = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    parent.append(e);
    return e;
  };
  const region = { x: '-15%', y: '-30%', width: '130%', height: '175%', 'color-interpolation-filters': 'sRGB' };

  const cut = (id: string, scale: string, shadows: [string, string, string][]) => {
    const f = add(svg, 'filter', { id, ...region });
    add(f, 'feTurbulence', { type: 'fractalNoise', baseFrequency: '.028', numOctaves: '2', seed: '8', result: 'noise' });
    add(f, 'feDisplacementMap', { in: 'SourceGraphic', in2: 'noise', scale, xChannelSelector: 'R', yChannelSelector: 'G', result: 'sheet' });
    shadows.forEach(([dy, blur, alpha], i) => {
      add(f, 'feGaussianBlur', { in: 'sheet', stdDeviation: blur, result: `b${i}` });
      add(f, 'feOffset', { in: `b${i}`, dy, result: `o${i}` });
      add(f, 'feColorMatrix', { in: `o${i}`, type: 'matrix', values: `0 0 0 0 .03  0 0 0 0 .14  0 0 0 0 .15  0 0 0 ${alpha} 0`, result: `s${i}` });
    });
    const m = add(f, 'feMerge', {});
    for (let i = shadows.length - 1; i >= 0; i--) add(m, 'feMergeNode', { in: `s${i}` });
    add(m, 'feMergeNode', { in: 'sheet' });
  };
  cut('cut', '6', [['1', '.8', '.3'], ['5', '6', '.2']]);
  cut('cut-small', '3.5', [['1', '.6', '.32'], ['2.5', '2.4', '.2']]);

  const hole = add(svg, 'filter', { id: 'hole', x: '-5%', y: '-10%', width: '110%', height: '125%', 'color-interpolation-filters': 'sRGB' });
  add(hole, 'feOffset', { in: 'SourceAlpha', dy: '2.6', dx: '.8', result: 'o' });
  add(hole, 'feGaussianBlur', { in: 'o', stdDeviation: '1.3', result: 'b' });
  add(hole, 'feComposite', { in: 'SourceAlpha', in2: 'b', operator: 'out', result: 'edge' });
  add(hole, 'feColorMatrix', { in: 'edge', type: 'matrix', values: '0 0 0 0 .1  0 0 0 0 .05  0 0 0 0 .02  0 0 0 .62 0', result: 'shade' });
  add(hole, 'feOffset', { in: 'SourceAlpha', dy: '1', result: 'lo' });
  add(hole, 'feComposite', { in: 'lo', in2: 'SourceAlpha', operator: 'out', result: 'rim' });
  add(hole, 'feColorMatrix', { in: 'rim', type: 'matrix', values: '0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .5 0', result: 'light' });
  const m = add(hole, 'feMerge', {});
  for (const n of ['light', 'SourceGraphic', 'shade']) add(m, 'feMergeNode', { in: n });
  document.body.prepend(svg);
}

const shadow = (depth: number, k: number) => (depth ? `drop-shadow(0 ${((0.8 + depth * 6) * k).toFixed(1)}px ${((1 + depth * 7) * k).toFixed(1)}px rgb(5 38 40 / .42))` : 'none');

function sheetPath(s: Sheet, p: Palette): SVGPathElement {
  const path = el('path', { d: s.d, 'data-ink': s.ink });
  if (s.hole) path.setAttribute('fill-rule', 'evenodd');
  path.style.fill = p[s.ink];
  return path;
}

/** One flat picture: for the tiles of a list. */
export function picture(sheets: readonly Sheet[], p: Palette, w: number, h: number, k = 0.55): SVGSVGElement {
  const svg = el('svg', { viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: 'xMidYMid slice', 'aria-hidden': 'true', class: 'paper-picture' });
  for (const s of sheets) {
    const path = sheetPath(s, p);
    path.style.filter = shadow(s.depth, k);
    path.style.setProperty('--depth', String(s.depth));
    svg.append(path);
  }
  return svg;
}

export interface LightBoxOptions { w: number; h: number; /** px the nearest sheet travels */ travel?: number; shadow?: number }

/** The living picture: every sheet is a layer of its own, moved by the pointer or by tilting the device. */
export class LightBox {
  readonly element = document.createElement('div');
  private readonly layers: { box: SVGSVGElement; path: SVGPathElement; s: Sheet }[] = [];
  private readonly travel: number;
  private readonly system = matchMedia('(prefers-reduced-motion: reduce)');
  /** Asked for in the system or in the looks of the program. */
  private get calm() {
    return { matches: this.system.matches || document.documentElement.hasAttribute('data-calm') };
  }
  private target = { x: 0, y: 0 };
  private now = { x: 0, y: 0 };
  private frame = 0;

  constructor(sheets: readonly Sheet[], p: Palette, o: LightBoxOptions) {
    this.travel = o.travel ?? 16;
    this.element.className = 'lightbox';
    this.element.setAttribute('aria-hidden', 'true');
    for (const s of sheets) {
      const box = el('svg', { viewBox: `0 0 ${o.w} ${o.h}`, preserveAspectRatio: 'xMidYMid slice' });
      const path = sheetPath(s, p);
      path.style.transition = 'fill 1.4s ease';
      box.style.filter = shadow(s.depth, o.shadow ?? 1);
      if (s.role) box.classList.add(`is-${s.role}`);
      box.append(path);
      this.element.append(box);
      this.layers.push({ box, path, s });
    }
  }

  paint(p: Palette): void {
    for (const { path, s } of this.layers) path.style.fill = p[s.ink];
  }

  /** 0 is below the horizon, 1 is up. */
  rise(level: number): void {
    this.element.style.setProperty('--rise', String(level));
  }

  /** x and y from -1 to 1. */
  look(x: number, y: number): void {
    if (this.calm.matches) return;
    this.target = { x, y };
    this.frame ||= requestAnimationFrame(this.step);
  }

  followPointer(area: HTMLElement | Window = window): () => void {
    const move = (e: Event) => {
      const { clientX, clientY } = e as PointerEvent;
      const r = this.element.getBoundingClientRect();
      const clamp = (v: number) => Math.max(-1, Math.min(1, v));
      this.look(clamp((clientX - r.left - r.width / 2) / innerWidth * 2), clamp((clientY - r.top - r.height / 2) / innerHeight * 2));
    };
    const rest = () => this.look(0, 0);
    area.addEventListener('pointermove', move, { passive: true });
    document.documentElement.addEventListener('pointerleave', rest);
    return () => {
      area.removeEventListener('pointermove', move);
      document.documentElement.removeEventListener('pointerleave', rest);
      cancelAnimationFrame(this.frame);
    };
  }

  private readonly step = (): void => {
    const [dx, dy] = [this.target.x - this.now.x, this.target.y - this.now.y];
    this.now = { x: this.now.x + dx * 0.09, y: this.now.y + dy * 0.09 };
    for (const { box, s } of this.layers) {
      // Near sheets run ahead of far ones, as in a real box that is turned in the hand.
      const k = -this.travel * (s.depth - 0.35);
      box.style.setProperty('--px', `${(this.now.x * k).toFixed(2)}px`);
      box.style.setProperty('--py', `${(this.now.y * k * 0.7).toFixed(2)}px`);
    }
    this.frame = Math.hypot(dx, dy) > 0.002 ? requestAnimationFrame(this.step) : 0;
  };
}
