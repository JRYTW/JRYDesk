import { t } from '@jrydesk/i18n';
import { normalizeHostId } from '@jrydesk/protocol';

export const isStandalone = (): boolean =>
  (navigator as { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches;

/** Fingers, or a mouse and a keyboard? A laptop with a touchscreen counts as the latter. */
export const byTouch = (): boolean => matchMedia('(pointer: coarse)').matches || (matchMedia('(any-pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches);

/** Where a web page can go to the home screen, and how. */
export function installWay(): 'ios' | 'android' | null {
  if (isStandalone() || !byTouch()) return null;
  return /Android/.test(navigator.userAgent) ? 'android' : 'ios';
}

export type BetterWay = 'android' | 'windows' | 'other';

/** iPadOS presents itself as a Mac. */
const isIpad = (): boolean => /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/** An iPhone or iPad, which can show its own screen on a computer. */
export const canAirPlay = (): boolean => /iPhone|iPod/.test(navigator.userAgent) || isIpad();

/** Which program does more on this device than the page. None on an iPhone or iPad, nor for whoever installed the page. */
export function betterWay(): BetterWay | null {
  const ua = navigator.userAgent;
  if (isStandalone() || canAirPlay()) return null;
  return /Android/.test(ua) ? 'android' : /Windows/.test(ua) ? 'windows' : 'other';
}

export function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (isIpad()) return 'iPad';
  if (/Android/.test(ua)) return t('Android 裝置');
  return t('網頁瀏覽器');
}

/** Reads `#id=…&pw=…` from the QR code. The caller must clear the address bar straight away. */
export function parseLink(hash: string): { hostId: string; password?: string } | null {
  if (hash.length > 1024) return null;
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const hostId = normalizeHostId(q.get('id') ?? '');
  const password = q.get('pw');
  return hostId ? { hostId, ...(password ? { password } : {}) } : null;
}

/** What somebody came here with: a computer, or the answer to a sign-in. Neither stays in the address bar. */
export function takeHash(): { link: ReturnType<typeof parseLink>; answer: string | null } {
  const { hash } = location;
  if (!hash) return { link: null, answer: null };
  history.replaceState(null, '', location.pathname);
  return { link: parseLink(hash), answer: /[#&]state=/.test(hash) && hash.length < 1024 ? hash : null };
}

/** Must run inside a user gesture. navigator.clipboard is missing on plain http. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the old way.
  }
  const previous = document.activeElement as HTMLElement | null;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.readOnly = true; // keeps the iOS keyboard closed
  ta.className = 'copy-helper';
  // Inside an open modal dialog, elements outside it cannot be focused.
  (document.querySelector('dialog[open]') ?? document.body).append(ta);
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    // Reported as false.
  }
  ta.remove();
  previous?.focus({ preventScroll: true });
  return ok;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1000 && i < units.length - 1);
  return `${n >= 100 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}
