import { createContext, useContext, useSyncExternalStore } from 'react';
import type { AppStorage } from './lib/storage.ts';
import type { Account } from './session/account.ts';
import type { BookSync } from './session/book.ts';
import type { SessionController } from './session/controller.ts';
import type { Presence } from './session/presence.ts';

export interface AppServices {
  session: SessionController;
  storage: AppStorage;
  /** Only the web app; on Windows the main window has the address book and the account. */
  book?: BookSync;
  account?: Account;
  presence?: Presence;
}

export const AppContext = createContext<AppServices | null>(null);

export function useApp() {
  const app = useContext(AppContext)!;
  return {
    ...app,
    state: useSyncExternalStore(app.session.subscribe, app.session.state),
    hosts: useSyncExternalStore(app.storage.subscribe, app.storage.hosts),
    prefs: useSyncExternalStore(app.storage.subscribe, app.storage.prefs),
  };
}
