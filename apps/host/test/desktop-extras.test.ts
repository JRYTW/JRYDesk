import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HIGHLIGHTER_WIDTH, type Offer } from '@jrydesk/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Blackout, type Screens } from '../src/main/blackout.ts';
import { RoutedBackend, ServiceBackend } from '../src/main/input/backends.ts';
import type { InputAction, InputBackend } from '../src/main/input/controller.ts';
import { KEEP_MS, PrintJobs } from '../src/main/print.ts';
import { RecordingFile } from '../src/main/desk-record.ts';
import { PrivacyError } from '../src/main/service/privacy-screen.ts';
import type { ServiceLink } from '../src/main/service/service-link.ts';
import { MAX_NUMBERS, Whiteboard } from '../src/main/whiteboard.ts';
import { Ink } from '../src/renderer/ink.ts';
import type { InkCommand } from '../src/shared/ipc.ts';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(path.join(os.tmpdir(), 'jrydesk-extras-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('whiteboard', () => {
  const anna = { id: 'a', name: 'Anna' }, ben = { id: 'b', name: 'Ben' };
  const line = (id: number, points = [0, 0, 1, 1], end = true) => ({ t: 'draw' as const, id, color: '#ff0000', width: 0.01, points, end });
  let sent: [string, InkCommand][];
  let closed: string[];
  let changes: number;
  let board: Whiteboard;
  beforeEach(() => {
    vi.useFakeTimers();
    [sent, closed, changes] = [[], [], 0];
    board = new Whiteboard({ send: (d, c) => sent.push([d, c]), close: (d) => closed.push(d) }, () => changes++);
  });
  afterEach(() => void vi.useRealTimers());

  it('undoes and clears only what this person drew', () => {
    board.handle(anna, '1', line(1));
    board.handle(ben, '1', line(1));
    board.handle(anna, '2', line(2));
    board.handle(ben, '1', { t: 'draw-undo' });
    expect(sent.at(-1)).toEqual(['1', { c: 'undo', person: 'b' }]);
    expect([board.has('a'), board.has('b'), closed]).toEqual([true, false, []]);
    board.handle(ben, '1', { t: 'draw-undo' });
    board.handle(ben, '1', { t: 'draw-clear' });
    expect(sent).toHaveLength(4);
    board.handle(anna, '1', { t: 'draw-undo' });
    vi.runAllTimers();
    expect([sent.at(-1)![0], closed]).toEqual(['2', ['2']]);
    board.clear();
    vi.runAllTimers();
    expect([sent.at(-1), closed, board.has()]).toEqual([['1', { c: 'clear', person: null }], ['2', '1'], false]);
  });

  it('does not open and close its window for someone who draws and clears all the time', () => {
    for (let i = 0; i < 1000; i++) {
      board.handle(anna, '1', line(i));
      board.handle(anna, '1', { t: 'draw-clear' });
      vi.advanceTimersByTime(5);
    }
    expect(closed.length).toBeLessThan(5);
    board.handle(anna, '1', line(1));
    closed.length = 0;
    vi.runAllTimers();
    expect(closed).toEqual([]);
    board.clear();
    vi.runAllTimers();
    expect(closed).toEqual(['1']);
  });

  it('continues a stroke in parts, and limits how much one person can draw', () => {
    board.handle(anna, '1', line(1, [0, 0], false));
    board.handle(anna, '1', line(1, [1, 1], true));
    expect(changes).toBe(1);
    board.handle(anna, '1', { t: 'draw-undo' });
    expect(board.has()).toBe(false);
    // An end without a beginning is nothing.
    board.handle(anna, '1', line(9, [], true));
    expect(board.has()).toBe(false);
    const much = Array.from({ length: 1000 }, () => 0.5);
    let n = 0;
    while (board.handle(anna, '1', line(n, much, false))) expect(++n).toBeLessThanOrEqual(MAX_NUMBERS / 1000);
    expect(n).toBeGreaterThan(MAX_NUMBERS / 1000 - 5);
    expect(board.handle(ben, '1', line(1))).toBe(true);
    board.handle(anna, '1', { t: 'draw-clear' });
    expect(board.handle(anna, '1', line(1))).toBe(true);
  });

  it('paints highlighters at 40 % and names for two seconds', () => {
    const calls: [string, number][] = [];
    const g = new Proxy({} as Record<string, unknown>, {
      get: (t, k: string) => t[k] ?? ((s: string) => (k === 'measureText' ? { width: 50 } : calls.push([k === 'fillText' ? `name ${s}` : k, t.globalAlpha as number]))),
    }) as unknown as CanvasRenderingContext2D;
    const ink = new Ink();
    ink.apply({ c: 'stroke', person: 'a', name: 'Anna', id: 1, color: '#f00', width: HIGHLIGHTER_WIDTH, points: [0, 0, 1, 1], end: true }, 1000);
    ink.apply({ c: 'stroke', person: 'b', name: 'Ben', id: 1, color: '#f00', width: 0.004, points: [0.5, 0.5], end: true }, 1500);
    expect(ink.paint(g, 100, 100, 1600)).toBe(3000);
    expect(calls.filter(([k]) => k === 'stroke').map(([, a]) => a)).toEqual([0.4, 1]);
    expect(calls.filter(([k]) => k.startsWith('name')).map(([k]) => k)).toEqual(['name Anna', 'name Ben']);
    calls.length = 0;
    expect(ink.paint(g, 100, 100, 3000)).toBe(3500);
    expect(calls.filter(([k]) => k.startsWith('name')).map(([k]) => k)).toEqual(['name Ben']);
    ink.apply({ c: 'clear', person: null }, 3000);
    calls.length = 0;
    expect(ink.paint(g, 100, 100, 3000)).toBeNull();
    expect(calls.filter(([k]) => k === 'stroke')).toEqual([]);
  });
});

