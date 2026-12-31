import { t } from '@jrydesk/i18n';
import { installFilters } from '@jrydesk/paper';
import { createRoot } from 'react-dom/client';
import { AppContext } from './app.ts';
import { canCopyImage, copyImage, openBlob, saveBlob, savedName } from './lib/save.ts';
import { betterWay, deviceName, isStandalone, takeHash } from './lib/env.ts';
import { followLook } from './lib/look.ts';
import { followClipboard, whenTouched } from './lib/web-clipboard.ts';
import { AppStorage, KEYS, webStorage } from './lib/storage.ts';
import { keepWanted, takeWanted } from './lib/wanted.ts';
import { watchViewport } from './lib/viewport.ts';
import { Account, isMember, isOut } from './session/account.ts';
import { BookSync } from './session/book.ts';
import type { ConnectionDeps } from './session/connection.ts';
import { SessionController, type Platform } from './session/controller.ts';
import { Presence } from './session/presence.ts';
import { memoryTarget, recorder, recordingType } from './session/recorder.ts';
import { App, CrashGuard } from './ui/App.tsx';
import { offerText } from './ui/clip.tsx';
import '@jrydesk/paper/paper.css';
import './styles.css';
import './phone.css';

/** What a browser can do with things that come from the PC. Saving needs a tap, so each of them waits in a message for one. */
const webPlatform = (account: Account) => (session: SessionController): Platform => {
  return {
    badge: () => account.badge(),
    openPlan: () => account.show(),
    ...(recordingType()
      ? {
          record: recorder(memoryTarget((blob, name) =>
            session.toast(t('錄影完成'), { stay: true, key: `record ${name}`, actions: [{ label: t('儲存'), run: () => saveBlob(blob, name) }] }))),
        }
      : {}),
    clipArrived: ({ offer, step, saved }) => {
      const text = offerText(offer);
      if (step === 'there') session.toast(t('電腦複製了{text}', { text }), { key: 'clip', actions: [{ label: t('取回'), run: () => void session.clip.fetch() }] });
      else if (step === 'failed') session.toast(t('無法取回{text}', { text }), { key: 'clip', actions: [{ label: t('重試'), run: () => void session.clip.fetch() }] });
      else if (saved?.blob) {
        const { blob } = saved;
        if (offer.kind === 'image' && canCopyImage()) {
          void copyImage(blob).then((ok) => (ok ? null : whenTouched(() => void copyImage(blob))));
          return;
        }
        session.toast(t('已取回{text}', { text }), { key: 'clip', actions: [{ label: t('儲存'), run: () => saveBlob(blob, savedName(offer.name, blob)) }] });
      }
    },
    printArrived: (offer, { blob }) => {
      if (!blob) return;
      session.toast(t('電腦印出了「{name}」', { name: offer.name }), {
        stay: true, key: `print ${offer.id}`,
        actions: [{ label: t('開啟並列印'), run: () => openBlob(blob, offer.name) }, { label: t('儲存'), run: () => saveBlob(blob, offer.name) }],
      });
    },
  };
};

export function mount(deps: ConnectionDeps): void {
  // First of all, so that the password leaves the address bar before anything else runs.
  const { link, answer } = takeHash();
  const local = webStorage(() => localStorage);
  const tab = webStorage(() => sessionStorage);
  // On the home screen the tab ends whenever the phone needs room, though nobody closed it.
  const storage = new AppStorage(local, tab, isStandalone() ? local : tab);
  followLook(storage, { locales: () => navigator.languages, page: true });
  const book = new BookSync({ kv: local, storage, origin: location.origin });
  const presence = new Presence({ storage, origin: location.origin });
  const account = new Account({ local, session: tab, origin: location.origin, device: () => ({ id: storage.deviceId, name: deviceName(), kind: 'web' }),
    open: (url) => {
      // The way to Google and back starts this page anew.
      keepWanted(tab, session.shutOut);
      location.assign(url);
    },
  });
  const session: SessionController = new SessionController({ storage, deps: { ...deps, pass: () => account.passForServer() }, clientName: deviceName(), platform: webPlatform(account) });
  followClipboard(session, storage);

  // Safari ignores user-scalable=no; this stops its page zoom.
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
    document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') session.onHidden();
    else {
      session.onVisible();
      void book.sync();
      void account.refresh();
    }
  });
  window.addEventListener('pagehide', () => session.onHidden());
  window.addEventListener('pageshow', (e) => e.persisted && session.onVisible());
  window.addEventListener('online', () => session.retryNow());
  window.addEventListener('hashchange', () => {
    const { link: next } = takeHash();
    if (next) session.connect(next.hostId, next.password);
  });
  watchViewport();
  installFilters();
  book.start();
  let was = account.state();
  account.subscribe(() => {
    const { me, signedIn } = account.state();
    if (me === was.me && signedIn === was.signedIn) return;
    const arrived = signedIn && !was.signedIn;
    was = account.state();
    // While the server cannot be reached, what it said last still holds.
    if (me || !signedIn) void book.follow(me?.book ?? null);
    void session.showBadge();
    if (arrived && session.shutOut) session.retry();
  });
  let failed = session.state().error;
  session.subscribe(() => {
    const { error } = session.state();
    if (error === failed) return;
    failed = error;
    // Signed out somewhere else, perhaps: then the page should know.
    if (error === 'signal:server-key') void account.refresh(true);
  });
  void account.start(answer).then(() => {
    const { signedIn, sure, error: problem } = account.state();
    // Whoever signs in hears again what their plan brings.
    if (answer && signedIn && !sure && !problem) storage.setPrefs({ welcomed: false });
    const wanted = answer && signedIn ? takeWanted(tab) : null;
    if (!wanted) return;
    account.show(false);
    session.connect(wanted.hostId, wanted.password);
  });
  // Without a word, Safari may empty the storage of a page.
  void navigator.storage?.persist?.().catch(() => false);

  const begin = () => {
    if (link) session.connect(link.hostId, link.password);
    else if (storage.active && storage.token('resume', storage.active)) session.connect(storage.active);
  };
  const better = tab.get(KEYS.stay) ? null : betterWay();

  createRoot(document.getElementById('root')!).render(
    <AppContext value={{ session, storage, book, account, presence, isMember: () => isMember(account.state()), isOut: () => isOut(account.state()) }}>
      <CrashGuard>
        <App
          unsupported={typeof RTCPeerConnection === 'undefined'} better={better}
          onStay={() => {
            tab.set(KEYS.stay, '1');
            begin();
          }}
        />
      </CrashGuard>
    </AppContext>,
  );

  if (!better) begin();
}
