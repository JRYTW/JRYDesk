import { t } from '@jrydesk/i18n';
import { useApp } from '../app.ts';
import { byTouch } from '../lib/env.ts';
import { radioKeys } from './controls.tsx';
import type { PointerMode } from '../input/pointer.ts';
import { Icon } from './icons.tsx';
import { Btn } from './paper.tsx';
import { Sheet } from './Sheet.tsx';

export function Help({ onClose, onTutorial }: { onClose(): void; onTutorial(): void }) {
  const { prefs, storage } = useApp();
  const fingers = byTouch();
  const touch = prefs.mode === 'touch';
  const rows: [string, string][] = !fingers ? [
    [t('移動滑鼠'), t('移動游標')],
    [t('左鍵、右鍵、中鍵'), t('和平常一樣')],
    [t('滾輪'), t('捲動')],
    [t('打字'), t('直接輸入到對方裝置')],
    ['Ctrl+Alt+Home', t('從鍵盤打開選單')],
    [t('點浮球'), t('打開選單')],
    [t('按住浮球拖曳'), t('移動浮球')],
  ] : [
    [t('單指滑動'), touch ? t('游標跟著手指') : t('移動游標')],
    [t('點一下'), t('左鍵')],
    [t('點兩下'), t('雙擊')],
    [t('點一下再按住拖'), t('拖曳')],
    [t('長按'), t('右鍵')],
    [t('雙指開合、移動'), t('縮放、移動畫面')],
    [t('三指滑動'), t('捲動')],
    [t('三指點一下'), t('中鍵')],
  ];
  return (
    <Sheet title={fingers ? t('手勢一覽') : t('操作方式')} onClose={onClose}>
      <div className="stack">
        {fingers && <ModePicker value={prefs.mode} onChange={(mode) => storage.setPrefs({ mode })} />}
        <dl className="gestures">
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        {fingers && (
          <Btn kind="go" className="wide" onClick={onTutorial}>
            {t('練習手勢')}
          </Btn>
        )}
      </div>
    </Sheet>
  );
}

const modes = (): { mode: PointerMode; icon: 'mouse' | 'touch'; label: string; note: string }[] => [
  { mode: 'trackpad', icon: 'mouse', label: t('滑鼠模式'), note: t('畫面就是觸控板') },
  { mode: 'touch', icon: 'touch', label: t('觸控模式'), note: t('點哪裡就按哪裡') },
];

export function ModePicker({ value, onChange }: { value: PointerMode; onChange(v: PointerMode): void }) {
  return (
    <div className="modes" role="radiogroup" aria-label={t('輸入模式')} onKeyDown={radioKeys}>
      {modes().map((m) => (
        <Btn key={m.mode} role="radio" aria-checked={value === m.mode} tabIndex={value === m.mode ? 0 : -1} onClick={() => onChange(m.mode)}>
          <Icon name={m.icon} />
          <span>
            {m.label}
            <small>{m.note}</small>
          </span>
        </Btn>
      ))}
    </div>
  );
}

export function SpeedField() {
  const { prefs, storage } = useApp();
  return (
    <label className="field">
      <span>{t('游標速度')}</span>
      <input type="range" min={0.5} max={2} step={0.1} value={prefs.speed} onChange={(e) => storage.setPrefs({ speed: Number(e.target.value) })} />
    </label>
  );
}
