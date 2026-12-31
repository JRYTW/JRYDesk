import { capsule, closed, polygon } from './shapes.ts';

export interface HandPart { d: string; tone: 'skin' | 'shade' | 'nail' | 'cuff' | 'cuff2' }

/**
 * A hand cut from paper, seen from above. The tip of the pointing finger, or the middle of several, is at (0, 0);
 * the arm leaves towards the lower right. `fingers` is how many touch the screen.
 */
export function hand(fingers: 1 | 2 | 3): HandPart[] {
  const down: [number, number][] = fingers === 1 ? [[0, 0]] : fingers === 2 ? [[-13, 3], [13, -3]] : [[-25, 9], [0, 0], [25, 3]];
  const parts: HandPart[] = [];
  // Arm and sleeve first, then the palm over it, the curled fingers and the pointing ones on top.
  parts.push({ d: capsule(38, 118, 70, 190, 27, 30), tone: 'skin' });
  parts.push({ d: polygon([[26, 158], [84, 132], [122, 222], [62, 250]]), tone: 'cuff' });
  parts.push({ d: polygon([[22, 150], [82, 123], [91, 145], [31, 172]]), tone: 'cuff2' });
  parts.push({ d: capsule(-14, 92, -31, 62, 13, 11), tone: 'shade' });
  parts.push({ d: closed([[-20, 74], [2, 56], [34, 54], [57, 72], [66, 104], [54, 134], [24, 138], [-4, 118]]), tone: 'skin' });
  const roots: [number, number][] = fingers === 1 ? [[4, 70]] : fingers === 2 ? [[-4, 70], [18, 66]] : [[-8, 72], [14, 64], [36, 68]];
  const curled = [[14, 62], [32, 64], [50, 74]].slice(fingers - 1) as [number, number][];
  for (const [x, y] of curled) parts.push({ d: capsule(x, y, x + 5, y + 22, 11.5, 10.5), tone: 'shade' });
  down.forEach(([x, y], i) => {
    parts.push({ d: capsule(roots[i]![0], roots[i]![1], x + 1, y + 10, 12.5, 10.5), tone: 'skin' });
    parts.push({ d: capsule(x + 0.6, y + 8, x + 0.3, y + 4, 5.6, 5), tone: 'nail' });
  });
  return parts;
}
