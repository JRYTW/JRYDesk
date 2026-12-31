import { t } from '@jrydesk/i18n';
import { installFilters } from '@jrydesk/paper';
import { createRoot } from 'react-dom/client';
import { AppContext } from '../app.ts';
import { followLook, wearLook } from '../lib/look.ts';
import { watchViewport } from '../lib/viewport.ts';
import type { ConnectionDeps } from '../session/connection.ts';
import { SessionController } from '../session/controller.ts';
import { CrashGuard, Notice } from '../ui/App.tsx';
import type { DeskBridge, DeskInfo } from './bridge.ts';
import { DeskApp } from './DeskApp.tsx';
import { NewDesk } from './NewDesk.tsx';
import { deskPlatform, saveToDisk } from './platform.ts';
import { deskStorage } from './storage.ts';
import '@jrydesk/paper/paper.css';
import '../styles.css';
import './desktop.css';

const root = () => createRoot(document.getElementById('root')!);

export function mountNotice(title: string, text: string): void {
  installFilters();
  root().render(<Notice title={title} text={text} />);
}

export function mountNew(bridge: DeskBridge, info: DeskInfo): void {
  wearLook(info.look, { locales: info.locales, page: false });
  bridge.onLook((look) => wearLook(look, { locales: info.locales, page: false }));
  void bridge.setTitle(`${t('新視窗')} - JRYDesk`);
  installFilters();
  root().render(<NewDesk bridge={bridge} />);
}

export function mountDesk(bridge: DeskBridge, info: DeskInfo, deps: ConnectionDeps): SessionController {
  const storage = deskStorage(info, bridge);
  followLook(storage, { locales: () => info.locales, page: false });
  bridge.onLook((look) => storage.setPrefs({ look }));
  let door = info.door ?? null;
  const session = new SessionController({
    storage, clientName: info.deviceName, platform: (s) => deskPlatform(bridge, s, (d) => (door = d)),
    deps: { ...deps, pass: () => bridge.pass(), door: () => door && { key: door.key, open: () => new WebSocket(door!.url) } },
  });
  saveToDisk(session.files, bridge);
  installFilters();
  watchViewport();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') session.onHidden();
    else session.onVisible();
  });
  // Coming back from the main window, where a licence code may have been entered.
  window.addEventListener('focus', () => void session.showBadge());
  window.addEventListener('online', () => session.retryNow());
  window.addEventListener('pagehide', () => session.disconnect());
  bridge.onLeave(() => session.disconnect());
  // A file dropped next to its target would replace this page.
  for (const type of ['dragover', 'drop']) window.addEventListener(type, (e) => e.preventDefault());

  root().render(
    <AppContext value={{ session, storage, isMember: () => info.member, isOut: () => info.out }}>
      <CrashGuard>
        <DeskApp bridge={bridge} />
      </CrashGuard>
    </AppContext>,
  );
  session.connect(info.hostId, info.password);
  return session;
}