describe('black screen', () => {
  class FakeScreens extends EventEmitter {
    strength = null;
    shown: string[][] = [];
    hidden = 0;
    answer: () => Promise<void> = async () => {};
    show(names: string[]) {
      this.shown.push(names);
      return this.answer();
    }
    hide() {
      this.hidden++;
    }
  }
  let screens: FakeScreens;
  let names: string[];
  let refused: string[];
  let exits: number;
  let states: boolean[];
  let b: Blackout;
  beforeEach(() => {
    [screens, names, refused, exits, states] = [new FakeScreens(), ['Anna'], [], 0, []];
    b = new Blackout(screens as unknown as Screens, { names: () => names, changed: () => states.push(b.on), refused: (_s, why) => refused.push(why), exit: () => exits++ });
  });

  it('names everyone and ends with the one who asked', async () => {
    await b.request('a', true);
    names = ['Anna', 'Ben'];
    b.people();
    b.people();
    expect(screens.shown).toEqual([['Anna'], ['Anna', 'Ben']]);
    b.drop('b');
    expect([b.on, b.by]).toEqual([true, 'a']);
    b.drop('a');
    expect([b.on, b.by, screens.hidden, states]).toEqual([false, null, 1, [true, false]]);
  });

  it('does not turn black after all when the request was taken back meanwhile', async () => {
    let done = () => {};
    screens.answer = () => new Promise((r) => (done = r));
    const asked = b.request('a', true);
    b.drop('a');
    done();
    await asked;
    expect([b.on, states, screens.hidden]).toEqual([false, [], 1]);
  });

  it('tells why it is refused, once, and can be asked again', async () => {
    screens.answer = () => Promise.reject(new PrivacyError('input'));
    await b.request('a', true);
    expect(refused).toEqual(['無法開啟黑屏（PD-713）']);
    screens.answer = async () => {};
    await b.request('a', true);
    screens.emit('gone');
    expect(states).toEqual([true, false]);
    screens.emit('exit');
    expect(exits).toBe(1);
  });
});

