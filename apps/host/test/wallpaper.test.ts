import { describe, expect, it, vi } from 'vitest';
import { fitOf, readImageCache } from '../src/main/input/winapi.ts';
import { layout, paint, shrunk, type Fit } from '../src/main/wallpaper.ts';

vi.mock('electron', () => ({ nativeImage: {} }));

const screen = { x: 0, y: 0, width: 2560, height: 1440 };
const place = (fit: Fit, width: number, height: number, all = screen, on = screen) => {
  const r = layout({ width, height }, { fit, screen: on, all });
  // The part of the picture that shows, in its own pixels.
  const scale = { x: width / r.width, y: height / r.height };
  return { ...r, shows: [-r.x * scale.x, -r.y * scale.y, on.width * scale.x, on.height * scale.y].map((v) => Math.round(v) + 0) };
};

describe('where Windows puts the picture', () => {
  it('spans it over all monitors and shows the part of the primary one', () => {
    // 125 % beside 150 %, the second one 3 pixels lower: Wallpaper Engine draws exactly that size.
    const all = { x: 0, y: 0, width: 5120, height: 1603 };
    expect(place('span', 5120, 1603, all).shows).toEqual([0, 0, 2560, 1440]);
    // Half the size, and a picture of another shape, which is cut above and below.
    expect(place('span', 2560, 1602, { ...all, height: 1602 }).shows).toEqual([0, 401, 1280, 720]);
  });

  it('spans it with monitors to the left and above', () => {
    const all = { x: -1920, y: -300, width: 1920 + 2560, height: 1740 };
    expect(place('span', 4480, 1740, all).shows).toEqual([1920, 300, 2560, 1440]);
    expect(place('span', 4480, 1740, all)).toMatchObject({ x: -1920, y: -300, width: 4480, height: 1740 });
    // Wider than all monitors together: cut on both sides alike.
    expect(place('span', 6480, 1740, all).shows).toEqual([2920, 300, 2560, 1440]);
  });

  it('spans a picture over a single monitor like filling it', () => {
    expect(place('span', 1000, 1000)).toEqual(place('fill', 1000, 1000));
  });

  it('fills, fits, stretches, centres and tiles', () => {
    expect(place('fill', 1000, 1000)).toMatchObject({ x: 0, y: -560, width: 2560, height: 2560 });
    expect(place('fill', 5120, 1440)).toMatchObject({ x: -1280, y: 0, width: 5120, height: 1440 });
    expect(place('fit', 1000, 1000)).toMatchObject({ x: 560, y: 0, width: 1440, height: 1440 });
    expect(place('stretch', 1000, 1000)).toMatchObject({ x: 0, y: 0, width: 2560, height: 1440 });
    expect(place('center', 560, 440)).toMatchObject({ x: 1000, y: 500, width: 560, height: 440 });
    expect(place('center', 5120, 2880).shows).toEqual([1280, 720, 2560, 1440]);
    expect(place('tile', 100, 100)).toMatchObject({ x: 0, y: 0, width: 100, height: 100 });
  });

  it('does not care about the other monitors unless it spans', () => {
    const all = { x: -1920, y: -300, width: 9000, height: 3000 };
    for (const fit of ['fill', 'fit', 'stretch', 'center', 'tile'] as const) expect(place(fit, 700, 500, all)).toEqual(place(fit, 700, 500));
  });
});

it('keeps the shape of the monitor and covers the card', () => {
  expect(shrunk({ width: 2560, height: 1440 })).toMatchObject({ width: 711, height: 400 });
  expect(shrunk({ width: 1200, height: 1000 })).toMatchObject({ width: 640, height: 533 });
  expect(shrunk({ width: 5120, height: 1440 })).toMatchObject({ width: 1000, height: 281 });
  expect(shrunk({ width: 1080, height: 1920 })).toMatchObject({ width: 563, height: 1000 });
});

describe('painting', () => {
  const picture = (width: number, height: number, ...pixels: number[][]) => ({ width, height, bits: Uint8Array.from(pixels.flat()) });
  const [red, blue, none] = [[0, 0, 255, 255], [255, 0, 0, 255], [0, 0, 0, 0]];
  const colors = (b: Buffer) => Array.from({ length: b.length / 4 }, (_, i) => ({ '0,0,255,255': 'r', '255,0,0,255': 'b', '30,20,10,255': '.' })[b.subarray(i * 4, i * 4 + 4).join()] ?? '?').join('');

  it('puts the colour of the desktop around it and behind it', () => {
    const two = picture(2, 1, red, blue);
    expect(colors(paint({ width: 4, height: 2 }, two, { x: 1, y: 1 }, [10, 20, 30], false))).toBe('.....rb.');
    expect(colors(paint({ width: 2, height: 1 }, two, { x: -1, y: 0 }, [10, 20, 30], false))).toBe('b.');
    expect(colors(paint({ width: 2, height: 1 }, picture(2, 1, none, red), { x: 0, y: 0 }, [10, 20, 30], false))).toBe('.r');
    // Half transparent, premultiplied.
    expect([...paint({ width: 1, height: 1 }, picture(1, 1, [0, 0, 128, 128]), { x: 0, y: 0 }, [0, 0, 255], false)]).toEqual([127, 0, 128, 255]);
  });

  it('repeats a tile', () => {
    expect(colors(paint({ width: 5, height: 2 }, picture(2, 1, red, blue), { x: 0, y: 0 }, [10, 20, 30], true))).toBe('rbrbrrbrbr');
  });
});

it('reads what Windows stores', () => {
  expect(['10', '6', '2', '22', '0', ''].map((s) => fitOf(s, '0'))).toEqual(['fill', 'fit', 'stretch', 'span', 'center', 'center']);
  expect(fitOf('0', '1')).toBe('tile');
  const b = Buffer.alloc(800);
  b.set([0x7a, 0xc3, 1, 0]);
  b.write('C:\\圖片\\a.jpg', 24, 'utf16le');
  b.write('\\\\?\\DISPLAY#AUS1#5&1&0&UID1#{e6f07b5f}', 544, 'utf16le');
  expect(readImageCache(b)).toEqual({ file: 'C:\\圖片\\a.jpg', monitor: '\\\\?\\DISPLAY#AUS1#5&1&0&UID1#{e6f07b5f}' });
  expect(readImageCache(b.subarray(0, 600))).toBeNull();
  expect(readImageCache(Buffer.alloc(800))).toBeNull();
  expect(readImageCache(Buffer.alloc(0))).toBeNull();
});
