import en from './en.json' with { type: 'json' };
import ja from './ja.json' with { type: 'json' };
import hans from './zh-Hans.json' with { type: 'json' };

/**
 * The text in the source is Traditional Chinese and is the key at the same time: t('已複製'), t('還有 {n} 個', { n }).
 * The same dictionaries are used by the Windows program, the web client, Android and iOS. `node scripts/check.mjs` finds what is missing.
 */
export type Language = 'zh-Hant' | 'zh-Hans' | 'en' | 'ja';
/** In their own language, for the settings. */
export const LANGUAGES: readonly { id: Language; name: string }[] = [
  { id: 'zh-Hant', name: '繁體中文' }, { id: 'zh-Hans', name: '简体中文' }, { id: 'en', name: 'English' }, { id: 'ja', name: '日本語' },
];
const DICTIONARIES: Record<Language, Record<string, string>> = { 'zh-Hant': {}, 'zh-Hans': hans, en, ja };

let current: Language = 'zh-Hant';
export const language = (): Language => current;
export function setLanguage(next: Language): void {
  current = next;
}

/** `wish`: what the user chose, or 'system'. `system`: BCP 47 tags, the preferred one first. English for all that there is no translation for. */
export function pickLanguage(wish: string, system: readonly string[]): Language {
  if (LANGUAGES.some((l) => l.id === wish)) return wish as Language;
  for (const tag of system) {
    const [lang, ...rest] = tag.toLowerCase().split(/[-_]/);
    if (lang === 'zh') return rest.includes('hans') || (!rest.includes('hant') && (rest.includes('cn') || rest.includes('sg'))) ? 'zh-Hans' : 'zh-Hant';
    if (lang === 'en' || lang === 'ja') return lang;
  }
  return 'en';
}

export function t(text: string, vars?: Readonly<Record<string, string | number>>): string {
  // Object.hasOwn: a text such as "constructor" must not find something else.
  const found = Object.hasOwn(DICTIONARIES[current], text) ? DICTIONARIES[current][text]! : text;
  return vars ? found.replace(/\{(\w+)\}/g, (all, name: string) => (Object.hasOwn(vars, name) ? String(vars[name]) : all)) : found;
}

/** For a page whose text stands in the HTML: translates text, labels, placeholders and titles in place, once. */
export function translatePage(root: Document | Element): void {
  if (current === 'zh-Hant') return;
  const top = 'documentElement' in root ? root.documentElement : root;
  const doc = top.ownerDocument;
  const walk = doc.createTreeWalker(top, 4 /* text */);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const text = n.nodeValue!.trim();
    if (text) n.nodeValue = n.nodeValue!.replace(text, () => t(text));
  }
  for (const el of top.querySelectorAll('[aria-label], [placeholder], [title], [alt]')) {
    for (const a of ['aria-label', 'placeholder', 'title', 'alt']) {
      const v = el.getAttribute(a);
      if (v) el.setAttribute(a, t(v));
    }
  }
}

export * from './perks.ts';
