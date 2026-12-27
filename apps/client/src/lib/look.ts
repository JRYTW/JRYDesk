import { pickLanguage, setLanguage } from '@jrydesk/i18n';
import { applyLook, type Look } from '@jrydesk/paper';
import type { AppStorage } from './storage.ts';

/** `page`: a web page scales its text itself; the window of the Windows program has a zoom factor for that. */
export interface Wearer { locales: readonly string[]; page: boolean }

/** Theme, colours, text size and language of the whole page. public/look.js does the visible part of it before the first paint. */
export function wearLook(look: Look, { locales, page }: Wearer): void {
  const root = document.documentElement;
  applyLook(root, look);
  const language = pickLanguage(look.language, locales);
  setLanguage(language);
  root.lang = language;
  if (!page) return;
  // Percent of what the browser is set to, so that both settings count.
  root.style.fontSize = look.size === 100 ? '' : `${look.size}%`;
  const [bar, ...others] = document.querySelectorAll<HTMLMetaElement>('meta[name=theme-color]');
  if (!bar) return;
  others.forEach((m) => m.remove());
  bar.removeAttribute('media');
  bar.content = getComputedStyle(root).getPropertyValue('--table').trim();
}

/** Call before React subscribes to the storage: when it draws again after a change, t() has to answer in the new language. */
export function followLook(storage: AppStorage, o: Omit<Wearer, 'locales'> & { locales(): readonly string[] }): void {
  let worn = storage.prefs().look;
  const wear = () => wearLook(worn, { page: o.page, locales: o.locales() });
  wear();
  storage.subscribe(() => {
    const { look } = storage.prefs();
    if (look === worn) return;
    worn = look;
    wear();
  });
  for (const query of ['(prefers-color-scheme: dark)', '(prefers-contrast: more)', '(prefers-reduced-motion: reduce)']) {
    matchMedia(query).addEventListener('change', wear);
  }
}

/** Movement that a script makes. What CSS moves is stopped by paper.css. */
export const isCalm = (): boolean => document.documentElement.hasAttribute('data-calm');
