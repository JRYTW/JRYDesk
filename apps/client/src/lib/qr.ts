import { parseDeskAddress, parseSyncLink, type DeskAddress } from '@jrydesk/protocol';

/** What a code of this product leads to. */
export type ScannedCode = { computer: DeskAddress } | { sync: string };

/** Null for any other code. `syncOnly`: a computer is wrong here. */
export function scannedCode(text: string, syncOnly = false): ScannedCode | null {
  if (parseSyncLink(text)) return { sync: text };
  // Codes of this product always carry the server.
  const computer = syncOnly ? null : parseDeskAddress(text);
  return computer?.server ? { computer } : null;
}

export type ReadCode = (image: ImageData) => string | null;

/** Only loaded when somebody scans. Safari has nothing of its own for this. */
export async function codeReader(): Promise<ReadCode> {
  const { default: jsQR } = await import('jsqr');
  return ({ data, width, height }) => jsQR(data, width, height, { inversionAttempts: 'attemptBoth' })?.data || null;
}

/** The middle of a picture, small enough to be searched several times a second. */
export function middleOf(canvas: HTMLCanvasElement, from: CanvasImageSource, width: number, height: number, part: number, size: number): ImageData | null {
  const side = Math.min(width, height) * part;
  if (!side) return null;
  const to = Math.min(size, Math.round(side));
  canvas.width = canvas.height = to;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(from, (width - side) / 2, (height - side) / 2, side, side, 0, 0, to, to);
  return g.getImageData(0, 0, to, to);
}
