/**
 * Ways to the server for networks that do not let every kind of connection through. The usual one is a WebSocket. Some gates of
 * schools and companies look into connections and stop those; ordinary requests that wait for their answer get through there.
 */
export const LINE_PATH = '/api/line';
/** The server answers a waiting request after this long at the latest. */
export const LINE_WAIT_MS = 20_000;
export const MAX_LINE_BATCH = 64;

/** The part of WebSocket that is used. */
export interface Socket {
  readonly readyState: number;
  onopen: ((e: never) => void) | null;
  onmessage: ((e: MessageEvent) => void) | null;
  onclose: ((e: never) => void) | null;
  onerror: ((e: never) => void) | null;
  /** Only where the signs of life of the server can be seen. */
  onping?: (() => void) | null;
  send(data: string): void;
  close(code?: number): void;
  /** Without a word to the other side. */
  terminate?(): void;
}

const CONNECTING = 0, OPEN = 1, CLOSED = 3;
const ASK_MS = 15_000;
const GONE = 1006;
const AGAIN_MS = [300, 1000, 3000];

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

abstract class Base implements Socket {
  readyState = CONNECTING;
  onopen: Socket['onopen'] = null;
  onmessage: Socket['onmessage'] = null;
  onclose: Socket['onclose'] = null;
  onerror: Socket['onerror'] = null;
  onping: Socket['onping'] = null;
  abstract send(data: string): void;
  abstract close(code?: number): void;

  protected opened(): void {
    this.readyState = OPEN;
    this.onopen?.(undefined as never);
  }

  protected closed(code: number): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.onclose?.({ code } as never);
  }
}

/** A socket made of ordinary requests. Every message has a number, so that a lost answer can be asked for again. */
export class Line extends Base {
  private at = '';
  private got = 0;
  private sent = 0;
  private out: string[] = [];
  private sending = false;
  private readonly stop = new AbortController();

  /** `origin`: of the server, or '' for the one of this page. */
  constructor(private readonly origin: string, private readonly ask: typeof fetch = (...a) => fetch(...a)) {
    super();
    void this.run();
  }

  send(data: string): void {
    if (this.readyState !== OPEN) return;
    this.out.push(data);
    void this.flush();
  }

  close(code = 1000): void {
    if (this.readyState === CLOSED) return;
    const { at } = this, last = this.out;
    this.out = [];
    // What was said last still leaves, as with a real socket.
    if (at) void this.request(`${at}?n=${this.sent}&end=${code}`, 'POST', JSON.stringify(last), false).catch(() => {});
    this.stop.abort();
    this.closed(code);
  }

  private async request(path: string, method: 'GET' | 'POST', body?: string, stoppable = true): Promise<Response> {
    const late = AbortSignal.timeout(method === 'GET' ? LINE_WAIT_MS + ASK_MS : ASK_MS);
    return this.ask(`${this.origin}${LINE_PATH}${path}`, {
      method, cache: 'no-store', credentials: 'omit', redirect: 'error',
      signal: stoppable ? AbortSignal.any([late, this.stop.signal]) : late,
      // Nothing that a browser has to ask about first.
      ...(body === undefined ? {} : { body, headers: { 'Content-Type': 'text/plain' } }),
    });
  }

  /** Again when the network failed; not when the server answered. */
  private async insist(path: string, method: 'GET' | 'POST', body?: string): Promise<Response> {
    for (let i = 0; ; i++) {
      try {
        const r = await this.request(path, method, body);
        if (r.status < 500) return r;
      } catch (e) {
        if (this.stop.signal.aborted) throw e;
      }
      if (i === AGAIN_MS.length) throw new Error('unreachable');
      await pause(AGAIN_MS[i]!);
    }
  }

  private async run(): Promise<void> {
    try {
      const r = await this.request('', 'POST', '');
      const { id } = (await r.json()) as { id?: unknown };
      if (!r.ok || typeof id !== 'string' || !/^[\w-]{20,64}$/.test(id)) throw new Error('no line');
      if (this.readyState === CLOSED) return void this.request(`/${id}?n=0&end=1000`, 'POST', '[]', false).catch(() => {});
      this.at = `/${id}`;
      this.opened();
      while (this.readyState === OPEN) {
        const answer = await this.insist(`${this.at}?n=${this.got}`, 'GET');
        if (!answer.ok) return this.lost();
        const { m, end } = (await answer.json()) as { m?: unknown; end?: unknown };
        if (!Array.isArray(m)) return this.lost();
        this.onping?.();
        for (const data of m) {
          this.got++;
          // Whoever listens may have closed it with the message before.
          if ((this.readyState as number) === OPEN && typeof data === 'string') this.onmessage?.({ data } as MessageEvent);
        }
        if (typeof end === 'number') {
          this.stop.abort();
          return this.closed(end);
        }
      }
    } catch {
      this.lost();
    }
  }

