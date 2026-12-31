import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { LINE_PATH, LINE_WAIT_MS, MAX_LINE_BATCH, MAX_SIGNAL_BYTES } from '@jrydesk/protocol';
import { Problem, json, readBody, refuse, setApiHeaders } from './http.ts';
import { clientIp, sameOrigin } from './ip.ts';

/** Nobody has asked for this long: gone. */
const GONE_MS = 45_000;
/** The end is kept for the one who has not heard of it. */
const LINGER_MS = 30_000;
const GONE = 1006;

/** What the hub needs of a WebSocket. */
export interface Link {
  readonly OPEN: number;
  readonly readyState: number;
  readonly bufferedAmount: number;
  on(event: 'message', fn: (data: Buffer, isBinary: boolean) => void): unknown;
  on(event: 'pong' | 'close', fn: () => void): unknown;
  on(event: 'error', fn: (e: Error) => void): unknown;
  send(data: string): void;
  ping(): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
}

/** A socket of ordinary requests, the other end of `Line`. */
class LineLink extends EventEmitter implements Link {
  readonly OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  /** What is not known to have arrived; the first has the number `from`. */
  private readonly out: string[] = [];
  private from = 0;
  private heard = 0;
  private end: number | null = null;
  private waiting: { res: ServerResponse; timer: NodeJS.Timeout } | null = null;
  private at = Date.now();

  constructor(private readonly gone: () => void) {
    super();
  }

  send(data: string): void {
    if (this.readyState !== 1) return;
    this.out.push(data);
    this.bufferedAmount += data.length;
    this.answer();
  }

  /** A question that waits is a sign of life. */
  ping(): void {
    if (this.waiting || Date.now() - this.at < GONE_MS) this.emit('pong');
  }

  close(code = 1000): void {
    this.finish(code);
  }

  terminate(): void {
    this.finish(GONE);
  }

  hang(res: ServerResponse, n: number): void {
    this.at = Date.now();
    if (n < this.from || n > this.from + this.out.length) return json(res, 409, {});
    for (const old of this.out.splice(0, n - this.from)) this.bufferedAmount -= old.length;
    this.from = n;
    this.release();
    this.waiting = { res, timer: setTimeout(() => this.release(), LINE_WAIT_MS) };
    res.on('close', () => {
      if (this.waiting?.res === res) this.drop();
    });
    if (this.out.length > 0 || this.end !== null) this.answer();
  }

  take(messages: string[], n: number): boolean {
    this.at = Date.now();
    if (n > this.heard) return false;
    for (const m of messages.slice(this.heard - n)) {
      this.heard++;
      if (this.readyState === 1) this.emit('message', Buffer.from(m), false);
    }
    return true;
  }

  private drop(): ServerResponse | null {
    const w = this.waiting;
    this.waiting = null;
    if (w) clearTimeout(w.timer);
    return w?.res ?? null;
  }

  private release(): void {
    const res = this.drop();
    if (!res || res.writableEnded || res.destroyed) return;
    this.at = Date.now();
    json(res, 200, { m: this.out.slice(0, MAX_LINE_BATCH), ...(this.end !== null && this.out.length <= MAX_LINE_BATCH ? { end: this.end } : {}) });
  }

  /** What is said in one go travels together. */
  private answer(): void {
    if (this.waiting) setImmediate(() => (this.out.length > 0 || this.end !== null) && this.release());
  }

  private finish(code: number): void {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.end = code;
    this.answer();
    setTimeout(this.gone, LINGER_MS).unref();
    this.emit('close');
  }

  /** For whoever does not come back. */
  check(): void {
    if (!this.waiting && Date.now() - this.at > GONE_MS) this.finish(GONE);
  }
}

export interface LineDeps {
  admits(ip: string): boolean;
  add(link: Link, ip: string): void;
  trustProxy: boolean;
  log(message: string): void;
}

/** /api/line: for networks that let no WebSocket through. */
export class Lines {
  private readonly lines = new Map<string, LineLink>();
  private readonly timer = setInterval(() => this.lines.forEach((l) => l.check()), 10_000).unref();

  constructor(private readonly deps: LineDeps) {}

  static handles(url = ''): boolean {
    const path = url.split('?')[0]!;
    return path === LINE_PATH || path.startsWith(`${LINE_PATH}/`);
  }

  readonly handle: RequestListener = (req, res) => {
    this.serve(req, res).catch((e: Error) => {
      if (e instanceof Problem) return refuse(req, res, e.code);
      if (!req.destroyed || req.complete) this.deps.log(`line request failed: ${e.message}`);
      if (res.headersSent) res.destroy();
      else json(res, 500, {});
    });
  };

  close(): void {
    clearInterval(this.timer);
    for (const l of this.lines.values()) l.terminate();
  }

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    setApiHeaders(res);
    const { origin, host } = req.headers;
    if (!sameOrigin(origin, host)) throw new Problem('forbidden');
    if (origin !== undefined) {
      // The windows of the program have an origin of their own.
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Vary', 'Origin');
    }
    const url = new URL(req.url!, 'http://x'), id = url.pathname.slice(LINE_PATH.length + 1);
    if (!id) {
      if (req.method !== 'POST') throw new Problem('bad-request');
      const ip = clientIp(req, this.deps.trustProxy);
      if (!this.deps.admits(ip)) throw new Problem('rate-limited');
      const own = randomBytes(24).toString('base64url');
      const link = new LineLink(() => this.lines.delete(own));
      this.lines.set(own, link);
      this.deps.add(link, ip);
      return json(res, 200, { id: own });
    }
    const line = this.lines.get(id), n = Number(url.searchParams.get('n') ?? NaN);
    if (!line) throw new Problem('not-found');
    if (!Number.isSafeInteger(n) || n < 0) throw new Problem('bad-request');
    if (req.method === 'GET') return line.hang(res, n);
    if (req.method !== 'POST') throw new Problem('bad-request');
    const body = await readBody(req, MAX_SIGNAL_BYTES * 2);
    let messages: unknown = null;
    try {
      messages = JSON.parse(body?.toString('utf8') ?? '');
    } catch { /* refused below */ }
    if (!Array.isArray(messages) || messages.length > MAX_LINE_BATCH * 4 || !messages.every((m) => typeof m === 'string' && m.length <= MAX_SIGNAL_BYTES)) throw new Problem('bad-request');
    if (!line.take(messages as string[], n)) return json(res, 409, {});
    if (url.searchParams.has('end')) line.close();
    json(res, 200, {});
  }
}
