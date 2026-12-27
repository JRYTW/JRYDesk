import { expect, it } from 'vitest';
import { FakeDesktop } from '../src/main/fake-desktop.ts';
import { DryBackend } from '../src/main/input/backends.ts';
import { InputDevice } from '../src/main/input/controller.ts';

it('shows what the swallowed input would have done, without touching the real clipboard', async () => {
  const lines: string[] = [];
  let changes = 0;
  const fake = new FakeDesktop(() => changes++, (l) => lines.push(l));
  const input = new InputDevice(new DryBackend(() => {}, fake.win32, (a) => fake.apply(a))).controller(() => fake.bounds('fake-2'));
  input.handle({ t: 'btn', b: 'right', down: true, x: 0, y: 1 });
  expect(fake.state).toMatchObject({ cursor: { x: 1920, y: 1023 }, buttons: ['right'], marks: [{ x: 1920, y: 1023, b: 'right' }] });
  input.handle({ t: 'btn', b: 'right', down: false });
  expect(fake.state.paused).toBe(false);
  input.handle({ t: 'wheel', dx: 0, dy: 240 });
  expect(fake.state).toMatchObject({ buttons: [], scroll: 240 });
  input.handle({ t: 'text', s: '你好😀' });
  for (const code of ['Backspace', 'Enter', 'KeyA', 'Digit1']) input.handle({ t: 'key', code, down: true });
  expect(fake.state.text).toBe('你好\na1');
  input.releaseAll();
  input.handle({ t: 'combo', codes: ['ControlLeft', 'KeyC'] });
  expect(await fake.clipboard.read()).toBe('你好\na1');
  await fake.clipboard.write('pasted');
  input.handle({ t: 'combo', codes: ['ControlLeft', 'KeyA'] });
  input.handle({ t: 'combo', codes: ['ControlLeft', 'KeyV'] });
  expect(lines.at(-1)).toBe('FAKE_TEXT "pasted"');
  expect(changes).toBeGreaterThan(10);
});

it('stops moving with its button', () => {
  const fake = new FakeDesktop(() => {}, () => {});
  const input = new InputDevice(new DryBackend(() => {}, fake.win32, (a) => fake.apply(a))).controller(() => fake.bounds('fake-1'));
  for (const [x, paused] of [[0.78, true], [0.5, true], [0.78, false]] as const) {
    input.handle({ t: 'btn', b: 'left', down: true, x, y: 0.578 });
    input.handle({ t: 'btn', b: 'left', down: false });
    expect(fake.state.paused).toBe(paused);
  }
});

it('refuses presses on its own window like the real thing', () => {
  const fake = new FakeDesktop(() => {}, () => {});
  const input = new InputDevice(new DryBackend(() => {}, fake.win32, (a) => fake.apply(a))).controller(() => fake.bounds('fake-1'));
  expect(input.handle({ t: 'btn', b: 'left', down: true, x: 0.9, y: 0.92 })).toBe('own-window');
  expect(fake.state.marks).toEqual([]);
});
