import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { signInCode } from '@jrydesk/protocol';
import { signInPage, type PageEnd, type PageLook } from './sign-in-page.ts';

export type LoopbackEnd = { code: string } | { problem: 'cancelled' | 'expired' | 'unreachable' };

/** Another tab of the same sign-in may come back later: it gets the last page as well, instead of an error of the browser. */
const LINGER_MS = 10 * 60_000;

/**
 * Where the browser brings the answer of a sign-in to: an address on this PC that nobody else can reach. It takes one answer,
 * with the `state` that only the sign-in knows. Whatever else comes gets a 404 and changes nothing.
 */
export class Loopback {
  readonly end: Promise<LoopbackEnd>;
  private resolve!: (end: LoopbackEnd) => void;
  private readonly server = createServer({ headersTimeout: 10_000, requestTimeout: 10_000, maxHeaderSize: 8192 }, (req, res) => this.serve(req, res));
  private timer: NodeJS.Timeout;
  private last: { html: string; headers: Record<string, string> } | null = null;
  private waiting: ServerResponse | null = null;
  private done = false;

  private constructor(private readonly state: string, ms: number) {
    this.end = new Promise((r) => (this.resolve = r));
    this.server.maxConnections = 20;
    this.timer = setTimeout(() => this.finish({ problem: 'expired' }), ms);
  }

  static async open(state: string, ms: number): Promise<Loopback> {
    const l = new Loopback(state, ms);
    await new Promise<void>((ok, no) => l.server.once('error', no).listen(0, '127.0.0.1', ok)).catch((e) => {
      clearTimeout(l.timer);
      throw e;
    });
    return l;
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  /** The browser was opened once more: the time begins anew. */
  extend(ms: number): void {
    if (this.done) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.finish({ problem: 'expired' }), ms);
  }

  cancel(): void {
    this.finish({ problem: 'cancelled' });
  }

  /** What the browser shows at last. */
  close(end: PageEnd, look: PageLook): void {
    clearTimeout(this.timer);
    this.last = signInPage(end, look);
    this.waiting?.writeHead(200, this.last.headers).end(this.last.html);
    this.waiting = null;
    this.server.unref();
    setTimeout(() => {
      this.server.close();
      this.server.closeAllConnections();
    }, LINGER_MS).unref();
  }

  private finish(end: LoopbackEnd): void {
    if (this.done) return;
    this.done = true;
    clearTimeout(this.timer);
    this.resolve(end);
  }

  private serve(req: IncomingMessage, res: ServerResponse): void {
    const url = req.url ?? '';
    const none = () => void res.writeHead(404, { Connection: 'close', 'Content-Length': 0 }).end();
    // By name it could be a page of the internet whose address was turned to this PC.
    if (req.method !== 'GET' || req.headers.host !== `127.0.0.1:${this.port}` || !url.startsWith('/?')) return none();
    const code = signInCode(url, this.state);
    const q = new URLSearchParams(url.slice(2));
    if (!code && (q.get('state') !== this.state || !q.has('error'))) return none();
    if (this.last) return void res.writeHead(200, this.last.headers).end(this.last.html);
    if (this.done) return none();
    this.waiting = res;
    this.finish(code ? { code } : { problem: q.get('error') === 'cancelled' ? 'cancelled' : 'unreachable' });
  }
}
