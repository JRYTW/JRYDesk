import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { language } from '@jrydesk/i18n';
import { signInCode } from '@jrydesk/protocol';

export type LoopbackEnd = { code: string } | { problem: 'cancelled' | 'expired' | 'unreachable' };

const HEADERS = {
  'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', Connection: 'close',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
/** For the last page to leave. */
const CLOSE_MS = 3000;

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (text: string) => `<!doctype html><html lang="${language()}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>JRYDesk</title>
<style>:root{color-scheme:light dark}body{font:1.1rem/1.6 "Segoe UI",system-ui,sans-serif;max-width:26rem;margin:30vh auto 0;padding:0 1.5rem;text-align:center}</style>
<p>${escape(text)}</p></html>`;

/**
 * Where the browser brings the answer of a sign-in to: an address on this PC that nobody else can reach. It takes one answer,
 * with the `state` that only the sign-in knows. Whatever else comes gets a 404 and changes nothing.
 */
export class Loopback {
  readonly end: Promise<LoopbackEnd>;
  private resolve!: (end: LoopbackEnd) => void;
  private readonly server = createServer({ headersTimeout: 10_000, requestTimeout: 10_000, maxHeaderSize: 8192 }, (req, res) => this.serve(req, res));
  private readonly timer: NodeJS.Timeout;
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

  cancel(): void {
    this.finish({ problem: 'cancelled' });
  }

  /** What the browser shows at last. */
  close(text: string): void {
    clearTimeout(this.timer);
    this.waiting?.writeHead(200, HEADERS).end(page(text));
    this.waiting = null;
    this.server.close();
    setTimeout(() => this.server.closeAllConnections(), CLOSE_MS).unref();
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
    if (this.done || req.method !== 'GET' || req.headers.host !== `127.0.0.1:${this.port}` || !url.startsWith('/?')) return none();
    const code = signInCode(url, this.state);
    const q = new URLSearchParams(url.slice(2));
    if (!code && (q.get('state') !== this.state || !q.has('error'))) return none();
    this.waiting = res;
    this.finish(code ? { code } : { problem: q.get('error') === 'cancelled' ? 'cancelled' : 'unreachable' });
  }
}
