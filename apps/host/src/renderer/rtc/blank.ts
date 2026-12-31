export type Sight = 'ok' | 'black' | 'none';

/** Darker than this everywhere: no theme and no wallpaper is, but a capture that shows nothing. */
const DARK = 6;
const LOOKS = 3;
const NONE_AFTER = 5;

/** Is there a picture at all? Says so once for every capture; one dark moment is not enough. */
export class PictureWatch {
  private seconds = 0;
  private dark = 0;
  private told = false;

  restart(): void {
    [this.seconds, this.dark, this.told] = [0, 0, false];
  }

  get open(): boolean {
    return !this.told;
  }

  /** Once per second. `frames`: since the last time; `light`: brightest part of the picture, null when nobody could look. */
  add(frames: number, light: number | null): Sight | null {
    if (this.told) return null;
    this.seconds++;
    if (light !== null) this.dark = light <= DARK ? this.dark + 1 : 0;
    if (light !== null && light > DARK) return this.tell('ok');
    if (this.dark >= LOOKS) return this.tell('black');
    if (frames > 0 && light === null) this.seconds = Math.min(this.seconds, NONE_AFTER - 1);
    return this.seconds >= NONE_AFTER && this.dark === 0 ? this.tell('none') : null;
  }

  private tell(s: Sight): Sight {
    this.told = true;
    return s;
  }
}

const small = new OffscreenCanvas(32, 18);

/** The brightest part, 0 to 255, of a copy of 32 × 18 points that is thrown away at once. */
export async function lightOf(track: MediaStreamTrack): Promise<number | null> {
  const grab = new (globalThis as unknown as { ImageCapture: new (t: MediaStreamTrack) => { grabFrame(): Promise<ImageBitmap> } }).ImageCapture(track).grabFrame();
  const image = await Promise.race([grab, new Promise<null>((r) => setTimeout(r, 800, null))]).catch(() => null);
  if (!image) return null;
  const c = small.getContext('2d', { willReadFrequently: true })!;
  c.drawImage(image, 0, 0, small.width, small.height);
  image.close();
  const { data } = c.getImageData(0, 0, small.width, small.height);
  let light = 0;
  for (let i = 0; i < data.length; i++) if (i % 4 !== 3) light = Math.max(light, data[i]!);
  return light;
}
