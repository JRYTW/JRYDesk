import {
  LightBox, NIGHT, PALETTES, hand, leaf as leafPath, scene, sceneFor, type HandPart, type Palette, type Sheet as PaperSheet,
} from '@jrydesk/paper';
import { memo, useLayoutEffect, useMemo, useRef, type ButtonHTMLAttributes, type CSSProperties, type ReactNode, type Ref } from 'react';
import { useApp } from '../app.ts';
import { isCalm } from '../lib/look.ts';

const sizes = new WeakMap<Element, () => void>();
let observer: ResizeObserver | null = null;
function onResize(el: Element, fn: () => void): () => void {
  observer ??= new ResizeObserver((entries) => entries.forEach((e) => sizes.get(e.target)?.()));
  sizes.set(el, fn);
  observer.observe(el);
  return () => {
    observer!.unobserve(el);
    sizes.delete(el);
  };
}

/** The surface behind its parent element, which must be positioned and isolated (class `sheeted`). */
export const Cut = memo(function Cut({ round = 12 }: { round?: number }) {
  return <span className="cut" aria-hidden="true" style={{ '--round': `${round}px` } as CSSProperties} />;
});

interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** main: the one action of a screen. go: other important ones. stop: ends or deletes something. */
  kind?: 'main' | 'go' | 'stop' | 'plain';
  ref?: Ref<HTMLButtonElement>;
  children: ReactNode;
}

export function Btn({ kind = 'plain', className = '', type = 'button', children, ...rest }: BtnProps) {
  return (
    <button type={type} className={`btn ${kind === 'plain' ? '' : kind} ${className}`} {...rest}>
      <Cut round={9} />
      {children}
    </button>
  );
}

/** The light box of a computer, or the palm of JRYDesk itself. Night until someone answers; `level` is the height of the sun. */
export function Scene({ hostId, night, level, travel = 14 }: { hostId?: string; night: boolean; level: number; travel?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const box = useRef<{ light: LightBox; day: Palette } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    let shape = 0;
    let stop = () => {};
    const build = () => {
      const [cw, ch] = [el.clientWidth, el.clientHeight];
      // The frames are cut to fit; only another shape of the window needs new ones.
      if (!cw || !ch || Math.abs(Math.log(cw / ch / (shape || 1e-9))) < 0.16) return;
      shape = cw / ch;
      stop();
      const h = 300;
      const w = Math.round(h * shape);
      const made = hostId ? sceneFor(hostId, w, h) : { sheets: scene({ w, h, seed: 11, motif: 'palm', open: 0.96 }), palette: PALETTES[0]! };
      const light = new LightBox(made.sheets, night ? NIGHT : made.palette, { w, h, travel, shadow: Math.min(1.4, ch / h) });
      light.rise(level);
      el.replaceChildren(light.element);
      stop = isCalm() ? () => {} : light.followPointer();
      box.current = { light, day: made.palette };
    };
    build();
    const unwatch = onResize(el, build);
    return () => {
      unwatch();
      stop();
    };
  }, [hostId, travel]);
  useLayoutEffect(() => {
    box.current?.light.paint(night ? NIGHT : box.current.day);
    box.current?.light.rise(level);
  }, [night, level]);
  return <div className="scene" ref={ref} aria-hidden="true" />;
}

function drawSheets(sheets: readonly PaperSheet[], p: Palette, w: number, h: number): string {
  const canvas = document.createElement('canvas');
  const k = Math.min(3, Math.max(2, devicePixelRatio));
  canvas.width = w * k;
  canvas.height = h * k;
  const g = canvas.getContext('2d')!;
  g.scale(k, k);
  for (const s of sheets) {
    g.fillStyle = p[s.ink];
    // Canvas shadows ignore the scale.
    g.shadowColor = s.depth ? 'rgb(5 38 40 / .42)' : 'transparent';
    g.shadowOffsetY = (0.5 + s.depth * 3.2) * k;
    g.shadowBlur = (1 + s.depth * 7) * k;
    g.fill(new Path2D(s.d), s.hole ? 'evenodd' : 'nonzero');
  }
  return canvas.toDataURL('image/jpeg', 0.92);
}
const drawn = new Map<string, string>();

/** The desktop background of a computer; a drawn landscape while it is unknown. */
export function Cover({ hostId }: { hostId: string }) {
  const { storage } = useApp();
  const image = storage.cover(hostId);
  return image ? <img className="picture" src={`data:image/jpeg;base64,${image}`} alt="" draggable={false} /> : <Picture hostId={hostId} />;
}

/** The same landscape as a flat picture, drawn once. An image, because iOS empties every canvas when it restarts its graphics process. */
export const Picture = memo(function Picture({ hostId, night = false }: { hostId: string; night?: boolean }) {
  const src = useMemo(() => {
    const key = `${hostId}|${night}`;
    let made = drawn.get(key);
    if (!made) {
      const { sheets, palette } = sceneFor(hostId, 240, 150);
      drawn.set(key, (made = drawSheets(sheets, night ? NIGHT : palette, 240, 150)));
    }
    return made;
  }, [hostId, night]);
  return <img className="picture" src={src} alt="" decoding="sync" draggable={false} />;
});

/** A paper hand; its pointing finger, or the middle of several, is at the origin of the element. */
export function Hand({ fingers, spread = 0 }: { fingers: 1 | 2 | 3; spread?: number }) {
  const parts = useMemo(() => hand(fingers), [fingers]);
  const own = fingers * 2;
  const tips = parts.slice(-own);
  const draw = (p: HandPart, i: number) => <path key={i} d={p.d} className={`hand-${p.tone}`} />;
  return (
    <svg className="hand" viewBox="-60 -30 200 290" aria-hidden="true">
      <g className="hand-shadow">{parts.map(draw)}</g>
      {parts.slice(0, -own).map(draw)}
      {Array.from({ length: fingers }, (_, i) => (
        // Two fingers open and close from the knuckles.
        <g key={i} transform={fingers === 2 ? `rotate(${(i ? 1 : -1) * spread} ${i ? '18 66' : '-4 70'})` : undefined}>
          {tips.slice(i * 2, i * 2 + 2).map(draw)}
        </g>
      ))}
    </svg>
  );
}

/** One leaf of the fan, its root at the origin, pointing towards `angle`. The shadow falls down whatever the direction. */
export function LeafShape({ angle, length, width }: { angle: number; length: number; width: number }) {
  const d = leafPath(length, width);
  const turn = `rotate(${angle + 90})`;
  return (
    <svg className="leaf-shape" aria-hidden="true">
      {[6, 4, 2].map((dy, i) => (
        <path key={dy} d={d} transform={`translate(0 ${dy}) ${turn}`} className="leaf-shadow" strokeWidth={(3 - i) * 2 - 1} />
      ))}
      <path d={d} transform={turn} className="leaf-body" />
    </svg>
  );
}
