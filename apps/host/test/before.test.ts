import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { takeOver } from '../src/main/before.ts';

let dir: string, old: string, now: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jrydesk-before-'));
  [old, now] = [path.join(dir, 'PalmDesk'), path.join(dir, 'JRYDesk')];
  fs.mkdirSync(path.join(old, 'server'), { recursive: true });
  for (const [f, text] of [['settings.json', '{"a":1}'], ['Local State', 'key'], ['server/x.json', 'x']] as const) fs.writeFileSync(path.join(old, f), text);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const read = (f: string) => fs.readFileSync(path.join(now, f), 'utf8');

it('moves everything, once', () => {
  expect(takeOver(now)).toBe('moved');
  expect([read('settings.json'), read('Local State'), read('server/x.json')]).toEqual(['{"a":1}', 'key', 'x']);
  expect(fs.existsSync(old)).toBe(false);
  expect(takeOver(now)).toBe('nothing');
});
it('copies into a folder that has something in it already', () => {
  fs.mkdirSync(now);
  fs.writeFileSync(path.join(now, 'Preferences'), 'new');
  expect(takeOver(now)).toBe('moved');
  expect([read('settings.json'), read('Local State'), read('Preferences')]).toEqual(['{"a":1}', 'key', 'new']);
});
it('leaves the settings of a program that has its own', () => {
  fs.mkdirSync(now);
  fs.writeFileSync(path.join(now, 'settings.json'), 'mine');
  expect(takeOver(now)).toBe('nothing');
  expect(read('settings.json')).toBe('mine');
});
it('does nothing on a new computer', () => {
  fs.rmSync(old, { recursive: true });
  expect(takeOver(now)).toBe('nothing');
  expect(fs.existsSync(now)).toBe(false);
});