  private async flush(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.out.length > 0 && this.readyState === OPEN) {
        const batch = this.out.slice(0, MAX_LINE_BATCH), from = this.sent;
        const r = await this.insist(`${this.at}?n=${from}`, 'POST', JSON.stringify(batch));
        if (!r.ok) return this.lost();
        this.sent = from + batch.length;
        this.out.splice(0, batch.length);
      }
    } catch {
      this.lost();
    } finally {
      this.sending = false;
    }
  }

  private lost(): void {
    this.stop.abort();
    this.closed(GONE);
  }
}

/** So long the first way is alone. A network that swallows a connection says nothing about it. */
const NEXT_MS = 3500;
/** A way that opens and then stays dumb until it is given up is no way. */
interface Way { open(): Socket; dumb: boolean }

/** Tries several ways; the first that opens is the one. What turned out to lead nowhere is asked last from then on. */
export class Ways {
  private readonly ways: Way[];

  constructor(...open: (() => Socket)[]) {
    this.ways = open.map((o) => ({ open: o, dumb: false }));
  }

  open(): Socket {
    if (this.ways.every((w) => w.dumb)) for (const w of this.ways) w.dumb = false;
    return new Race([...this.ways].sort((a, b) => Number(a.dumb) - Number(b.dumb)));
  }
}

class Race extends Base {
  private readonly running = new Map<Socket, Way>();
  private one: Socket | null = null;
  private heard = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly left: Way[];

  constructor(ways: Way[]) {
    super();
    this.left = ways;
    // Whoever made it still has to say what to do when something happens.
    queueMicrotask(() => this.readyState === CONNECTING && this.next());
  }

  send(data: string): void {
    this.one?.send(data);
  }

  close(code = 1000): void {
    const { one, heard } = this;
    if (one && !heard) this.running.get(one)!.dumb = true;
    this.end();
    one?.close(code);
    this.closed(code);
  }

  terminate(): void {
    const { one, heard } = this;
    if (one && !heard) this.running.get(one)!.dumb = true;
    this.end();
    if (one) drop(one);
    this.closed(GONE);
  }

  /** Lets go of everything but the one in use. */
  private end(): void {
    clearTimeout(this.timer);
    this.left.length = 0;
    for (const s of this.running.keys()) if (s !== this.one) drop(s);
    if (this.one) quiet(this.one);
  }

  private next(): void {
    clearTimeout(this.timer);
    const way = this.left.shift();
    if (!way) {
      if (this.running.size === 0) this.closed(GONE);
      return;
    }
    let s: Socket;
    try {
      s = way.open();
    } catch {
      return this.next();
    }
    this.running.set(s, way);
    if (this.left.length > 0) this.timer = setTimeout(() => this.next(), NEXT_MS);
    s.onerror = () => {};
    s.onclose = () => {
      this.running.delete(s);
      if (this.readyState === CONNECTING) this.next();
    };
    s.onopen = () => {
      if (this.readyState !== CONNECTING) return drop(s);
      this.one = s;
      clearTimeout(this.timer);
      this.left.length = 0;
      for (const o of this.running.keys()) if (o !== s) drop(o);
      s.onmessage = (e) => {
        this.heard = true;
        way.dumb = false;
        this.onmessage?.(e);
      };
      s.onping = () => this.onping?.();
      s.onclose = (e) => {
        if (!this.heard) way.dumb = true;
        this.closed((e as { code?: number } | undefined)?.code ?? GONE);
      };
      this.opened();
    };
  }
}

function quiet(s: Socket): void {
  s.onopen = s.onmessage = s.onclose = null;
  s.onping = null;
  s.onerror = () => {};
}
function drop(s: Socket): void {
  quiet(s);
  if (s.terminate) s.terminate();
  else s.close();
}
