import { expect, test } from 'vitest';
import { dropSet, newPad, nextId, NO_PADS, PadHands, readPads, saveSet, starter, stickKeys, usedSet, useSet } from '../src/input/pads.ts';

test('what is stored comes back, and nonsense does not', () => {
  const set = starter(1, '動作遊戲', false);
  const book = useSet(saveSet(NO_PADS, set), '123456789', 1);
  expect(readPads(JSON.parse(JSON.stringify(book)))).toEqual(book);
  expect(usedSet(book, '123456789')).toBe(set);
  expect(usedSet(useSet(book, '123456789', null), '123456789')).toBeNull();
  expect(dropSet(book, 1)).toEqual(NO_PADS);
  expect(readPads(null)).toEqual(NO_PADS);
  expect(readPads({ sets: [{ id: 2, name: 'a', pads: [{ id: 1, kind: 'x' }, { id: 3, kind: 'stick', x: 9, y: -1, size: 1, codes: ['KeyW'] }] }, { id: 0 }], used: { a: 9 } })).toEqual({
    sets: [{ id: 2, name: 'a', opacity: 0.6, pads: [newPad(3, 'stick', 1, 0, { size: 36 })] }], used: {},
  });
  expect(nextId(set.pads)).toBe(set.pads.length + 1);
});

test('a stick has eight directions', () => {
  expect(stickKeys(0.1, 0.1)).toEqual([false, false, false, false]);
  expect(stickKeys(0, -1)).toEqual([true, false, false, false]);
  expect(stickKeys(0.7, 0.7)).toEqual([false, false, true, true]);
  expect(stickKeys(-1, 0.2)).toEqual([false, true, false, false]);
});

const hands = (pads = [newPad(1, 'stick', 0.2, 0.7, { size: 100 }), newPad(2, 'key', 0.9, 0.8), newPad(3, 'look', 0.6, 0.5, { size: 80 }), newPad(4, 'mouse', 0.8, 0.5), newPad(5, 'key', 0.1, 0.1, { codes: ['ShiftLeft'], hold: true })]) => {
  const out: string[] = [];
  const h = new PadHands({ touch: (id, p, x, y) => out.push(`${id} ${p} ${x.toFixed(3)} ${y.toFixed(3)}`) });
  h.use(pads, 2);
  return { h, take: () => out.splice(0) };
};

test('keys touch their places', () => {
  const { h, take } = hands();
  expect(h.key('KeyX', true)).toBe(false);
  expect(h.key('Space', true)).toBe(true);
  h.key('Space', true);
  h.key('Space', false);
  expect(take()).toEqual(['9 down 0.900 0.800', '9 up 0.900 0.800']);
  h.key('KeyW', true);
  h.key('KeyD', true);
  h.key('KeyW', false);
  h.key('KeyD', false);
  // 50 points: 1/16 of the width, 1/8 of the height; the same distance in every direction.
  expect(take()).toEqual(['9 down 0.200 0.700', '9 move 0.200 0.575', '9 move 0.244 0.612', '9 move 0.263 0.700', '9 up 0.263 0.700']);
  h.key('ShiftLeft', true);
  h.key('ShiftLeft', false);
  expect(take()).toEqual(['9 down 0.100 0.100']);
  h.key('ShiftLeft', true);
  expect(take()).toEqual(['9 up 0.100 0.100']);
});

test('the locked mouse looks around and shoots', () => {
  const { h, take } = hands();
  h.look(10, 0);
  h.button('left', true);
  expect(take()).toEqual([]);
  h.lock(true);
  h.look(20, 0);
  h.look(20, 0);
  h.button('left', true);
  h.look(20, 0);
  expect(take()).toEqual(['9 down 0.600 0.500', '9 move 0.625 0.500', '9 move 0.650 0.500', '8 down 0.800 0.500', '9 up 0.650 0.500', '9 down 0.600 0.500', '9 move 0.625 0.500']);
  h.lock(false);
  expect(take()).toEqual(['9 up 0.625 0.500', '8 up 0.800 0.500']);
});
