import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { PROTOCOL_VERSION } from '@jrydesk/protocol';

const MIME: Record<string, string> = {
  '.apk': 'application/vnd.android.package-archive',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
};

const NOT_BUILT = `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>JRYDesk</title><p>網頁尚未建置。請在專案根目錄執行 <code>npm run build -w @jrydesk/client</code> 後重新整理。</p></html>`;

function setSecurityHeaders(req: IncomingMessage, res: ServerResponse): void {
  // Older Safari does not match ws:// against 'self', so the socket origin is spelled out.
  const host = req.headers.host ?? '';
  const sockets = /^[A-Za-z0-9.:[\]-]+$/.test(host) ? ` ws://${host} wss://${host}` : '';
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob: mediastream:",
    "font-src 'self' data:",
    `connect-src 'self' blob:${sockets}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), serial=()');
}

function reply(req: IncomingMessage, res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, {
    'Content-Type': MIME[type],
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

/** Maps a URL path to a file inside root, or null if it points anywhere else. */
function locate(root: string, urlPath: string): string | null {
  // Backslash and colon are path syntax on Windows (separators, drives, alternate streams).
  if (/[\\:\0]/.test(urlPath) || urlPath.split('/').some((part) => part.startsWith('.'))) return null;
  const file = resolve(root, `.${urlPath}`);
  return file === root || file.startsWith(root + sep) ? file : null;
}

const fileInfo = async (path: string) => {
  const s = await stat(path).catch(() => null);
  return s?.isFile() ? s : null;
};

async function sendFile(req: IncomingMessage, res: ServerResponse, file: string, info: { size: number; mtimeMs: number }, cache: string): Promise<void> {
  const etag = `W/"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`;
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', cache);
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': info.size });
  if (req.method === 'HEAD') res.end();
  else await pipeline(createReadStream(file), res);
}

export function createHttpHandler(dirs: { clientDir?: string; updatesDir?: string }, log: (message: string) => void): RequestListener {
  const root = dirs.clientDir === undefined ? undefined : resolve(dirs.clientDir);
  const updates = dirs.updatesDir === undefined ? undefined : resolve(dirs.updatesDir);

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    setSecurityHeaders(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return reply(req, res, 405, '.txt', 'Method not allowed');
    }
    let path: string;
    try {
      path = decodeURIComponent((req.url ?? '/').split('?')[0]!);
    } catch {
      return reply(req, res, 400, '.txt', 'Bad request');
    }
    if (path === '/api/health') return reply(req, res, 200, '.json', JSON.stringify({ ok: true, protocol: PROTOCOL_VERSION }));
    const missing = () => reply(req, res, 404, '.txt', 'Not found');
    if (path.startsWith('/api/') || path === '/ws') return missing();
    if (path === '/updates' || path.startsWith('/updates/')) {
      const file = updates && locate(updates, path.slice('/updates'.length));
      const info = file && (await fileInfo(file));
      if (!info) return missing();
      if (/\.(exe|ipa|apk)$/i.test(file)) res.setHeader('Content-Disposition', 'attachment');
      return sendFile(req, res, file, info, 'no-cache');
    }

    const index = root && join(root, 'index.html');
    if (!root || !index || !(await fileInfo(index))) return reply(req, res, 503, '.html', NOT_BUILT);
    let file = locate(root, path);
    if (!file) return missing();
    let info = await fileInfo(file);
    if (!info) {
      if (extname(file) && file !== root) return missing();
      file = index;
      info = await fileInfo(index);
      if (!info) return missing();
    }

    // Vite puts a content hash in the name of everything under assets/.
    return sendFile(req, res, file, info, file.startsWith(join(root, 'assets') + sep) ? 'public, max-age=31536000, immutable' : 'no-cache');
  }

  return (req, res) => {
    handle(req, res).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ERR_STREAM_PREMATURE_CLOSE') log(`request failed: ${e.message}`);
      if (res.headersSent) res.destroy();
      else reply(req, res, 500, '.txt', 'Server error');
    });
  };
}
