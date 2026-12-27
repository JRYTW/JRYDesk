import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { nativeImage, type NativeImage } from 'electron';
import { MAX_WALLPAPER_CHARS } from '@jrydesk/protocol';
import type { Rect } from './input/coords.ts';

export type Fit = 'fill' | 'fit' | 'stretch' | 'tile' | 'center' | 'span';
type Size = Pick<Rect, 'width' | 'height'>;

/** What the desktop of a monitor looks like without its icons. Physical pixels. */
export interface Backdrop {
  /** The picture; empty for a plain colour. */
  file: string;
  /** Name of the copy that Windows keeps of it, in the folder of the themes. */
  copy: string;
  fit: Fit;
  /** Red, green, blue around a picture that does not fill the screen. */
  color: [number, number, number];
  /** The monitor, and the rectangle around all of them. */
  screen: Rect;
  all: Rect;
}

const SIZE = { width: 640, height: 400 };
const MAX_SIDE = 1000;
const MAX_FILE = 60_000_000;
/** A very long picture would become a huge one on the way. */
const MAX_PIXELS = 40_000_000;

/** Where Windows puts the whole picture, as seen from the corner of the monitor; what lies outside of it does not show. */
export function layout(image: Size, { fit, screen, all }: Pick<Backdrop, 'fit' | 'screen' | 'all'>): Rect {
  const area = fit === 'span' ? all : screen;
  const [sx, sy] = [area.width / image.width, area.height / image.height];
  const scale = fit === 'fill' || fit === 'span' ? Math.max(sx, sy) : fit === 'fit' ? Math.min(sx, sy) : 1;
  const width = fit === 'stretch' ? area.width : image.width * scale;
  const height = fit === 'stretch' ? area.height : image.height * scale;
  if (fit === 'tile') return { x: 0, y: 0, width, height };
  return { x: area.x - screen.x + (area.width - width) / 2, y: area.y - screen.y + (area.height - height) / 2, width, height };
}

/** Covers the card in the lists, in the shape of the monitor. */
export function shrunk(screen: Size): Size & { scale: number } {
  const scale = Math.min(Math.max(SIZE.width / screen.width, SIZE.height / screen.height), MAX_SIDE / Math.max(screen.width, screen.height));
  return { width: Math.max(1, Math.round(screen.width * scale)), height: Math.max(1, Math.round(screen.height * scale)), scale };
}

/** Lays a picture (premultiplied BGRA) with its corner at `at` on a plain colour. */
export function paint(out: Size, picture: Size & { bits: Uint8Array }, at: { x: number; y: number }, color: Backdrop['color'], repeat: boolean): Buffer {
  const { width, height, bits } = picture;
  const [red, green, blue] = color;
  const result = Buffer.alloc(out.width * out.height * 4);
  for (let y = 0; y < out.height; y++) {
    const py = repeat ? y % height : y - at.y;
    for (let x = 0; x < out.width; x++) {
      const px = repeat ? x % width : x - at.x;
      const to = (y * out.width + x) * 4;
      const from = px >= 0 && px < width && py >= 0 && py < height ? (py * width + px) * 4 : -1;
      const under = from < 0 ? 1 : 1 - bits[from + 3]! / 255;
      result[to] = (from < 0 ? 0 : bits[from]!) + blue * under;
      result[to + 1] = (from < 0 ? 0 : bits[from + 1]!) + green * under;
      result[to + 2] = (from < 0 ? 0 : bits[from + 2]!) + red * under;
      result[to + 3] = 255;
    }
  }
  return result;
}

function shrink(image: NativeImage, backdrop: Backdrop): string | null {
  const size = image.getSize();
  if (size.width < 1 || size.height < 1) return null;
  const { scale, ...out } = shrunk(backdrop.screen);
  const place = layout(size, backdrop);
  const whole = { width: Math.max(1, Math.round(place.width * scale)), height: Math.max(1, Math.round(place.height * scale)) };
  if (whole.width * whole.height > MAX_PIXELS) return null;
  const small = image.resize({ ...whole, quality: 'good' });
  const at = { x: Math.round(place.x * scale), y: Math.round(place.y * scale) };
  const bits = paint(out, { ...whole, bits: small.toBitmap() }, at, backdrop.color, backdrop.fit === 'tile');
  const picture = nativeImage.createFromBitmap(bits, out);
  for (const quality of [76, 60, 42, 25]) {
    const s = picture.toJPEG(quality).toString('base64');
    if (s.length <= MAX_WALLPAPER_CHARS) return s;
  }
  return null;
}

/** What the primary monitor of this PC shows behind everything, small, as base64 JPEG; '' when there is no picture. */
export class Wallpaper {
  private last: { key: string; image: string } | null = null;

  constructor(
    private readonly backdrop: () => Backdrop,
    private readonly themes = path.join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Themes'),
  ) {}

  async read(): Promise<string> {
    let b: Backdrop;
    try {
      b = this.backdrop();
    } catch {
      return '';
    }
    if (!b.file || b.screen.width < 1 || b.screen.height < 1) return '';
    // What Windows made of it comes second: it may be older, but is never of a kind that cannot be read here.
    for (const file of [b.file, path.join(this.themes, b.copy)]) {
      const s = await fs.promises.stat(file).catch(() => null);
      if (!s?.isFile() || s.size > MAX_FILE) continue;
      const key = JSON.stringify([file, s.mtimeMs, s.size, b]);
      if (this.last?.key === key) return this.last.image;
      const data = await fs.promises.readFile(file).catch(() => null);
      const image = data && shrink(nativeImage.createFromBuffer(data), b);
      if (!image) continue;
      this.last = { key, image };
      return image;
    }
    return '';
  }
}

/** For tests, on a PC whose own background is nobody's business. */
export function fakeWallpaper(): string {
  const { width, height } = SIZE;
  const bits = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) bits.set([200 - (y >> 2), 90 + (x >> 3), 40 + (y >> 2), 255], (y * width + x) * 4);
  return nativeImage.createFromBitmap(bits, SIZE).toJPEG(70).toString('base64');
}

/** The backgrounds of the computers that this one controls, one file each. */
export class Covers {
  constructor(private readonly dir: string) {}

  private file(key: string): string {
    return path.join(this.dir, `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.jpg`);
  }

  async save(key: string, image: string): Promise<void> {
    if (!image) return this.remove(key);
    await fs.promises.mkdir(this.dir, { recursive: true });
    await fs.promises.writeFile(this.file(key), Buffer.from(image, 'base64'));
  }

  /** base64 */
  async read(key: string): Promise<string | null> {
    return fs.promises.readFile(this.file(key)).then((b) => b.toString('base64'), () => null);
  }

  remove(key: string): Promise<void> {
    return fs.promises.rm(this.file(key), { force: true });
  }
}
