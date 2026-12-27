import path from 'node:path';
import { t } from '@jrydesk/i18n';

const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;
const MAX_NAME = 200;

export const isReservedName = (name: string) => RESERVED.test(name.split('.')[0]!.trimEnd());

/** Makes any string safe as a single Windows file name. */
export function sanitizeFileName(input: string): string {
  let name = input.split(/[\\/]/).pop() ?? '';
  // Bidi controls can disguise an extension: "photo[RLO]gpj.exe" reads as "photoexe.jpg".
  name = name.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  name = name.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').trim().replace(/[. ]+$/, '');
  if (name === '') name = t('未命名');
  if (isReservedName(name)) name = `_${name}`;
  if (name.length > MAX_NAME) {
    const ext = path.win32.extname(name).slice(0, 20);
    let stem = name.slice(0, MAX_NAME - ext.length);
    if (/[\ud800-\udbff]$/.test(stem)) stem = stem.slice(0, -1);
    name = (stem.trimEnd() + ext).replace(/[. ]+$/, '');
  }
  return name;
}

export function numberedName(name: string, n: number): string {
  if (n === 0) return name;
  const ext = path.win32.extname(name);
  return `${name.slice(0, name.length - ext.length)} (${n})${ext}`;
}

/** For a folder a dot is no extension, and the first copy is number 2. */
export const numberedFolder = (name: string, n: number): string => (n === 0 ? name : `${name} (${n + 1})`);

/** A path from the other side, as names that each are safe. Whatever pointed upwards is only a strange name afterwards. */
export const safeParts = (rel: string): string[] => rel.split('/').map(sanitizeFileName);

/**
 * Accepts only plain drive paths. UNC paths would make Windows send the user's credentials to
 * another machine, and device paths or alternate streams are not files.
 */
export function normalizeHostPath(input: string): string | null {
  if (!/^[a-zA-Z]:[\\/]/.test(input) || input.includes('\0')) return null;
  const p = path.win32.normalize(input);
  if (p.slice(2).includes(':')) return null;
  if (p.slice(3).split('\\').some((s) => s !== '' && isReservedName(s))) return null;
  return p;
}
