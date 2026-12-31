/** By Perk of @jrydesk/i18n: lines on 24 x 24 points. */
export const PERK_ICONS: Record<'time' | 'desks' | 'people' | 'cast' | 'pads', string> = {
  time: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.500V12l3 2"/>',
  desks: '<path d="M3.500 4.500h12v9h-12z"/><path d="M18.500 9.500h2v10h-12v-3"/>',
  people: '<circle cx="9" cy="8" r="3.200"/><path d="M3 19c.4-3.400 2.800-5.200 6-5.200s5.600 1.800 6 5.200M15.500 5.200a3 3 0 0 1 0 5.700M17.500 14.300c2 .7 3.200 2.300 3.500 4.700"/>',
  cast: '<path d="M3.500 10.500v-5h17v14H13M3.500 18a2.500 2.500 0 0 1 2.500 2.500M3.500 14a6.500 6.500 0 0 1 6.500 6.500"/>',
  pads: '<path d="M7 7.500h10a4.800 4.800 0 0 1 0 9.500c-2 0-2.500-1.800-5-1.800S9 17 7 17a4.800 4.800 0 0 1 0-9.500zM8.200 10.500v3.400M6.500 12.200h3.400M15 13.200v.01M17.300 11.200v.01"/>',
};

const PIECES = 28;
/** Paper that falls once over `canvas` when something is unlocked, the same picture every time and as in the apps. Returns what ends it. */
export function letPaperFall(canvas: HTMLCanvasElement): () => void {
  const g = canvas.getContext('2d');
  if (!g || matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};
  const look = getComputedStyle(canvas);
  const tones = [1, 2, 3].map((n) => look.getPropertyValue(`--piece-${n}`).trim());
  const { clientWidth: width, clientHeight: height } = canvas;
  const scale = Math.min(2, devicePixelRatio || 1);
  canvas.width = width * scale;
  canvas.height = height * scale;
  const pieces = Array.from({ length: PIECES }, (_, i) => {
    const r = (n: number) => Math.abs(Math.sin((i + 1) * n) * 10_000) % 1;
    return { x: ((i + r(12.9)) / PIECES) * width, wait: 0.25 + r(78.2) * 0.7, time: 2 + r(37.7) * 1.4, turn: (r(4.1) - 0.5) * 5 * Math.PI, drift: (r(9.4) - 0.5) * 90, tone: tones[i % 3]! };
  });
  let start = 0;
  let next = 0;
  const draw = (now: number) => {
    start ||= now;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    let falling = false;
    for (const p of pieces) {
      const part = ((now - start) / 1000 - p.wait) / p.time;
      if (part >= 1) continue;
      falling = true;
      if (part <= 0) continue;
      g.setTransform(scale, 0, 0, scale, (p.x + p.drift * part) * scale, (part * (height + 14) - 14) * scale);
      g.rotate(p.turn * part);
      g.scale(1, Math.abs(Math.cos(part * 12)));
      g.globalAlpha = Math.min(1, (1 - part) * 4);
      g.fillStyle = p.tone;
      g.fillRect(-3.5, -5.5, 7, 11);
    }
    if (falling) next = requestAnimationFrame(draw);
  };
  next = requestAnimationFrame(draw);
  return () => cancelAnimationFrame(next);
}
