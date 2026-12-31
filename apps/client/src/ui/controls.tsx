import type { KeyboardEvent, ReactNode } from 'react';
import type { Quality } from './views.tsx';

/** A radio group is one stop of the Tab key; the arrows move the choice. For the element with role=radiogroup. */
export function radioKeys(e: KeyboardEvent<HTMLElement>): void {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  if (!step) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=radio]:not(:disabled)')];
  const at = all.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  e.preventDefault();
  e.stopPropagation();
  const next = all[(at + step + all.length) % all.length]!;
  next.focus();
  next.click();
}

/** Few choices side by side. */
export function Segments<T extends string>({ label, items, value, onPick }: { label: string; items: readonly (readonly [T, string])[]; value: T; onPick(v: T): void }) {
  return (
    <div className="segments" role="radiogroup" aria-label={label} onKeyDown={radioKeys}>
      {items.map(([id, name]) => (
        <button key={id} type="button" role="radio" aria-checked={id === value} tabIndex={id === value ? 0 : -1} onClick={() => onPick(id)}>
          {name}
        </button>
      ))}
    </div>
  );
}

export function Check({ label, note, checked, onChange }: { label: string; note?: string; checked: boolean; onChange(on: boolean): void }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        {note && <small>{note}</small>}
      </span>
    </label>
  );
}

const BARS: Record<Quality, number> = { good: 3, fair: 2, poor: 1 };

/** How good the connection is, as on a phone. In the colour of the text, unless something is wrong. */
export function Signal({ quality }: { quality: Quality }) {
  return (
    <svg className={`signal ${quality}`} viewBox="0 0 15 12" aria-hidden="true">
      {[4, 8, 12].map((h, i) => (
        <rect key={h} x={i * 5.5} y={12 - h} width="4" height={h} rx="1" className={i < BARS[quality] ? 'on' : undefined} />
      ))}
    </svg>
  );
}

/** Only for screen readers. */
export const Hidden = ({ children }: { children: ReactNode }) => <span className="hidden">{children}</span>;
