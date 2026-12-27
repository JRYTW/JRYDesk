import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { t } from '@jrydesk/i18n';
import { compareVersions, MAX_ENVELOPE_BYTES, parseEnvelope, parseUpdate, UPDATE_FILE, updatePath, type UpdateFile, type UpdateInfo } from '@jrydesk/protocol';

export type Fetch = (url: string, init: { redirect: 'error'; signal: AbortSignal; cache: 'no-store' }) => Promise<Response>;

/** One whose message is for people. */
export class UpdateError extends Error {}

/** The raw 32-byte key in base64; null when it is missing or malformed. */
export function readPublicKey(base64: string): KeyObject | null {
  const raw = Buffer.from(base64, 'base64');
  if (raw.length !== 32) return null;
  return createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });
}

export function openEnvelope(text: string, key: KeyObject): UpdateInfo {
  const e = parseEnvelope(text);
  if (!e) throw new UpdateError(t('更新資訊不正確（PD-841）'));
  const payload = Buffer.from(e.payload, 'base64');
  if (!verify(null, payload, key, Buffer.from(e.signature, 'base64'))) throw new UpdateError(t('更新簽章不正確（PD-842）'));
  const info = parseUpdate(payload.toString('utf8'));
  if (!info) throw new UpdateError(t('更新資訊不正確（PD-841）'));
  return info;
}

async function* chunks(r: Response): AsyncGenerator<Uint8Array> {
  const reader = r.body!.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function fetchUpdate(server: string, folder: string, key: KeyObject, fetch: Fetch): Promise<UpdateInfo> {
  const r = await fetch(server + updatePath(folder, UPDATE_FILE), { redirect: 'error', signal: AbortSignal.timeout(20_000), cache: 'no-store' });
  // Also when there is nothing: "up to date" would hide that updates do not arrive.
  if (!r.ok || !r.body) throw new UpdateError(t('無法取得更新（PD-844）'));
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const c of chunks(r)) {
    if ((size += c.byteLength) > MAX_ENVELOPE_BYTES) throw new UpdateError(t('更新資訊不正確（PD-841）'));
    parts.push(c);
  }
  return openEnvelope(Buffer.concat(parts).toString('utf8'), key);
}

/** Descriptions from before 5.0.0 (52) have no build for Windows. */
export const isOffer = (offer: { version: string; build?: string }, own: { version: string; build: number }): boolean =>
  offer.build === undefined ? isNewer(offer.version, own.version) : Number(offer.build) > own.build;
export const isNewer = (offered: string, current: string): boolean => compareVersions(offered, current) > 0;

export async function matches(file: string, want: UpdateFile): Promise<boolean> {
  const s = await fs.promises.stat(file).catch(() => null);
  if (!s?.isFile() || s.size !== want.size) return false;
  const hash = createHash('sha256');
  for await (const c of fs.createReadStream(file)) hash.update(c as Buffer);
  return hash.digest('hex') === want.sha256;
}

/** Keeps exactly one installer in `dir`, and only under its final name once it has been checked. */
export async function download(server: string, folder: string, want: UpdateFile, dir: string, fetch: Fetch, progress: (part: number) => void): Promise<string> {
  const target = path.join(dir, want.file);
  await fs.promises.mkdir(dir, { recursive: true });
  if (await matches(target, want)) return target;
  for (const f of await fs.promises.readdir(dir)) await fs.promises.rm(path.join(dir, f), { recursive: true, force: true });
  const r = await fetch(server + updatePath(folder, want.file), { redirect: 'error', signal: AbortSignal.timeout(30 * 60_000), cache: 'no-store' });
  if (!r.ok || !r.body) throw new UpdateError(t('無法取得更新（PD-844）'));
  const part = `${target}.part`;
  const out = await fs.promises.open(part, 'w');
  try {
    let size = 0;
    for await (const c of chunks(r)) {
      if ((size += c.byteLength) > want.size) throw new UpdateError(t('下載不完整（PD-843）'));
      await out.write(c);
      progress(size / want.size);
    }
  } finally {
    await out.close();
  }
  if (!(await matches(part, want))) {
    await fs.promises.rm(part, { force: true });
    throw new UpdateError(t('下載不完整（PD-843）'));
  }
  await fs.promises.rename(part, target);
  return target;
}
