import { t } from '@jrydesk/i18n';
import { useRef, useSyncExternalStore, type Ref } from 'react';
import type { Modifier, StickyModifiers } from '../input/keyboard.ts';
import { Icon } from './icons.tsx';
import { Cut } from './paper.tsx';

interface KeyDef {
  code: string;
  label: string;
  name?: string;
  repeat?: boolean;
}

const MODS: { code: Modifier; label: string }[] = [
  { code: 'ControlLeft', label: 'Ctrl' },
  { code: 'AltLeft', label: 'Alt' },
  { code: 'ShiftLeft', label: 'Shift' },
  { code: 'MetaLeft', label: 'Win' },
];
const keys = (): KeyDef[] => [
  { code: 'ArrowLeft', label: '←', name: t('左'), repeat: true },
  { code: 'ArrowUp', label: '↑', name: t('上'), repeat: true },
  { code: 'ArrowDown', label: '↓', name: t('下'), repeat: true },
  { code: 'ArrowRight', label: '→', name: t('右'), repeat: true },
  { code: 'Delete', label: 'Del', repeat: true },
  { code: 'Home', label: 'Home' },
  { code: 'End', label: 'End' },
  { code: 'PageUp', label: 'PgUp', repeat: true },
  { code: 'PageDown', label: 'PgDn', repeat: true },
  ...Array.from({ length: 12 }, (_, i) => ({ code: `F${i + 1}`, label: `F${i + 1}` })),
];
const stickyName = (key: string, state: 'off' | 'once' | 'locked'): string => (state === 'once' ? t('{key}，下一個鍵生效', { key }) : state === 'locked' ? t('{key}，已鎖定', { key }) : key);

interface KeyRowProps {
  ref: Ref<HTMLDivElement>;
  sticky: StickyModifiers;
  onPress(code: string): void;
  onHide(): void;
}

export function KeyRow({ ref, sticky, onPress, onHide }: KeyRowProps) {
  const mods = useSyncExternalStore(sticky.subscribe, sticky.snapshot);
  return (
    // Keeps the focus, and with it the iOS keyboard, in the text field.
    <div className="key-row sheeted" ref={ref} role="toolbar" aria-label={t('特殊鍵')} onMouseDown={(e) => e.preventDefault()}>
      <Cut round={0} />
      <div className="keys">
        <Key def={{ code: 'Escape', label: 'Esc' }} onPress={onPress} />
        <Key def={{ code: 'Tab', label: 'Tab' }} onPress={onPress} />
        {MODS.map((m) => (
          <button
            key={m.code}
            className={`key mod ${mods[m.code]}`}
            aria-pressed={mods[m.code] !== 'off'}
            aria-label={stickyName(m.label, mods[m.code])}
            onClick={() => sticky.tap(m.code, performance.now())}
          >
            {m.label}
          </button>
        ))}
        {keys().map((k) => (
          <Key key={k.code} def={k} onPress={onPress} />
        ))}
      </div>
      <button className="key hide" aria-label={t('收起鍵盤')} onClick={onHide}>
        <Icon name="hideKeyboard" />
      </button>
    </div>
  );
}

function Key({ def, onPress }: { def: KeyDef; onPress(code: string): void }) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const repeated = useRef(false);
  const stop = () => clearTimeout(timer.current);
  return (
    <button
      className="key"
      aria-label={def.name}
      // Pressed on click rather than on touch, because the row scrolls.
      onClick={() => {
        if (!repeated.current) onPress(def.code);
        repeated.current = false;
      }}
      onPointerDown={() => {
        repeated.current = false;
        if (!def.repeat) return;
        const again = () => {
          repeated.current = true;
          onPress(def.code);
          timer.current = setTimeout(again, 60);
        };
        timer.current = setTimeout(again, 400);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onPointerLeave={stop}
      onContextMenu={(e) => e.preventDefault()}
      ref={(el) => {
        if (!el) stop();
      }}
    >
      {def.label}
    </button>
  );
}
