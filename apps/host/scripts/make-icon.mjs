// Draws the app icon and writes assets/icon.png, icon.ico and logo.svg. Run: node scripts/make-icon.mjs
// With a file as argument it also puts all sizes next to each other into that PNG, to look at.
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};
/** `channels` 3: without transparency, which is what the App Store wants. */
function png(width, height, rgba, channels = 4) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, channels === 4 ? 6 : 2, 0, 0, 0], 8);
  const line = width * channels + 1;
  const raw = Buffer.alloc(height * line);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.copy(raw, y * line + 1 + x * channels, (y * width + x) * 4, (y * width + x) * 4 + channels);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// The mark, on a grid of 16: a J of three bars, and the square it controls. No curves, no shades; every size falls on whole pixels.
const INK = [10, 10, 10], PAPER = [244, 244, 239], SIGNAL = [255, 75, 31];
const J = [[9, 3, 12, 13], [4, 10, 12, 13], [4, 8, 7, 13]];
const DOT = [4, 3, 7, 6];
const boxes = [[[0, 0, 16, 16], INK], ...J.map((r) => [r, PAPER]), [DOT, SIGNAL]];

/** RGBA. */
function draw(size) {
  const out = Buffer.alloc(size * size * 4, 255);
  for (const [r, color] of boxes) {
    const [left, top, right, bottom] = r.map((v) => Math.round((v * size) / 16));
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) out.set(color, (y * size + x) * 4);
  }
  return out;
}

/** What every Windows since XP reads: bottom-up BGRA, then a mask of one bit for whatever does not know transparency. */
function dib(size, rgba) {
  const head = Buffer.alloc(40);
  head.writeUInt32LE(40, 0);
  head.writeInt32LE(size, 4);
  head.writeInt32LE(size * 2, 8);
  head.writeUInt16LE(1, 12);
  head.writeUInt16LE(32, 14);
  const row = Math.ceil(size / 32) * 4;
  const color = Buffer.alloc(size * size * 4);
  const mask = Buffer.alloc(row * size);
  head.writeUInt32LE(color.length + mask.length, 20);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const from = (y * size + x) * 4;
      const line = size - 1 - y;
      color.set([rgba[from + 2], rgba[from + 1], rgba[from], rgba[from + 3]], (line * size + x) * 4);
      if (rgba[from + 3] < 128) mask[line * row + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([head, color, mask]);
}

const hex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
const svg = () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="crispEdges">${boxes.map(([[l, t, r, b], color]) => `<path fill="${hex(color)}" d="M${l} ${t}h${r - l}v${b - t}h${l - r}z"/>`).join('')}</svg>\n`;
/** For Android: the mark in the middle of `size`, one step of the grid `step` wide. */
const vector = (size, step, layers, dp = size) => {
  const at = (v) => size / 2 + (v - 8) * step;
  const path = ([rects, color]) => `    <path android:fillColor="${color}" android:pathData="${rects.map(([l, t, r, b]) => `M${at(l)},${at(t)}H${at(r)}V${at(b)}H${at(l)}Z`).join('')}" />\n`;
  return `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="${dp}dp" android:height="${dp}dp" android:viewportWidth="${size}" android:viewportHeight="${size}">\n${layers.map(path).join('')}</vector>\n`;
};

const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const images = sizes.map((s) => (s < 256 ? dib(s, draw(s)) : png(s, s, draw(s))));
const dirSize = 6 + 16 * sizes.length;
const header = Buffer.alloc(dirSize);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = dirSize;
sizes.forEach((s, i) => {
  const o = 6 + i * 16;
  header.set([s & 255, s & 255, 0, 0], o);
  header.writeUInt16LE(1, o + 4);
  header.writeUInt16LE(32, o + 6);
  header.writeUInt32LE(images[i].length, o + 8);
  header.writeUInt32LE(offset, o + 12);
  offset += images[i].length;
});
const assets = new URL('../assets/', import.meta.url);
mkdirSync(assets, { recursive: true });
writeFileSync(new URL('icon.ico', assets), Buffer.concat([header, ...images]));
writeFileSync(new URL('icon.png', assets), png(512, 512, draw(512)));
writeFileSync(new URL('logo.svg', assets), svg());
const android = new URL('../../../android/app/src/main/res/drawable/', import.meta.url);
writeFileSync(new URL('ic_background.xml', android), vector(108, 6.75, [[[[0, 0, 16, 16]], hex(INK)]]));
writeFileSync(new URL('ic_foreground.xml', android), vector(108, 5, [[J, hex(PAPER)], [[DOT], hex(SIGNAL)]]));
for (const [name, size, step] of [['ic_mono', 108, 5], ['ic_notification', 24, 2]]) writeFileSync(new URL(`${name}.xml`, android), vector(size, step, [[[...J, DOT], '#ffffff']]));
writeFileSync(new URL('../../../ios/App/Resources/Assets.xcassets/AppIcon.appiconset/icon-1024.png', import.meta.url), png(1024, 1024, draw(1024), 3));
const web = new URL('../../client/public/', import.meta.url);
writeFileSync(new URL('icon.svg', web), svg());
for (const [name, size] of [['apple-touch-icon', 180], ['icon-192', 192], ['icon-512', 512]]) writeFileSync(new URL(`${name}.png`, web), png(size, size, draw(size)));

if (process.argv[2]) {
  // On light and on dark, as it is and with every pixel enlarged.
  const [width, height] = [1310, 560];
  const sheet = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) sheet.set(Math.floor(i / width) < height / 2 ? [243, 243, 243, 255] : [32, 32, 32, 255], i * 4);
  for (const top of [0, height / 2]) {
    let left = 10;
    for (const [size, zoom] of [[16, 1], [20, 1], [24, 1], [32, 1], [48, 1], [16, 10], [20, 8], [24, 7], [32, 5], [128, 1], [256, 1]]) {
      const rgba = draw(size);
      for (let y = 0; y < size * zoom; y++) {
        for (let x = 0; x < size * zoom; x++) {
          const from = (Math.floor(y / zoom) * size + Math.floor(x / zoom)) * 4, to = ((top + 10 + y) * width + left + x) * 4;
          const alpha = rgba[from + 3] / 255;
          for (let c = 0; c < 3; c++) sheet[to + c] = Math.round(rgba[from + c] * alpha + sheet[to + c] * (1 - alpha));
        }
      }
      left += size * zoom + 10;
    }
  }
  writeFileSync(process.argv[2], png(width, height, sheet));
}
