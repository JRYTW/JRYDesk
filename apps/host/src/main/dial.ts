import { net } from 'electron';
import { Line, Ways, type Socket } from '@jrydesk/protocol';
import { direct, type Dial } from './signaling-client.ts';

/** With everything that Windows knows about this network: proxies, also those that a script or the network itself names, and certificates. */
function likeBrowsers(url: string): Socket {
  const ws = new net.WebSocket(url);
  // Its own events differ a little from those of a page.
  return ws as unknown as Socket;
}

/**
 * Networks of schools and companies often let only browsers out, through a proxy, and some of them no WebSockets.
 * The straight way comes after that: it helps where Windows has a proxy that is gone.
 */
export function dialServer(url: string): Dial {
  const origin = new URL(url.replace(/^ws/, 'http')).origin;
  const ways = new Ways(() => likeBrowsers(url), () => direct(url), () => new Line(origin, ((u: string, init: RequestInit) => net.fetch(u, init)) as typeof fetch));
  return () => ways.open();
}

/** What stands in the way. `null`: the server can be reached. */
export type Obstacle = 'no-network' | 'no-name' | 'no-way' | 'certificate' | 'proxy' | 'stranger';

const CAUSES: readonly [RegExp, Obstacle][] = [
  [/ERR_INTERNET_DISCONNECTED/, 'no-network'],
  [/ERR_NAME_|ERR_DNS_|ERR_ICANN_/, 'no-name'],
  [/ERR_PROXY_|ERR_TUNNEL_|ERR_MANDATORY_PROXY|ERR_UNEXPECTED_PROXY|ERR_SOCKS_|ERR_PAC_|ERR_NO_SUPPORTED_PROXIES/, 'proxy'],
  [/ERR_CERT_|ERR_SSL_.*CERT|ERR_BAD_SSL_CLIENT/, 'certificate'],
];
export const causeOf = (message: string): Obstacle => CAUSES.find(([r]) => r.test(message))?.[1] ?? 'no-way';

const LOOK_MS = 8000;

/** Asks the way a browser would, because that says best what is wrong. */
export async function obstacle(server: string, ask: (url: string, init: RequestInit) => Promise<Response> = (u, i) => net.fetch(u, i)): Promise<Obstacle | null> {
  try {
    const r = await ask(`${server}/api/health`, { cache: 'no-store', credentials: 'omit', redirect: 'manual', signal: AbortSignal.timeout(LOOK_MS) });
    if (r.status === 407) return 'proxy';
    // The server itself, but in trouble.
    if (r.status >= 500) return null;
    const v = (await r.json().catch(() => null)) as { ok?: unknown } | null;
    return v?.ok === true ? null : 'stranger';
  } catch (e) {
    return causeOf((e as Error).message);
  }
}
