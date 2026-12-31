import { language, pickLanguage, setLanguage, translatePage } from '@jrydesk/i18n';
import { applyLook } from '@jrydesk/paper';
import type { LookApi } from '../shared/ipc.ts';

declare global {
  interface Window { jrydeskLook: LookApi }
}

/**
 * Look and language of the program, for every small page of it. Import this first: then t() is right in all other modules, and
 * the page, which base.css hides until then, is painted once and in its final colours.
 */
const { look, locales, onLook } = window.jrydeskLook;
const root = document.documentElement;

setLanguage(pickLanguage(look.language, locales));
root.lang = language();
translatePage(document);
applyLook(root, look);
onLook((next) => applyLook(root, next));
