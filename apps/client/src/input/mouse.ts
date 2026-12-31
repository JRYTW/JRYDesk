import type { MouseButton } from '@jrydesk/protocol';

export type ButtonStep = { b: MouseButton; down: boolean } | { code: 'BrowserBack' | 'BrowserForward'; down: boolean };

/** Bits of MouseEvent.buttons. The thumb buttons have no message of their own, but Windows has keys that do the same. */
const BITS: [number, { b: MouseButton } | { code: 'BrowserBack' | 'BrowserForward' }][] = [
  [1, { b: 'left' }], [2, { b: 'right' }], [4, { b: 'middle' }], [8, { code: 'BrowserBack' }], [16, { code: 'BrowserForward' }],
];

/**
 * What changed between two values of MouseEvent.buttons. Pointer events announce only the first button that goes
 * down and the last that comes up; the ones in between are visible in `buttons` alone.
 */
export const buttonSteps = (before: number, now: number): ButtonStep[] =>
  BITS.flatMap(([bit, what]) => ((before ^ now) & bit ? [{ ...what, down: (now & bit) !== 0 }] : []));

export interface WheelInput {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  shiftKey: boolean;
  /** Chromium: 120 for a notch and fractions of it for precise wheels, positive is up. */
  wheelDeltaX?: number;
  wheelDeltaY?: number;
}

/** In units of 120 per notch, positive is down and right. `exact` trusts wheelDelta, whose scale differs between browsers. */
export function wheelSteps(e: WheelInput, exact: boolean): { dx: number; dy: number } {
  const k = e.deltaMode === 0 ? 1.2 : 40;
  let dx = e.deltaX * k;
  let dy = e.deltaY * k;
  if (exact && (e.wheelDeltaX || e.wheelDeltaY)) {
    dx = -(e.wheelDeltaX ?? 0);
    dy = -(e.wheelDeltaY ?? 0);
    // Chromium turns Shift+wheel sideways. The PC gets the Shift key too and decides for itself.
    if (e.shiftKey && dy === 0) [dx, dy] = [0, dx];
  }
  return { dx, dy };
}
