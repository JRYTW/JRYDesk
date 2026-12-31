import { formatSyncKey, newSyncKey, syncLink } from '@jrydesk/protocol';
import qr from 'qrcode';
import { expect, it } from 'vitest';
import { codeReader, scannedCode } from '../src/lib/qr.ts';
import { keepWanted, takeWanted } from '../src/lib/wanted.ts';

/** A code as a camera sees it: `size` pixels, a bit turned, light on dark if `dark`. */
function photo(text: string, size: number, turn = 0, dark = false): ImageData {
  const { size: n, data } = qr.create(text, { errorCorrectionLevel: 'M' }).modules;
  const pixels = new Uint8ClampedArray(size * size * 4);
  const [cos, sin, cell] = [Math.cos(turn), Math.sin(turn), (size * 0.6) / n];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const [dx, dy] = [x - size / 2, y - size / 2];
    const [cx, cy] = [Math.floor((dx * cos + dy * sin) / cell + n / 2), Math.floor((dy * cos - dx * sin) / cell + n / 2)];
    const on = cx >= 0 && cy >= 0 && cx < n && cy < n && !!data[cy * n + cx];
    pixels.fill(on !== dark ? 25 : 225, (y * size + x) * 4, (y * size + x) * 4 + 3);
    pixels[(y * size + x) * 4 + 3] = 255;
  }
  return { data: pixels, width: size, height: size, colorSpace: 'srgb' } as ImageData;
}

it('reads the code of a computer, turned and inverted as well', async () => {
  const read = await codeReader();
  const link = 'https://desk.example.com/#id=482915037&pw=k7m-2xq-9fd';
  for (const [size, turn, dark] of [[480, 0, false], [720, 0.35, false], [600, -1.2, true]] as const) expect(read(photo(link, size, turn, dark))).toBe(link);
  expect(read({ data: new Uint8ClampedArray(300 * 300 * 4).fill(200), width: 300, height: 300, colorSpace: 'srgb' } as ImageData)).toBeNull();
  expect(scannedCode(link)).toEqual({ computer: { hostId: '482915037', server: 'https://desk.example.com', password: 'k7m-2xq-9fd' } });
});

it('knows what a code is for, and takes no others', () => {
  const sync = syncLink('https://desk.example.com', newSyncKey());
  expect(scannedCode(sync)).toEqual({ sync });
  expect(scannedCode(sync, true)).toEqual({ sync });
  expect(scannedCode('https://desk.example.com/#id=482915037', true)).toBeNull();
  for (const other of ['https://example.com/', '482915037', formatSyncKey(newSyncKey()), 'WIFI:S:home;;', 'javascript:alert(1)//#id=482915037', '']) expect(scannedCode(other)).toBeNull();
});

it('remembers for a short time where somebody was going when they had to sign in', () => {
  const map = new Map<string, string>();
  const tab = { get: (k: string) => map.get(k) ?? null, set: (k: string, v: string | null) => void (v === null ? map.delete(k) : map.set(k, v)) };
  const wanted = { hostId: '482915037', password: 'k7m-2xq-9fd' };
  keepWanted(tab, wanted, 1000);
  expect(takeWanted(tab, 2000)).toEqual(wanted);
  expect(takeWanted(tab, 2000)).toBeNull();
  keepWanted(tab, wanted, 1000);
  expect(takeWanted(tab, 11 * 60_000 + 1000)).toBeNull();
  keepWanted(tab, null);
  expect(map.size).toBe(0);
});
