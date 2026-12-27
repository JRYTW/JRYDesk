/**
 * Updates are published as one file, `latest.json`: {payload, signature}. `payload` is the base64 of the JSON
 * below, `signature` the base64 Ed25519 signature of exactly those payload bytes. The private key never touches the server,
 * so whoever takes over the server still cannot ship code.
 */
export interface UpdateFile {
  /** Plain file name next to latest.json. */
  file: string;
  size: number;
  /** Lower-case hex. */
  sha256: string;
}

export interface UpdateInfo {
  schema: 1;
  publishedAt: number;
  /**
   * `build` decides whether it is newer, `shown` is the version that people see. `version` is for programs from before both,
   * which compare only that one: for them it is always higher than what they are.
   */
  windows?: { version: string; shown?: string; build?: string; notes: string[]; setup: UpdateFile; portable?: UpdateFile };
  ios?: { version: string; shown?: string; build: string; notes: string[]; minOS: string; ipa: UpdateFile };
  /** build is the versionCode, minSdk the lowest API level. */
  android?: { version: string; shown?: string; build: string; notes: string[]; minSdk: number; apk: UpdateFile };
}

export interface UpdateEnvelope { payload: string; signature: string }

/** Name of the description; `altstore.json` beside it is for AltStore and SideStore. */
export const UPDATE_FILE = 'latest.json';
/**
 * Where a file of an update is on the server. `folder` comes from jrydesk.config.json and cannot be guessed: the installers
 * are not for everybody, and the apps know the way.
 */
export const updatePath = (folder: string, file: string): string => `/updates/${folder ? `${encodeURIComponent(folder)}/` : ''}${encodeURIComponent(file)}`;
export const MAX_ENVELOPE_BYTES = 64 * 1024;
export const MAX_UPDATE_BYTES = 600 * 1024 * 1024;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const VERSION = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;
const FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

export function parseEnvelope(text: string): UpdateEnvelope | null {
  const v = json(text);
  return isObj(v) && typeof v.payload === 'string' && typeof v.signature === 'string' && B64.test(v.payload) && B64.test(v.signature)
    ? { payload: v.payload, signature: v.signature }
    : null;
}

function json(text: string): unknown {
  try {
    return text.length <= MAX_ENVELOPE_BYTES ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

const file = (v: unknown): UpdateFile | null =>
  isObj(v) && typeof v.file === 'string' && FILE.test(v.file) && !v.file.includes('..') &&
  Number.isInteger(v.size) && (v.size as number) > 0 && (v.size as number) <= MAX_UPDATE_BYTES &&
  typeof v.sha256 === 'string' && /^[0-9a-f]{64}$/.test(v.sha256)
    ? { file: v.file, size: v.size as number, sha256: v.sha256 }
    : null;
const shown = (v: unknown): { shown?: string } => (typeof v === 'string' && VERSION.test(v) ? { shown: v } : {});
const notes = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string').slice(0, 20).map((s) => s.slice(0, 200)) : [];

/** Call only with a payload whose signature has been checked. */
export function parseUpdate(text: string): UpdateInfo | null {
  const v = json(text);
  if (!isObj(v) || v.schema !== 1 || typeof v.publishedAt !== 'number') return null;
  const out: UpdateInfo = { schema: 1, publishedAt: v.publishedAt };
  if (isObj(v.windows)) {
    const setup = file(v.windows.setup);
    const portable = file(v.windows.portable);
    if (typeof v.windows.version !== 'string' || !VERSION.test(v.windows.version) || !setup) return null;
    const { build } = v.windows;
    if (build !== undefined && (typeof build !== 'string' || !/^\d{1,10}$/.test(build))) return null;
    out.windows = { version: v.windows.version, ...shown(v.windows.shown), ...(build ? { build } : {}), notes: notes(v.windows.notes), setup, ...(portable ? { portable } : {}) };
  }
  if (isObj(v.ios)) {
    const ipa = file(v.ios.ipa);
    const { version, build, minOS } = v.ios;
    if (typeof version !== 'string' || !VERSION.test(version) || typeof build !== 'string' || !/^\d{1,10}$/.test(build)) return null;
    if (typeof minOS !== 'string' || !/^\d{1,3}(\.\d{1,3}){0,2}$/.test(minOS) || !ipa) return null;
    out.ios = { version, ...shown(v.ios.shown), build, notes: notes(v.ios.notes), minOS, ipa };
  }
  if (isObj(v.android)) {
    const apk = file(v.android.apk);
    const { version, build, minSdk } = v.android;
    if (typeof version !== 'string' || !VERSION.test(version) || typeof build !== 'string' || !/^\d{1,10}$/.test(build)) return null;
    if (!Number.isInteger(minSdk) || (minSdk as number) < 1 || (minSdk as number) > 1000 || !apk) return null;
    out.android = { version, ...shown(v.android.shown), build, notes: notes(v.android.notes), minSdk: minSdk as number, apk };
  }
  return out;
}

/** Positive when a is newer. Versions are x.y.z; anything else counts as oldest. */
export function compareVersions(a: string, b: string): number {
  const parts = (s: string) => (VERSION.test(s) ? s.split('.').map(Number) : [-1, -1, -1]);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}
