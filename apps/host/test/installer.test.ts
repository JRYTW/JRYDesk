import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { readExit } from '../src/main/service/installer.ts';
import { problemText } from '../src/main/system-service.ts';

vi.mock('electron', () => ({ app: { isPackaged: false } }));

it('knows from the exit code where the installation failed', () => {
  expect(readExit(0)).toEqual({ result: 'ok', step: null, error: null });
  expect(readExit(1223).result).toBe('cancelled');
  expect([1, 2, 3, 4, 5].map((c) => readExit(c).result)).toEqual(['failed', 'service', 'printer', 'busy', 'source']);
  expect(readExit(0x02030005)).toEqual({ result: 'service', step: 3, error: 5 });
  expect(readExit(0x031706ba)).toEqual({ result: 'printer', step: 23, error: 1722 });
  // Crashes, and numbers that nobody gave a meaning.
  for (const c of [0xc0000005, 0xc0000409, 0x01030005, 0x04030005, 0xffffffff, 77]) expect(readExit(c)).toEqual({ result: 'failed', step: null, error: null });
});

it('says it in one sentence with a code', () => {
  expect(problemText(readExit(0))).toBeNull();
  expect(problemText(readExit(0x02030005))).toBe('安裝失敗（PD-833-3-5）');
  expect(problemText(readExit(0x03150020))).toBe('安裝失敗（PD-834-21-32）');
  expect(problemText(readExit(0x02220020), true)).toBe('移除失敗（PD-833-34-32）');
  expect(problemText(readExit(2))).toBe('安裝失敗（PD-833）');
  expect(problemText(readExit(4))).toBe('另一個安裝正在進行（PD-831）');
  expect(problemText(readExit(0xc0000005))).toBe('安裝程式無法執行（PD-835）');
});

it('explains every step that the program knows', () => {
  const at = (...p: string[]) => readFileSync(path.join(import.meta.dirname, '..', ...p), 'utf8');
  const list = /enum class Step \{([^}]*)\}/.exec(at('native', 'src', 'roles.h'))![1]!;
  let n = 0;
  const steps = list.split(',').map((s) => s.trim()).filter(Boolean).map((s) => (n = s.includes('=') ? Number(s.split('=')[1]) : n + 1));
  expect(steps).toHaveLength(19);
  const doc = at('..', '..', 'docs', 'ERROR_CODES.md');
  for (const s of steps) expect(doc).toMatch(new RegExp(`^\\| ${s} \\| `, 'm'));
});
