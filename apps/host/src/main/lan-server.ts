import path from 'node:path';
import { app } from 'electron';
import { DEFAULT_PORT } from '@jrydesk/protocol';
import { startServer, type RunningServer, type ServerOptions } from '@jrydesk/server';
import { clientDir } from './desk-windows.ts';
import { env } from './env.ts';

const PORT_ATTEMPTS = 10;
/** The host before this one may need a moment to let go of its port, and links and bookmarks contain it. */
const PATIENCE_MS = 3000;
const RETRY_MS = 200;
/** Whoever opens the page of this PC can sync there, but strangers in the network must not fill its disk. */
const MAX_BOOKS = 20;

export const FIRST_PORT = env.port ?? DEFAULT_PORT;
export const LAST_PORT = FIRST_PORT + PORT_ATTEMPTS;

/** The server for the local network, inside the app. Null when no port is free. */
export const startLanServer = (waitForPort: boolean): Promise<RunningServer | null> =>
  listenLocally(waitForPort, { dataDir: path.join(app.getPath('userData'), 'server'), clientDir: clientDir(), maxBooks: MAX_BOOKS });

/** On the first free port of ours. */
export async function listenLocally(waitForPort: boolean, options: Omit<ServerOptions, 'port'>): Promise<RunningServer | null> {
  const patient = Date.now() + (waitForPort ? PATIENCE_MS : 0);
  for (let port = FIRST_PORT; port <= LAST_PORT; ) {
    try {
      return await startServer({ ...options, port });
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException;
      // EACCES: Windows reserves port ranges for Hyper-V and refuses them this way.
      if (code !== 'EADDRINUSE' && code !== 'EACCES') return null;
      if (code === 'EADDRINUSE' && port === FIRST_PORT && Date.now() < patient) await new Promise((r) => setTimeout(r, RETRY_MS));
      else port++;
    }
  }
  return null;
}
