import { t } from '@jrydesk/i18n';
import type { PermissionKey } from '@jrydesk/protocol';
import { useState, type ReactNode } from 'react';
import { useApp } from '../app.ts';
import { ClipboardView } from './clip.tsx';
import { Files } from './Files.tsx';
import { ModePicker, SpeedField } from './Help.tsx';
import { useConfirm } from './hooks.ts';
import type { PadSet } from '../input/pads.ts';
import { byTouch } from '../lib/env.ts';
import { PadsView, padsLocked } from './Pads.tsx';
import { Icon, type IconName } from './icons.tsx';
import { Btn } from './paper.tsx';
import { Sheet } from './Sheet.tsx';
import { PrivacyView, drawingBlocked, useElapsed } from './tools.tsx';
import { ActionsView, ChatView, DisplayView, QualityView, StatsView, qualityName } from './views.tsx';

export type PanelView = 'main' | 'pointer' | 'display' | 'quality' | 'clipboard' | 'files' | 'chat' | 'actions' | 'stats' | 'privacy' | 'pads';

const titles = (): Record<Exclude<PanelView, 'main'>, string> => ({
  pointer: t('輸入模式'), display: t('螢幕'), quality: t('畫質'), clipboard: t('剪貼簿'), files: t('檔案'), chat: t('聊天'), actions: t('動作'), stats: t('連線資訊'), privacy: t('黑屏'), pads: t('虛擬按鍵'),
});
const NEEDS: Partial<Record<PanelView, PermissionKey>> = { clipboard: 'clipboard', files: 'files', privacy: 'privacy', pads: 'input' };

interface PanelProps {
  start: PanelView;
  onClose(): void;
  onKeyboard(): void;
  onSound(): void;
  onDraw(): void;
  onMouseRow(): void;
  onHelp(): void;
  onPads(set: PadSet): void;
}

