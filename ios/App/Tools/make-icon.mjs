// Draws the app icon: the mark of the app, cut from paper in front of the sun. Run: node ios/App/Tools/make-icon.mjs
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const SIZE = 1024;
const SCALE = 0.94;
const FINGERS = [[-68, 25], [-35, 35], [0, 40], [35, 35], [68, 25]].map(([deg, len]) => {
  const a = (deg * Math.PI) / 180;
  const at = (r) => [50 + Math.sin(a) * r, 66 - Math.cos(a) * r];
  return { from: at(16), to: at(len + 3), w: 8 };
});
const DESK = { from: [27, 78], to: [73, 78], w: 7 };

const capsule = (x, y, { from: [ax, ay], to: [bx, by], w }) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy) - w / 2;
};

const raw = Buffer.alloc((SIZE * 3 + 1) * SIZE);
const px = 100 / SIZE / SCALE;
for (let j = 0; j < SIZE; j++) {
  for (let i = 0; i < SIZE; i++) {
    const x = 50 + ((i + 0.5) / SIZE - 0.5) * (100 / SCALE);
    const y = 50 + ((j + 0.5) / SIZE - 0.5) * (100 / SCALE);
    let c = [15, 94, 78];
    const blend = (d, col) => {
      const a = Math.max(0, Math.min(1, 0.5 - d / px));
      c = c.map((v, n) => v * (1 - a) + col[n] * a);
    };
    // A sheet and the soft shadow it throws on the ones below it.
    const sheet = (shape, col, lift) => {
      const a = 0.42 * Math.max(0, Math.min(1, 0.5 - shape(x, y - lift) / (lift * 2.4))) ** 1.5;
      c = c.map((v, n) => v * (1 - a) + [5, 38, 40][n] * a);
      blend(shape(x, y), col);
    };
    const disc = (r) => (px, py) => Math.hypot(px - 50, py - 47) - r;
    sheet(disc(37), [35, 128, 109], 1.2);
    sheet(disc(27), [255, 133, 82], 1.2);
    sheet((px, py) => Math.min(...FINGERS.map((f) => capsule(px, py, f))), [255, 250, 240], 1.6);
    sheet((px, py) => capsule(px, py, DESK), [255, 194, 77], 1.6);
    raw.set(c.map(Math.round), j * (SIZE * 3 + 1) + 1 + i * 3);
  }
}

const table = Array.from({ length: 256 }, (_, n) => {
  for (let b = 0; b < 8; b++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc = (buf) => (buf.reduce((r, b) => table[(r ^ b) & 255] ^ (r >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc(body), body.length + 4);
  return out;
};
const head = Buffer.alloc(13);
head.writeUInt32BE(SIZE, 0);
head.writeUInt32BE(SIZE, 4);
head.set([8, 2, 0, 0, 0], 8); // 8-bit RGB: App icons must not have an alpha channel.
writeFileSync(
  new URL('../Resources/Assets.xcassets/AppIcon.appiconset/icon-1024.png', import.meta.url),
  Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]),
);
