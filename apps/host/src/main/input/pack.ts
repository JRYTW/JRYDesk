/** Low-level events and their x64 INPUT encoding. */
export type RawEvent =
  | { k: 'mouse'; flags: number; dx?: number; dy?: number; data?: number }
  | { k: 'key'; flags: number; vk?: number; scan: number };

export const MOUSE = {
  MOVE: 0x0001, LEFTDOWN: 0x0002, LEFTUP: 0x0004, RIGHTDOWN: 0x0008, RIGHTUP: 0x0010,
  MIDDLEDOWN: 0x0020, MIDDLEUP: 0x0040, WHEEL: 0x0800, HWHEEL: 0x1000, VIRTUALDESK: 0x4000, ABSOLUTE: 0x8000,
} as const;
export const KEY = { EXTENDED: 0x0001, UP: 0x0002, UNICODE: 0x0004, SCANCODE: 0x0008 } as const;

export const INPUT_SIZE = 40;

/** INPUT: DWORD type, 4 bytes padding (the union holds a pointer), then a 32-byte union. */
export function packInputs(events: readonly RawEvent[]): Buffer {
  const buf = Buffer.alloc(events.length * INPUT_SIZE);
  events.forEach((e, i) => {
    const o = i * INPUT_SIZE;
    if (e.k === 'mouse') {
      buf.writeUInt32LE(0, o);
      buf.writeInt32LE(e.dx ?? 0, o + 8);
      buf.writeInt32LE(e.dy ?? 0, o + 12);
      buf.writeInt32LE(e.data ?? 0, o + 16);
      buf.writeUInt32LE(e.flags, o + 20);
    } else {
      buf.writeUInt32LE(1, o);
      buf.writeUInt16LE(e.vk ?? 0, o + 8);
      buf.writeUInt16LE(e.scan, o + 10);
      buf.writeUInt32LE(e.flags, o + 12);
    }
  });
  return buf;
}