export function Panel({ start, onClose, onKeyboard, onSound, onDraw, onMouseRow, onHelp, onPads }: PanelProps) {
  const { session, state, prefs, member, storage } = useApp();
  const [view, setView] = useState<PanelView>(start);
  const [asking, disconnect] = useConfirm(() => session.disconnect());
  const { permissions, features } = state;
  const phone = features.has('touch');
  const time = useElapsed(state.recording?.since);
  const need = NEEDS[view];
  const shown = need && !permissions[need] ? 'main' : view;

  if (shown !== 'main') {
    return (
      <Sheet title={titles()[shown]} onClose={onClose} onBack={() => setView('main')} tall={shown === 'files' || shown === 'chat'}>
        {shown === 'pointer' && <PointerView onButtons={onMouseRow} />}
        {shown === 'display' && <DisplayView />}
        {shown === 'quality' && <QualityView />}
        {shown === 'clipboard' && <ClipboardView />}
        {shown === 'files' && <Files />}
        {shown === 'chat' && <ChatView />}
        {shown === 'actions' && <ActionsView editing onDone={onClose} />}
        {shown === 'stats' && <StatsView />}
        {shown === 'pads' && <PadsView desk={false} onEdit={onPads} onDone={onClose} />}
        {shown === 'privacy' && <PrivacyView onDone={onClose} />}
      </Sheet>
    );
  }

  const tile = (icon: IconName, label: string, onClick: () => void, o: { need?: PermissionKey; on?: boolean; badge?: number; note?: string; pro?: boolean } = {}) => {
    const off = o.need !== undefined && !permissions[o.need];
    return (
      <button className="tile" disabled={off} aria-pressed={o.on} onClick={onClick}>
        <Icon name={icon} />
        {o.pro ? <span className="with-plan">{label}<small className="plan-badge" data-plan="paid">Pro</small></span> : <span>{label}</span>}
        {(off || o.note) && <small>{off ? t('未開放') : o.note}</small>}
        {!!o.badge && <span className="badge">{o.badge}</span>}
      </button>
    );
  };
  const noDrawing = drawingBlocked(state);
  const record = () => {
    if (state.recording) void session.stopRecording();
    else session.startRecording();
    onClose();
  };
  const display = state.displays.findIndex((d) => d.id === state.activeDisplayId);
  return (
    <Sheet title={state.hostName} onClose={onClose}>
      <Group title={t('操控')}>
        {tile('keyboard', t('鍵盤'), onKeyboard, { need: 'input' })}
        {!phone && byTouch() && tile(prefs.mode === 'touch' ? 'touch' : 'mouse', t('輸入模式'), () => setView('pointer'), { need: 'input', note: prefs.mode === 'touch' ? t('觸控') : t('滑鼠') })}
        {!phone && byTouch() && prefs.mode === 'trackpad' && tile('ring', t('游標圓環'), () => storage.setPrefs({ aim: !prefs.aim }), { need: 'input', on: prefs.aim, note: prefs.aim ? t('開') : t('關') })}
        {!phone && byTouch() && tile('gamepad', t('虛擬按鍵'), () => (member ? setView('pads') : session.toast(padsLocked())), { need: 'input', pro: !member })}
        {!phone && tile('bolt', t('動作'), () => setView('actions'))}
        {!phone && tile(state.audio ? 'sound' : 'mute', t('聲音'), onSound, { need: 'audio', on: state.audio, note: state.audio ? t('開') : t('關') })}
      </Group>
      <Group title={t('傳送')}>
        {tile('clipboard', t('剪貼簿'), () => setView('clipboard'), { need: 'clipboard' })}
        {!phone && tile('folder', t('檔案'), () => setView('files'), { need: 'files' })}
        {!phone && tile('chat', t('聊天'), () => setView('chat'), { badge: state.unread })}
        {features.has('draw') && tile('pen', t('白板'), () => (noDrawing ? session.toast(noDrawing) : onDraw()), { need: 'draw' })}
      </Group>
      <Group title={t('畫面')}>
        {tile('display', t('螢幕'), () => setView('display'), state.displays.length > 1 ? { note: `${display + 1}／${state.displays.length}` } : {})}
        {tile('quality', t('畫質'), () => setView('quality'), { note: qualityName(state.quality) })}
        {features.has('record') && tile('record', state.recording ? t('停止錄影') : t('錄影'), record, { need: 'record', on: state.recording !== null, ...(state.recording ? { note: time } : {}) })}
        {features.has('privacy') && tile('blackout', t('黑屏'), () => setView('privacy'), { need: 'privacy', on: state.privacy, note: state.privacy ? t('開') : t('關') })}
      </Group>
      <Group title={t('這次連線')}>
        {tile('info', t('連線資訊'), () => setView('stats'), state.people.length > 1 ? { note: t('{n} 人', { n: state.people.length }) } : state.rttMs === null ? {} : { note: `${Math.max(1, Math.round(state.rttMs))} ms` })}
        {!phone && tile(byTouch() ? 'hand' : 'mouse', byTouch() ? t('手勢') : t('操作方式'), onHelp)}
        <button className="tile exit" onClick={disconnect}>
          <Icon name="exit" />
          <span aria-live="assertive">{asking ? t('確定中斷？') : t('中斷連線')}</span>
        </button>
      </Group>
    </Sheet>
  );
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="tile-group">
    <h3>{title}</h3>
    <div className="tiles">{children}</div>
  </section>
);

function PointerView({ onButtons }: { onButtons(): void }) {
  const { prefs, storage } = useApp();
  return (
    <div className="stack">
      <ModePicker value={prefs.mode} onChange={(mode) => storage.setPrefs({ mode })} />
      {prefs.mode === 'trackpad' && <SpeedField />}
      <Btn className="wide" onClick={onButtons}>
        <Icon name="mouse" />
        {t('顯示滑鼠按鈕')}
      </Btn>
    </div>
  );
}
