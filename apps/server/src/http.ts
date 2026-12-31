import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AccountProblem } from '@jrydesk/protocol';

/** `taken`: there is one with that name. */
export type Refusal = AccountProblem | 'taken';

export const MAX_JSON_BYTES = 8 * 1024;

const STATUS: Record<Refusal, number> = {
  off: 404, 'bad-request': 400, 'signed-out': 401, expired: 410, 'rate-limited': 429, full: 409, forbidden: 403, 'not-found': 404, 'other-account': 403, suspended: 403,
  'licence-unknown': 404, 'licence-expired': 410, 'licence-revoked': 403, 'licence-devices': 409, taken: 409,
};

/** Goes back to the caller as {error}. */
export class Problem extends Error {
  constructor(readonly code: Refusal) {
    super(code);
  }
}

/** null when it is larger than allowed. */
export async function readBody(req: IncomingMessage, max: number): Promise<Buffer | null> {
  if (Number(req.headers['content-length'] ?? 0) > max) return null;
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    if ((size += part.length) > max) return null;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** The type is checked because a form of another website can only send others without asking first. */
export async function readJson(req: IncomingMessage, max = MAX_JSON_BYTES): Promise<Record<string, unknown>> {
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) throw new Problem('bad-request');
  const body = await readBody(req, max);
  try {
    const value: unknown = JSON.parse(body!.toString('utf8'));
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // Too large or no JSON.
  }
  throw new Problem('bad-request');
}

/** Names and notes of others, without the characters that could disturb a list or a terminal. */
export const cleanText = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim().slice(0, max) : '');

export function setApiHeaders(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
}

export function json(res: ServerResponse, status: number, value?: unknown): void {
  if (value === undefined) {
    res.writeHead(status).end();
    return;
  }
  const body = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

export function refuse(req: IncomingMessage, res: ServerResponse, code: Refusal): void {
  if (code === 'rate-limited') res.setHeader('Retry-After', '60');
  // What is left of the body would be taken for the next request.
  if (!req.complete) res.setHeader('Connection', 'close');
  json(res, STATUS[code], { error: code });
}
