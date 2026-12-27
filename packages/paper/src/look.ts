/** How the user wants the program to look. The same choices on every platform. */
export type LookPalette = 'ember' | 'ocean' | 'graphite' | 'terracotta' | 'plum';
export const LOOK_PALETTES: readonly LookPalette[] = ['ember', 'ocean', 'graphite', 'terracotta', 'plum'];
/** --table of the style sheet, light and dark: for windows whose page is still loading. */
export const TABLES: Record<LookPalette, readonly [string, string]> = { ember: ['#f5f5f5', '#111111'], ocean: ['#f0f4f9', '#10161f'], graphite: ['#f3f4f5', '#131416'], terracotta: ['#f8f2ec', '#1b1411'], plum: ['#f6f2f7', '#181319'] };
export const TEXT_SIZES = [90, 100, 115, 130, 150] as const;

export interface Look {
  theme: 'system' | 'light' | 'dark';
  palette: LookPalette;
  /** Percent. */
  size: number;
  /** Stronger edges and text, nothing half transparent. */
  contrast: boolean;
  /** No movement; the setting of the system counts as well. */
  calm: boolean;
  /** 'system' or a Language of @jrydesk/i18n. */
  language: string;
}
export const DEFAULT_LOOK: Look = { theme: 'dark', palette: 'ember', size: 100, contrast: false, calm: false, language: 'system' };

/** Whatever is stored or comes from elsewhere becomes a look. */
export function readLook(v: unknown): Look {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  const d = DEFAULT_LOOK;
  return {
    theme: o.theme === 'light' || o.theme === 'dark' || o.theme === 'system' ? o.theme : d.theme,
    palette: LOOK_PALETTES.includes(o.palette as LookPalette) ? (o.palette as LookPalette) : d.palette,
    size: (TEXT_SIZES as readonly number[]).includes(o.size as number) ? (o.size as number) : d.size,
    contrast: o.contrast === true, calm: o.calm === true,
    language: typeof o.language === 'string' && /^[A-Za-z-]{2,12}$/.test(o.language) ? o.language : d.language,
  };
}

/** What the system asks for, besides the look. */
const wants = (query: string): boolean => globalThis.matchMedia?.(query).matches === true;

/** paper.css reads these attributes from the root element. The text size is up to each program: a window has a zoom factor, a page has rem. */
export function applyLook(root: HTMLElement, look: Look): void {
  root.dataset.theme = look.theme;
  root.dataset.palette = look.palette;
  root.toggleAttribute('data-contrast', look.contrast || wants('(prefers-contrast: more)'));
  root.toggleAttribute('data-calm', look.calm || wants('(prefers-reduced-motion: reduce)'));
}
