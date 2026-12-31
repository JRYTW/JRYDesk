import { mkdir, writeFile } from 'node:fs/promises';
import { request, type IncomingHttpHeaders } from 'node:http';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { start, tempDir } from './helpers.ts';

/** Raw path on purpose: fetch() would normalise `..` away. */
function get(port: number, path: string, headers = {}, method = 'GET') {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, headers, method }, (res) => {
      let body = '';
      res.setEncoding('utf8').on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    }).on('error', reject).end();
  });
}

describe('static files', () => {
  let port: number;
  beforeEach(async () => {
    const dir = await tempDir();
    const clientDir = join(dir, 'client');
    await mkdir(join(clientDir, 'assets'), { recursive: true });
    await mkdir(join(dir, 'client-private'));
    const files = {
      'secret.txt': 'TOPSECRET', 'client-private/secret.txt': 'TOPSECRET', 'client/.env': 'TOPSECRET',
      'client/index.html': '<title>app</title>', 'client/assets/index-abc123.js': 'js', 'client/sw.js': 'sw',
      'client/manifest.webmanifest': '{}', 'client/icon.png': 'png',
    };
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
    ({ port } = await start({ clientDir }));
  });

  it('serves the right type and cache policy', async () => {
    const check = async (path: string, type: string, cache: string) => {
      const r = await get(port, path);
      expect([path, r.status, r.headers['content-type'], r.headers['cache-control']]).toEqual([path, 200, type, cache]);
    };
    await check('/', 'text/html; charset=utf-8', 'no-cache');
    await check('/some/route?x=1', 'text/html; charset=utf-8', 'no-cache');
    await check('/assets/index-abc123.js', 'text/javascript; charset=utf-8', 'public, max-age=31536000, immutable');
    await check('/sw.js', 'text/javascript; charset=utf-8', 'no-cache');
    await check('/manifest.webmanifest', 'application/manifest+json; charset=utf-8', 'no-cache');
    await check('/icon.png', 'image/png', 'no-cache');
    expect((await get(port, '/assets/missing.js')).status).toBe(404);
  });

  it('never leaves the client folder', async () => {
    const paths = [
      '/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/..%5csecret.txt', '/..\\secret.txt', '/assets/../../secret.txt',
      '/../client-private/secret.txt', '/%252e%252e/secret.txt', '/.env', '/index.html::$DATA', '/C:/Windows/win.ini', '//../secret.txt', '/%00', '/%',
    ];
    for (const path of paths) {
      const r = await get(port, path);
      expect([path, r.body.includes('TOPSECRET'), r.status >= 400]).toEqual([path, false, true]);
    }
  });

  it('sends security headers', async () => {
    const { headers } = await get(port, '/', { Host: 'desk.example:8080' });
    const csp = String(headers['content-security-policy']);
    for (const part of ["script-src 'self';", "frame-ancestors 'none'", 'ws://desk.example:8080 wss://desk.example:8080', "media-src 'self' blob:"]) {
      expect(csp).toContain(part);
    }
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(String((await get(port, '/', { Host: "x; script-src *" })).headers['content-security-policy'])).not.toContain('script-src *');
  });

  it('supports revalidation, HEAD and rejects other methods', async () => {
    const { headers } = await get(port, '/');
    expect((await get(port, '/', { 'If-None-Match': headers.etag })).status).toBe(304);
    expect(await get(port, '/', {}, 'HEAD')).toMatchObject({ status: 200, body: '' });
    expect((await get(port, '/', {}, 'POST')).status).toBe(405);
  });
});

describe('without a client build', () => {
  it('says so, and still answers health checks', async () => {
    const { port } = await start();
    expect((await get(port, '/')).body).toContain('尚未建置');
    const health = await get(port, '/api/health');
    expect([health.status, JSON.parse(health.body)]).toEqual([200, { ok: true, protocol: 1 }]);
    expect((await get(port, '/api/other')).status).toBe(404);
  });
});
