import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AccessLog } from '../src/main/access-log.ts';
import { isWeakPassword } from '../src/main/auth.ts';

let dir: string;
let now = 1_000_000;
const make = () => new AccessLog(dir, () => {}, () => now);
beforeEach(() => void (dir = mkdtempSync(path.join(os.tmpdir(), 'jrydesk-log-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('remembers who was here, and for how long', () => {
  const log = make();
  log.came('a', 'iPhone', '1.2.3.4', 'one-time');
  now += 90_000;
  log.left('a');
  log.left('a');
  log.flush();
  expect(make().list).toEqual([{ at: 1_000_000, until: 1_090_000, name: 'iPhone', ip: '1.2.3.4', way: 'one-time', count: 1 }]);
});

it('a stranger who keeps trying fills one line only', () => {
  const log = make();
  log.came('a', 'iPhone', '1.2.3.4', 'persistent');
  for (let i = 0; i < 500; i++) { log.refused(`x${i}`, '6.6.6.6'); now += 1000; }
  expect(log.list.map((e) => [e.way, e.count])).toEqual([['refused', 500], ['persistent', 1]]);
  now += 11 * 60_000;
  log.refused('x', '6.6.6.6');
  expect(log.list).toHaveLength(3);
  for (let i = 0; i < 300; i++) log.refused('x', `7.7.${i >> 8}.${i & 255}`);
  expect(log.list).toHaveLength(200);
});

it('clearing keeps who is still here; a damaged file is no obstacle', () => {
  const log = make();
  log.came('a', 'iPhone', '1.2.3.4', 'prompt');
  log.refused('x', '6.6.6.6');
  log.clear();
  expect(log.list.map((e) => e.way)).toEqual(['prompt']);
  log.flush();
  expect(JSON.parse(readFileSync(path.join(dir, 'access-log.json'), 'utf8'))).toHaveLength(1);
  // It did not end in order, so nobody knows when.
  expect(make().list[0]!.until).toBe(make().list[0]!.at);
});

it('knows passwords that anybody would try', () => {
  for (const p of ['12345678', '87654321', 'aaaaaaaa', 'abababab', 'password', 'Password123', 'abcdefgh', 'qwertyuiop', '1q2w3e4r', '11112222']) expect(isWeakPassword(p), p).toBe(true);
  for (const p of ['unattended pass 1', 'kaffee7!tasse', 'abcd2345wxyz', '我的電腦密碼很長喔', '19870423jy']) expect(isWeakPassword(p), p).toBe(false);
});
