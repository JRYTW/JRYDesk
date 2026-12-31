import { LANGUAGES, t } from '@jrydesk/i18n';
import { LOOK_PALETTES, TEXT_SIZES, type Look, type LookPalette } from '@jrydesk/paper';
import { useApp } from '../app.ts';
import { Check, Segments, radioKeys } from './controls.tsx';
import { Btn } from './paper.tsx';
import { Sheet } from './Sheet.tsx';

const paletteName = (p: LookPalette): string => ({ ember: t('亮橘'), ocean: t('海洋'), graphite: t('石墨'), terracotta: t('陶土'), plum: t('梅紫') })[p];

/** Everything here shows at once, on the page itself. */
export function LookSheet({ onClose, onBack }: { onClose(): void; onBack(): void }) {
  const { prefs, storage } = useApp();
  const { look } = prefs;
  const set = (patch: Partial<Look>) => storage.setPrefs({ look: { ...look, ...patch } });
  const size = (TEXT_SIZES as readonly number[]).indexOf(look.size);
  return (
    <Sheet title={t('外觀')} onClose={onClose} onBack={onBack}>
      <div className="stack">
        <div className="field">
          <span>{t('主題')}</span>
          <Segments label={t('主題')} value={look.theme} onPick={(theme) => set({ theme })} items={[['system', t('系統')], ['light', t('淺色')], ['dark', t('深色')]]} />
        </div>
        <div className="field">
          <span>{t('配色')}</span>
          <div className="swatches" role="radiogroup" aria-label={t('配色')} onKeyDown={radioKeys}>
            {LOOK_PALETTES.map((p) => (
              <button key={p} type="button" role="radio" aria-checked={p === look.palette} tabIndex={p === look.palette ? 0 : -1} onClick={() => set({ palette: p })}>
                <i className={`swatch ${p}`} />
                {paletteName(p)}
              </button>
            ))}
          </div>
        </div>
        <div className="field" role="group" aria-label={t('字體大小')}>
          <span>{t('字體大小')}</span>
          <div className="stepper">
            <Btn className="square" aria-label={t('縮小字體')} disabled={size <= 0} onClick={() => set({ size: TEXT_SIZES[size - 1]! })}>
              <span className="letter-small">A</span>
            </Btn>
            <output aria-live="polite">{look.size}%</output>
            <Btn className="square" aria-label={t('放大字體')} disabled={size >= TEXT_SIZES.length - 1} onClick={() => set({ size: TEXT_SIZES[size + 1]! })}>
              <span className="letter-large">A</span>
            </Btn>
          </div>
        </div>
        <Check label={t('高對比')} checked={look.contrast} onChange={(contrast) => set({ contrast })} />
        <Check label={t('減少動態效果')} checked={look.calm} onChange={(calm) => set({ calm })} />
        <label className="field">
          <span>{t('語言')}</span>
          <select value={look.language} onChange={(e) => set({ language: e.target.value })}>
            <option value="system">{t('系統')}</option>
            {LANGUAGES.map((l) => (
              <option key={l.id} value={l.id} lang={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
      </div>
    </Sheet>
  );
}
