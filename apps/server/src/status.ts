import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { ACCOUNT_PATH, MAX_STATUS_HOSTS, STATUS_PATH, type AccountInfo } from '@jrydesk/protocol';
import { Problem, json, readJson, refuse, setApiHeaders } from './http.ts';
import { clientIp, limitKey, sameOrigin } from './ip.ts';
import { RateLimiter } from './limits.ts';

const MAX_STATUS_BYTES = 32 * 1024;

export interface StatusDeps {
  /** Only for those who know the proof that the computer registered. */
  isPresent(hostId: string, proof: string): boolean;
  trustProxy: boolean;
  log(message: string): void;
}

/** /api/status, and the answer of a server without accounts to everything about them. */
export class StatusApi {
  /** Room for a household of devices with long lists that ask every 30 seconds. */
  private readonly requests = new RateLimiter(120);

  constructor(private readonly deps: StatusDeps) {}

  static handles(url = ''): boolean {
    const path = url.split('?')[0]!;
    return path === STATUS_PATH || path.startsWith(`${ACCOUNT_PATH}/`);
  }

  readonly handle: RequestListener = (req, res) => {
    this.serve(req, res).catch((e: Error) => {
      if (e instanceof Problem) return refuse(req, res, e.code);
      // A caller that hangs up is none of our problems.
      if (!req.destroyed || req.complete) this.deps.log(`status request failed: ${e.message}`);
      if (res.headersSent) res.destroy();
      else json(res, 500, {});
    });
  };

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    setApiHeaders(res);
    if (!sameOrigin(req.headers.origin, req.headers.host)) throw new Problem('forbidden');
    this.requests.sweep();
    if (!this.requests.allow(limitKey(clientIp(req, this.deps.trustProxy)))) throw new Problem('rate-limited');
    const what = `${req.method} ${req.url!.split('?')[0]}`;
    if (what === `POST ${STATUS_PATH}`) return json(res, 200, { online: this.online(await readJson(req, MAX_STATUS_BYTES)) });
    if (what === `GET ${ACCOUNT_PATH}/info`) return json(res, 200, { signIn: false, limits: false, guests: true } satisfies AccountInfo);
    throw new Problem('off');
  }

  private online({ hosts }: Record<string, unknown>): string[] {
    if (!Array.isArray(hosts) || hosts.length > MAX_STATUS_HOSTS) throw new Problem('bad-request');
    const online = new Set<string>();
    for (const h of hosts as ({ id?: unknown; proof?: unknown } | null)[]) {
      if (typeof h?.id !== 'string' || typeof h.proof !== 'string') throw new Problem('bad-request');
      // Unknown, offline and a wrong proof look the same.
      if (this.deps.isPresent(h.id, h.proof)) online.add(h.id);
    }
    return [...online];
  }
}
