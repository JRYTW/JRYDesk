import { describe, expect, it } from 'vitest';
import {
  KeyboardBuffer, SENTINEL as S, StickyModifiers, comboForChar, isPhysicalKey, mapHardwareCode, type KeyOp,
} from '../src/input/keyboard.ts';

const text = (s: string): KeyOp => ({ t: 'text', s });
const BACK: KeyOp = { t: 'press', code: 'Backspace' };
const ENTER: KeyOp = { t: 'press', code: 'Enter' };

describe('keyboard buffer', () => {
  it('sends typed characters one by one', () => {
    const b = new KeyboardBuffer();
    expect(b.input(`${S}a`)).toEqual({ ops: [text('a')], reset: null });
    expect(b.input(`${S}ab`)).toEqual({ ops: [text('b')], reset: null });
    expect(b.input(`${S}a`)).toEqual({ ops: [BACK], reset: null });
  });
  it('keeps sending Backspace in an empty field', () => {
    const b = new KeyboardBuffer();
    for (let i = 0; i < 3; i++) expect(b.input(S.slice(1))).toEqual({ ops: [BACK], reset: S });
    expect(b.input('')).toEqual({ ops: [BACK], reset: S });
  });
  it('counts a deleted word by its characters', () => {
    const b = new KeyboardBuffer();
    b.input(`${S}ab 中😀`);
    expect(b.input(`${S}ab `).ops).toEqual([BACK, BACK]);
  });
  it('handles replacement of earlier text', () => {
    const b = new KeyboardBuffer();
    b.input(`${S}teh`);
    expect(b.input(`${S}the`).ops).toEqual([BACK, BACK, text('he')]);
  });
  it('turns line breaks into Enter and starts over', () => {
    const b = new KeyboardBuffer();
    b.input(`${S}ls`);
    expect(b.input(`${S}ls\n`)).toEqual({ ops: [ENTER], reset: S });
    expect(b.input(`${S}a\r\nb\tc`).ops).toEqual([text('a'), ENTER, text('b'), { t: 'press', code: 'Tab' }, text('c')]);
  });
  it('types into a selected-all field without deleting on the PC', () => {
    expect(new KeyboardBuffer().input('x').ops).toEqual([text('x')]);
  });

  it('sends a composition once in Chrome order (input, compositionend)', () => {
    const b = new KeyboardBuffer();
    b.compositionStart();
    expect(b.input(`${S}ㄋ`).ops).toEqual([]);
    expect(b.input(`${S}ㄋㄧˇ`).ops).toEqual([]);
    expect(b.input(`${S}你`).ops).toEqual([]);
    expect(b.compositionEnd(`${S}你`)).toEqual([text('你')]);
  });
  it('sends a composition once in WebKit order (delete, insert, end, late input)', () => {
    const b = new KeyboardBuffer();
    b.compositionStart();
    b.input(`${S}ni`);
    b.input(S); // deleteCompositionText
    b.input(`${S}你`); // insertFromComposition
    expect(b.compositionEnd(`${S}你`)).toEqual([text('你')]);
    expect(b.input(`${S}你`)).toEqual({ ops: [], reset: null });
  });
  it('sends the text when it only appears after compositionend', () => {
    const b = new KeyboardBuffer();
    b.compositionStart();
    b.input(`${S}ni`);
    expect(b.compositionEnd(S)).toEqual([]);
    expect(b.input(`${S}你`).ops).toEqual([text('你')]);
  });
  it('sends nothing for an abandoned composition', () => {
    const b = new KeyboardBuffer();
    b.compositionStart();
    b.input(`${S}ㄋ`);
    expect(b.compositionEnd(S)).toEqual([]);
  });
  it('trims a long field only when asked, never inside a composition', () => {
    const b = new KeyboardBuffer();
    b.compositionStart();
    const long = S + '字'.repeat(200);
    b.compositionEnd(long);
    expect(b.input(long)).toEqual({ ops: [], reset: S });
    b.compositionStart();
    b.input(long);
    expect(b.trim()).toBeNull();
  });
});

describe('modifiers', () => {
  it('tap is once, a quick second tap locks, another tap releases', () => {
    const m = new StickyModifiers();
    m.tap('ControlLeft', 0);
    expect(m.take()).toEqual(['ControlLeft']);
    expect(m.take()).toEqual([]);
    m.tap('ControlLeft', 1000);
    m.tap('ControlLeft', 1200);
    expect(m.take()).toEqual(['ControlLeft']);
    expect(m.take()).toEqual(['ControlLeft']);
    m.tap('ControlLeft', 1300);
    expect(m.take()).toEqual([]);
    m.tap('AltLeft', 3000);
    m.tap('AltLeft', 4000);
    expect(m.take()).toEqual([]);
  });
  it('builds combos', () => {
    expect(comboForChar(['ControlLeft'], 'c')).toEqual(['ControlLeft', 'KeyC']);
    expect(comboForChar(['ControlLeft'], 'T')).toEqual(['ControlLeft', 'ShiftLeft', 'KeyT']);
    expect(comboForChar(['ShiftLeft'], '!')).toEqual(['ShiftLeft', 'Digit1']);
    expect(comboForChar(['ControlLeft'], '中')).toBeNull();
    expect(comboForChar([], 'c')).toBeNull();
  });
});

describe('hardware keys', () => {
  const e = (code: string, o = {}) => ({ code, ctrlKey: false, metaKey: false, isComposing: false, keyCode: 65, ...o });
  it('sends every real key when no text field is focused', () => {
    expect(isPhysicalKey(e('KeyA'), false)).toBe(true);
    expect(isPhysicalKey(e('Enter'), false)).toBe(true);
    expect(isPhysicalKey(e(''), false)).toBe(false);
    expect(isPhysicalKey(e('Unidentified'), false)).toBe(false);
  });
  it('leaves text to the focused field', () => {
    for (const c of ['KeyA', 'Enter', 'Backspace', 'Space']) expect(isPhysicalKey(e(c), true)).toBe(false);
    for (const c of ['ArrowUp', 'F5', 'Escape', 'Tab', 'ShiftLeft']) expect(isPhysicalKey(e(c), true)).toBe(true);
    expect(isPhysicalKey(e('KeyC', { ctrlKey: true }), true)).toBe(true);
    expect(isPhysicalKey(e('ArrowUp', { isComposing: true }), true)).toBe(false);
    expect(isPhysicalKey(e('Escape', { keyCode: 229 }), true)).toBe(false);
  });
  it('maps Command to Ctrl', () => {
    expect(mapHardwareCode('MetaRight')).toBe('ControlLeft');
    expect(mapHardwareCode('KeyA')).toBe('KeyA');
  });
});
