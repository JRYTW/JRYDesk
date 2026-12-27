// Writes vectors.json, the cases that src/protocol.cpp and src/main/service/protocol.ts must agree on.
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const hex = (...parts) => Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p) : Buffer.from(p)))).toString('hex');
const u32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24];
const u16 = (n) => [n & 255, n >> 8];
const input = (type, fields) => {
  const b = Buffer.alloc(40);
  b.writeUInt32LE(type, 0);
  for (const [kind, value, at] of fields) b[`write${kind}LE`](value, at);
  return b;
};
const move = input(0, [['Int32', 100, 8], ['Int32', -5, 12], ['UInt32', 0xc001, 20]]);
const wheel = input(0, [['Int32', -120, 16], ['UInt32', 0x0800, 20]]);
const key = input(1, [['UInt16', 0x1e, 10], ['UInt32', 0x0008, 12]]);
const extra = input(1, [['UInt16', 0x1e, 10], ['UInt32', 0x0008, 12], ['UInt32', 77, 16], ['UInt32', 0xffffffff, 24]]);
const b64 = (...b) => Buffer.concat(b).toString('base64');
const screen = { id: 1, name: '\\\\.\\DISPLAY1', x: -1920, y: 0, width: 1920, height: 1080, primary: true };
const state = { t: 'state', v: 1, version: '3.0.0', where: 'lock', session: 2, active: true, agent: true, screens: [screen] };

