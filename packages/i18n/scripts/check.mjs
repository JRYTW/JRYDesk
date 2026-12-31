// node scripts/check.mjs [--list]  Finds texts in the sources that a dictionary lacks, entries that nobody uses any more and
// Chinese that is not translated at all. Sources: t('…') in TypeScript, Kotlin and Swift, and every text in the HTML pages.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '../../..');
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'apps/*/src/*', 'packages/paper/src', 'packages/i18n/src/perks.ts', 'android/app/src/main', 'android/core/src/main', 'ios/App/Sources', 'ios/JRYDeskCore/Sources/JRYDeskCore'], { cwd: repo, encoding: 'utf8' })
  .split('\n').filter((f) => /\.(ts|tsx|kt|swift|html)$/.test(f) && !f.startsWith('apps/site/'));
const HAN = /[\u3400-\u9fff]/;
const CALL = /\bt\(\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\$]|\\.)*)`)/g;
const LITERAL = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
const unescape = (s) => s.replace(/\\(n|t|'|"|`|\\)/g, (_, c) => ({ n: '\n', t: '\t' })[c] ?? c);
const used = new Map();
const plain = [];
const note = (text, where) => used.has(text) || used.set(text, where);

for (const f of files) {
  let source = readFileSync(path.join(repo, f), 'utf8');
  if (f.endsWith('.html')) {
    const body = source.replace(/<!--[\s\S]*?-->|<(script|style)[\s\S]*?<\/\1>/g, '');
    for (const [, text] of body.matchAll(/>([^<>]+)</g)) if (HAN.test(text)) note(text.trim(), f);
    for (const [, text] of body.matchAll(/\b(?:aria-label|placeholder|title|alt)="([^"]*)"/g)) if (HAN.test(text)) note(text, f);
    continue;
  }
  source = source.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  const seen = [];
  for (const m of source.matchAll(CALL)) {
    note(unescape(m[1] ?? m[2] ?? m[3]), `${f}:${source.slice(0, m.index).split('\n').length}`);
    seen.push([m.index, m.index + m[0].length]);
  }
  for (const m of source.matchAll(LITERAL)) {
    const text = m[1] ?? m[2] ?? m[3];
    if (HAN.test(text) && !seen.some(([a, b]) => m.index >= a && m.index < b)) plain.push(`${f}:${source.slice(0, m.index).split('\n').length}  ${text.slice(0, 80)}`);
  }
}

let problems = 0;
const vars = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
for (const lang of ['en', 'zh-Hans', 'ja']) {
  const words = JSON.parse(readFileSync(path.join(import.meta.dirname, `../src/${lang}.json`), 'utf8'));
  const missing = [...used].filter(([text]) => HAN.test(text) && !(text in words));
  const stale = Object.keys(words).filter((text) => !used.has(text));
  const wrong = Object.entries(words).filter(([k, w]) => vars(k) !== vars(w) || !w);
  problems += missing.length + wrong.length;
  console.log(`${lang}: ${Object.keys(words).length} entries, ${missing.length} missing, ${stale.length} unused, ${wrong.length} with other {names}`);
  if (process.argv.includes('--list')) {
    for (const [text, where] of missing) console.log(`  missing ${JSON.stringify(text)}  ${where}`);
    for (const text of stale) console.log(`  unused ${JSON.stringify(text)}`);
    for (const [text] of wrong) console.log(`  names ${JSON.stringify(text)}`);
  }
}
console.log(`${used.size} texts in use, ${plain.length} Chinese literals outside t()`);
if (process.argv.includes('--list')) for (const p of plain) console.log(`  plain ${p}`);
process.exit(problems > 0 ? 1 : 0);
