import { afterEach, expect, it } from 'vitest';
import { language, pickLanguage, setLanguage, t } from '../src/index.ts';

afterEach(() => setLanguage('zh-Hant'));

it('follows the system unless the user chose', () => {
  expect(pickLanguage('en', ['zh-TW'])).toBe('en');
  expect(pickLanguage('system', ['zh-TW', 'en-US'])).toBe('zh-Hant');
  expect(pickLanguage('system', ['zh-CN'])).toBe('zh-Hans');
  expect(pickLanguage('system', ['zh-Hans-TW'])).toBe('zh-Hans');
  expect(pickLanguage('system', ['fr-FR', 'ja-JP'])).toBe('ja');
  expect(pickLanguage('system', ['fr-FR'])).toBe('zh-Hant');
});
it('puts names in and leaves unknown text alone', () => {
  expect(t('還有 {n} 個', { n: 3 })).toBe('還有 3 個');
  setLanguage('en');
  expect(language()).toBe('en');
  expect(t('constructor')).toBe('constructor');
  expect(t('{a} {b}', { a: '{b}' })).toBe('{b} {b}');
});
