/**
 * What the owner of the server has to say, at the top of the Windows program.
 * GET    /api/news              → {items: News[]}, the newest first; everyone may read it
 * GET    /api/news/<image>      → the picture of one of them
 */
export const NEWS_PATH = '/api/news';

export type NewsKind = 'news' | 'notice' | 'alert';
export const NEWS_KINDS: readonly NewsKind[] = ['news', 'notice', 'alert'];
export const MAX_NEWS_TITLE = 80;
export const MAX_NEWS_BODY = 1000;
export const MAX_NEWS_LINK = 300;
export const MAX_NEWS_SHOWN = 20;
/** Of a picture, as a file. */
export const MAX_NEWS_IMAGE_BYTES = 400 * 1024;
/** Name of a picture: a hash of what is in it. */
export const NEWS_IMAGE = /^[A-Za-z0-9_-]{43}$/;

export interface News {
  id: string;
  kind: NewsKind;
  title: string;
  /** Plain text; lines end with \n. '' without any. */
  body: string;
  /** https address, or ''. */
  link: string;
  /** NEWS_IMAGE, or '' without a picture. */
  image: string;
  /** Shown from then on. */
  at: number;
}
export const safeLink = (v: unknown): string => {
  if (typeof v !== 'string' || v.length > MAX_NEWS_LINK || !URL.canParse(v)) return '';
  const url = new URL(v);
  return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
};
export const cleanNews = (v: unknown, max: number, lines: boolean): string =>
  typeof v !== 'string' ? '' : v.replace(/\r\n?/g, '\n').replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/gu, (c) => (lines && c === '\n' ? c : '')).trim().slice(0, max);

/** What a picture is, by its first bytes: never by what somebody calls it. */
export function imageType(b: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  const is = (at: number, ...bytes: number[]) => bytes.every((v, i) => b[at + i] === v);
  if (is(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (is(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  return is(0, 0x52, 0x49, 0x46, 0x46) && is(8, 0x57, 0x45, 0x42, 0x50) ? 'image/webp' : null;
}

/** Without what is no news. The link opens in a browser, so nothing but https gets through. */
export function readNews(v: unknown): News[] {
  const items = (v as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  return items.slice(0, MAX_NEWS_SHOWN).flatMap((o: Record<string, unknown> | null) => {
    const title = cleanNews(o?.title, MAX_NEWS_TITLE, false);
    if (!o || !title || typeof o.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(o.id) || !NEWS_KINDS.includes(o.kind as NewsKind) || !Number.isSafeInteger(o.at)) return [];
    return [{ id: o.id, kind: o.kind as NewsKind, title, body: cleanNews(o.body, MAX_NEWS_BODY, true), link: safeLink(o.link), image: typeof o.image === 'string' && NEWS_IMAGE.test(o.image) ? o.image : '', at: o.at as number }];
  });
}