const vectors = {
  // Whole messages on the wire. `frames`: the direction in which pictures are allowed.
  headers: [
    { hex: hex(u32(12), 'J'), frames: false, size: 12, type: 74 },
    { hex: hex(u32(0), 'J'), frames: false, size: 0, type: 74 },
    { hex: hex(u32(1024 * 1024), 'J'), frames: false, size: 1024 * 1024, type: 74 },
    { hex: hex(u32(1024 * 1024 + 1), 'J'), frames: true, size: null },
    { hex: hex(u32(64 * 1024 * 1024), 'F'), frames: true, size: 64 * 1024 * 1024, type: 70 },
    { hex: hex(u32(64 * 1024 * 1024 + 1), 'F'), frames: true, size: null },
    { hex: hex(u32(64 * 1024 * 1024), 'F'), frames: false, size: null },
    { hex: hex(u32(0xffffffff), 'J'), frames: true, size: null },
    { hex: hex(u32(0xffffffff), 'F'), frames: true, size: null },
    { hex: hex(u32(9), 'Z'), frames: false, size: 9, type: 90 },
  ],
  // The start of an 'F' content of `size` bytes.
  frames: [
    { hex: hex(u16(16), u16(1), u32(3), u32(4), u32(2)), size: 16 + 12, frame: { screen: 3, width: 4, height: 2 } },
    { hex: hex(u16(20), u16(1), u32(3), u32(4), u32(2), u32(9)), size: 20 + 12, frame: { screen: 3, width: 4, height: 2 } },
    { hex: hex(u16(16), u16(1), u32(3), u32(4), u32(2)), size: 16 + 11, frame: null },
    { hex: hex(u16(16), u16(1), u32(3), u32(4), u32(2)), size: 16 + 13, frame: null },
    { hex: hex(u16(12), u16(1), u32(3), u32(4), u32(2)), size: 12 + 12, frame: null },
    { hex: hex(u16(16), u16(2), u32(3), u32(4), u32(2)), size: 16 + 12, frame: null },
    { hex: hex(u16(16), u16(1), u32(3), u32(3), u32(2)), size: 16 + 9, frame: null },
    { hex: hex(u16(16), u16(1), u32(3), u32(0), u32(2)), size: 16, frame: null },
    { hex: hex(u16(16), u16(1), u32(3), u32(0x80000000), u32(2)), size: 16, frame: null },
    { hex: hex(u16(16), u16(1), u32(3), u32(65536), u32(65536)), size: 16, frame: null },
    { hex: hex(u16(16), u16(1), u32(3)), size: 8, frame: null },
  ],
  fromHost: {
    valid: [
      { t: 'hello', version: '3.0.0', role: 'app' }, { t: 'hello', version: '3.0.0', role: 'prelogin', later: [1, { a: null }] },
      { t: 'watch', on: true }, { t: 'watch', on: false }, { t: 'watch', on: true, screens: [1, 4294967295] }, { t: 'watch', on: true, screens: [] },
      { t: 'next', screen: 1 }, { t: 'input', events: b64(move, wheel, key) }, { t: 'sas' },
      { t: 'power', action: 'restart' }, { t: 'power', action: 'shutdown' }, { t: 'store', blob: '' }, { t: 'store', blob: '「秘密」\n\u0001😀' }, { t: 'handoff', blob: 'x' },
      { t: 'privacy', id: 1, on: true, names: ['小明的 iPhone'] }, { t: 'privacy', id: 4294967295, on: true, names: [] }, { t: 'privacy', id: 2, on: true, names: Array(5).fill('😀'.repeat(64)) }, { t: 'privacy', id: 2, on: false },
    ].map((m) => JSON.stringify(m)),
    invalid: [
      '', '{', 'null', '[]', '"sas"', '{"t":"sas"} x', '{"t":"sas",}', "{'t':'sas'}", '{"t":1}', '{"t":"nothing"}', '{"t":"state"}', '{"t":"sas","x":"\\ud800"}',
      ...[
        { t: 'hello', version: '', role: 'app' }, { t: 'hello', version: '3.0.0', role: 'admin' }, { t: 'hello', version: 'x'.repeat(65), role: 'app' }, { t: 'hello', role: 'app' },
        { t: 'watch' }, { t: 'watch', on: 1 }, { t: 'watch', on: true, screens: [-1] }, { t: 'watch', on: true, screens: [1.5] }, { t: 'watch', on: true, screens: ['1'] },
        { t: 'watch', on: true, screens: Array(17).fill(1) }, { t: 'next' }, { t: 'next', screen: 4294967296 },
        { t: 'power', action: 'format' }, { t: 'power' }, { t: 'store' }, { t: 'store', blob: 1 }, { t: 'handoff', blob: '' }, { t: 'handoff', blob: 'x'.repeat(64_001) },
        { t: 'input', events: '' }, { t: 'input', events: 'AAAA' }, { t: 'input', events: `${b64(move).slice(0, -1)}!` }, { t: 'input', events: b64(move).slice(0, -4) },
        { t: 'privacy', on: true, names: ['x'] }, { t: 'privacy', id: 0, on: true, names: ['x'] }, { t: 'privacy', id: 1, names: ['x'] }, { t: 'privacy', id: 1, on: true }, { t: 'privacy', id: 1, on: 1, names: ['x'] },
        { t: 'privacy', id: 1, on: true, names: 'x' }, { t: 'privacy', id: 1, on: true, names: [1] }, { t: 'privacy', id: 1, on: true, names: ['x'.repeat(257)] }, { t: 'privacy', id: 1, on: true, names: Array(6).fill('x') },
        // Hardware input, unknown flags.
        { t: 'input', events: b64(input(2, [])) }, { t: 'input', events: b64(input(0, [['UInt32', 0x2001, 20]])) }, { t: 'input', events: b64(input(1, [['UInt32', 0x10, 12]])) },
      ].map((m) => JSON.stringify(m)),
      `{"t":"sas","deep":${'['.repeat(40)}${']'.repeat(40)}}`,
    ],
  },
  // `clean`: what is injected in the end, without time and extra information.
  input: { events: b64(extra), clean: key.toString('hex') },
  toHost: {
    valid: [
      state, { ...state, where: 'user', screens: [] }, { ...state, session: 4294967295, later: true }, { t: 'cursor', x: -5, y: 1079 }, { t: 'takeover' },
      { t: 'standdown', reason: 'app' }, { t: 'standdown', reason: 'something new' }, { t: 'store', blob: 'x' }, { t: 'handoff', blob: 'x' }, { t: 'inputFailed' }, { t: 'failed', what: 'sas' }, { t: 'failed', what: 'power' },
      { t: 'privacy', id: 1, what: 'on', above: true, touch: false }, { t: 'privacy', id: 1, what: 'exit' }, { t: 'privacy', id: 1, what: 'gone' }, { t: 'privacy', id: 1, what: 'refused', reason: 'capture' },
    ].map((m) => JSON.stringify(m)),
    invalid: [
      '', '[]', 'null', '{"t":"nothing"}',
      ...[
        { ...state, where: 'moon' }, { ...state, version: 3 }, { ...state, active: 'yes' }, { ...state, screens: null }, { ...state, screens: Array(17).fill(screen) },
        { ...state, screens: [{ ...screen, width: 0 }] }, { ...state, screens: [{ ...screen, x: 0.5 }] }, { ...state, screens: [{ ...screen, id: -1 }] }, { ...state, session: -1 },
        { t: 'cursor', x: 1 }, { t: 'cursor', x: 'a', y: 1 }, { t: 'standdown' }, { t: 'store', blob: 1 }, { t: 'handoff' }, { t: 'failed', what: 'x' },
        { t: 'privacy', what: 'on', above: true, touch: true }, { t: 'privacy', id: 1, what: 'on', above: true }, { t: 'privacy', id: 1, what: 'x' }, { t: 'privacy', id: 1, what: 'refused' }, { t: 'privacy', id: 1, what: 'refused', reason: 'x' },
      ].map((m) => JSON.stringify(m)),
    ],
  },
};
writeFileSync(path.join(import.meta.dirname, 'vectors.json'), `${JSON.stringify(vectors, null, 1)}\n`);