describe('printed documents', () => {
  it('takes only complete PDFs, keeps them ten minutes and removes them', async () => {
    let now = 1_000_000;
    const output = path.join(dir, 'output.pdf');
    writeFileSync(path.join(dir, `${'x'.repeat(22)}.pdf`), 'left over');
    writeFileSync(path.join(dir, 'other.txt'), 'not ours');
    const offers: [Offer, string][] = [];
    const gone: string[] = [];
    const jobs = new PrintJobs(output, { offer: (o, f) => (offers.push([o, f]), []), gone: (id) => gone.push(id) }, () => now);
    jobs.stop();
    expect(readdirSync(dir)).toEqual(['other.txt']);
    await jobs.poll();
    writeFileSync(output, 'MZ no document');
    await jobs.poll();
    expect([offers, readdirSync(dir)]).toEqual([[], ['other.txt']]);
    writeFileSync(output, '%PDF-1.7 hello');
    await jobs.poll();
    const [o, file] = offers[0]!;
    expect([o.kind, o.size, o.items.length, readFileSync(file, 'latin1')]).toEqual(['print', 14, 1, '%PDF-1.7 hello']);
    const later: string[] = [];
    jobs.each('no permission', () => false);
    for (const device of ['first', 'second', 'first']) jobs.each(device, (x) => later.push(`${device} ${x.id}`) > 0);
    expect(later).toEqual([`first ${o.id}`, `first ${o.id}`]);
    now += KEEP_MS;
    await jobs.poll();
    await vi.waitFor(() => expect(existsSync(file)).toBe(false));
    expect(gone).toEqual([o.id]);
  });

  it('are only for those who were there, if someone was', async () => {
    const output = path.join(dir, 'output.pdf');
    const jobs = new PrintJobs(output, { offer: () => ['a'], gone: () => {} });
    writeFileSync(output, '%PDF-1.7');
    await jobs.poll();
    const got: string[] = [];
    for (const device of ['b', 'a']) jobs.each(device, () => got.push(device) > 0);
    expect(got).toEqual(['a']);
  });
});

describe('the file of a recording', () => {
  it('never overwrites and removes an empty file', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 0, 2, 3, 4, 5) });
    try {
      const failed = vi.fn();
      const [a, b] = [await RecordingFile.create(dir, 'mp4', failed), await RecordingFile.create(dir, 'mp4', failed)];
      a.write(Buffer.from('one'));
      a.write(Buffer.from('two'));
      expect([await a.finish(), await b.finish()]).toEqual(['JRYDesk 2026-01-02 03.04.05.mp4', null]);
      expect(readdirSync(dir)).toEqual(['JRYDesk 2026-01-02 03.04.05.mp4']);
      expect(readFileSync(a.path, 'latin1')).toBe('onetwo');
      a.write(Buffer.from('late'));
      await tick();
      await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('input with a system service', () => {
  it('takes the way of the desktop that is shown, and never presses on our own windows', () => {
    const link = Object.assign(new EventEmitter(), { packed: [] as Buffer[], input(b: Buffer) { this.packed.push(b); return true; } });
    const service = new ServiceBackend(link as unknown as ServiceLink, () => ({ x: 0, y: 0, width: 100, height: 100 }));
    const got: InputAction[] = [];
    const direct: InputBackend = { inject: (a) => (got.push(...a), true), cursor: () => ({ x: 1, y: 1 }), overOwnWindow: () => true, ownWindowFocused: () => true };
    let [helped, hidden] = [false, false];
    const r = new RoutedBackend(direct, service, () => helped, () => hidden);
    const press: InputAction[] = [{ t: 'text', s: '好' }];
    r.inject(press);
    expect([got.length, link.packed.length, r.overOwnWindow({ x: 0, y: 0 }), r.ownWindowFocused()]).toEqual([1, 0, true, true]);
    helped = true;
    r.inject(press);
    link.emit('cursor', 7, 8);
    expect([got.length, link.packed[0]!.length, r.overOwnWindow({ x: 0, y: 0 }), r.cursor()]).toEqual([1, 80, true, { x: 1, y: 1 }]);
    hidden = true;
    expect([r.overOwnWindow({ x: 0, y: 0 }), r.ownWindowFocused(), r.cursor()]).toEqual([false, false, { x: 7, y: 8 }]);
    r.inject([]);
    expect(link.packed).toHaveLength(1);
  });
});
