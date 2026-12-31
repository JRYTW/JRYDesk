import { createServer, type RequestListener } from 'node:http';
import { mkdir } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { BOOK_PATH, MAX_SIGNAL_BYTES } from '@jrydesk/protocol';
import { BookStore } from './books.ts';
import { iceServerFactory } from './ice.ts';
import { clientIp, sameOrigin } from './ip.ts';
import { Lines } from './line.ts';
import { HostRegistry } from './registry.ts';
import { SignalingHub, type Joins, type Plans } from './signaling.ts';
import { createHttpHandler } from './static.ts';
import { StatusApi } from './status.ts';

export interface ServerOptions {
  /** 0 = any free port */
  port: number;
  /** default '0.0.0.0' */
  host?: string;
  /** The host registry and the synchronised address books live here. */
  dataDir: string;
  /** Built web client; when missing, a short page says it is not built. */
  clientDir?: string;
  /** Take the client address from X-Forwarded-For. Only safe behind a reverse proxy. */
  trustProxy?: boolean;
  /** default ['stun:stun.l.google.com:19302'] */
  stunUrls?: string[];
  turnUrls?: string[];
  turnSecret?: string;
  /** A new host must present it, or a code from a known one. Without it, anyone who finds the server can use it and its relay. */
  serverKey?: string;
  /** Makes this the way into one host from its own network, which proves with it that it is that host. */
  lanKey?: string;
  /** Served under /updates/. */
  updatesDir?: string;
  /** default 5000 address books */
  maxBooks?: number;
  log?: (message: string) => void;
}

/** What a server can do on top: it answers requests of its own, and has a say in who may join and for how long. */
export interface Extension {
  joins?: Joins;
  plans?: Plans;
  /** Null when the request is none of its own. */
  handlerFor(url: string | undefined): RequestListener | null;
  started(url: string): Promise<void>;
  close(): Promise<void>;
}
export interface Core {
  registry: HostRegistry;
  books: BookStore;
  /** Only once the server runs. */
  hub(): SignalingHub;
}

export interface RunningServer {
  port: number;
  close(): Promise<void>;
}

/** Rejects with the original error (e.g. code EADDRINUSE) when it cannot listen. */
export async function startServer(options: ServerOptions, extend?: (core: Core) => Promise<Extension>): Promise<RunningServer> {
  const log = options.log ?? (() => {});
  await mkdir(options.dataDir, { recursive: true });
  const registry = await HostRegistry.load(options.dataDir, log);
  const books = await BookStore.load(options.dataDir, options.trustProxy ?? false, log, options.maxBooks === undefined ? {} : { maxBooks: options.maxBooks });
  const more = await extend?.({ registry, books, hub: () => hub });
  const files = createHttpHandler(options, log);
  const http = createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, (req, res) => {
    const own = () => (options.lanKey !== undefined ? files : req.url?.startsWith(BOOK_PATH) ? books.handle : StatusApi.handles(req.url) ? status.handle : files);
    const handle = options.lanKey === undefined && Lines.handles(req.url) ? lines.handle : more?.handlerFor(req.url) ?? own();
    handle(req, res);
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_SIGNAL_BYTES, perMessageDeflate: false });
  const hub = new SignalingHub(registry, iceServerFactory(options, log), log, options.serverKey, options.lanKey, more?.joins, more?.plans);
  const lines = new Lines({ admits: (ip) => hub.admits(ip), add: (link, ip) => hub.add(link, ip), trustProxy: options.trustProxy ?? false, log });
  const status = new StatusApi({ isPresent: (id, proof) => hub.isPresent(id, proof), trustProxy: options.trustProxy ?? false, log });

  http.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (req.url?.split('?')[0] !== '/ws') return refuse('404 Not Found');
    if (!sameOrigin(req.headers.origin, req.headers.host)) return refuse('403 Forbidden');
    const ip = clientIp(req, options.trustProxy ?? false);
    if (!hub.admits(ip)) return refuse('429 Too Many Requests');
    wss.handleUpgrade(req, socket, head, (ws) => hub.add(ws, ip));
  });

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(options.port, options.host ?? '0.0.0.0', () => {
      http.off('error', reject);
      resolve();
    });
  });
  http.on('error', (e) => log(`http error: ${e.message}`));
  const { address, port } = http.address() as AddressInfo;
  await more?.started(`http://${address === '0.0.0.0' || address === '::' ? '127.0.0.1' : address.includes(':') ? `[${address}]` : address}:${port}`);
  hub.start();

  let closing: Promise<void> | undefined;
  const shutDown = async () => {
    const closed = new Promise<void>((resolve) => http.close(() => resolve()));
    hub.stop();
    lines.close();
    http.closeAllConnections();
    const force = setTimeout(() => wss.clients.forEach((ws) => ws.terminate()), 500);
    await closed;
    clearTimeout(force);
    await registry.flush();
    await books.close();
    await more?.close();
  };
  return { port, close: () => (closing ??= shutDown()) };
}
