import { screen, type Display } from 'electron';
import { t } from '@jrydesk/i18n';
import type { DisplayInfo } from '@jrydesk/protocol';
import type { Rect } from './input/coords.ts';
import type { Win32 } from './input/winapi.ts';
import type { DisplaySource } from './live-session.ts';

/** Displays in physical pixels. */
export class Displays implements DisplaySource {
  private cache: { info: DisplayInfo; rect: Rect }[] | null = null;

  constructor(private readonly api: Win32, changed: () => void = () => {}) {
    let timer: NodeJS.Timeout | null = null;
    // One change of the setup raises several events in a row.
    const later = () => {
      this.cache = null;
      if (timer) clearTimeout(timer);
      timer = setTimeout(changed, 500);
    };
    screen.on('display-added', later);
    screen.on('display-removed', later);
    screen.on('display-metrics-changed', (_e, _d, metrics) => {
      if (metrics.some((m) => m !== 'workArea')) later();
    });
  }

  private physical(d: Display): Rect {
    const r = screen.dipToScreenRect(null, d.bounds);
    // DIP sizes are rounded at 150 %, so take the exact pixels from the monitor under the centre.
    return this.api.monitorRect({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }) ?? r;
  }

  private all(): { info: DisplayInfo; rect: Rect }[] {
    if (this.cache) return this.cache;
    const primary = screen.getPrimaryDisplay().id;
    this.cache = screen.getAllDisplays().map((d, i) => {
      const rect = this.physical(d);
      return {
        rect,
        info: {
          id: String(d.id), name: (d.label || t('螢幕 {n}', { n: i + 1 })).slice(0, 100),
          width: rect.width, height: rect.height, primary: d.id === primary,
        },
      };
    });
    return this.cache;
  }

  list(): DisplayInfo[] {
    return this.all().map((x) => ({ ...x.info }));
  }

  bounds(id: string): Rect | null {
    return this.all().find((x) => x.info.id === id)?.rect ?? null;
  }
}
