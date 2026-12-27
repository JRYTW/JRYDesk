/**
 * Messages between JRYDesk and its system service. The other half is native/protocol.h; native/test/vectors.json holds
 * the cases that both sides must agree on.
 *
 * A message is u32 length of the content (little endian), u8 type, content. Type `J` is a JSON object with `t`, `F` is a
 * picture. Unknown types and unknown `t` are skipped, so versions one apart understand each other.
 */
export const PIPE_NAME = '\\\\.\\pipe\\JRYDesk.Service';
export const TYPE_JSON = 0x4a;
export const TYPE_PICTURE = 0x46;
export const HEADER_BYTES = 5;
export const MAX_JSON_BYTES = 1024 * 1024;
export const MAX_PICTURE_BYTES = 64 * 1024 * 1024;
/** Of UTF-8. */
export const MAX_STORE_BYTES = 700_000;
export const MAX_HANDOFF_BYTES = 64_000;
export const MAX_INPUT_EVENTS = 8192;
export const MAX_NAMES = 5;
export const MAX_NAME_CHARS = 64;
const MAX_SCREENS = 16;
const MAX_SIDE = 16_384;

export type ServiceRole = 'app' | 'prelogin';
export type PowerAction = 'restart' | 'shutdown';

/**
 * unsupported: too old a Windows. capture: the windows cannot be kept out of captures. input: the local keyboard and mouse
 * cannot be blocked. start: the program did not run.
 */
export type PrivacyRefusal = 'unsupported' | 'capture' | 'input' | 'start';

export type ToService =
  | { t: 'hello'; version: string; role: ServiceRole }
  /** Pictures of these screens, or of all. The first one of each comes at once, the next only after `next`. */
  | { t: 'watch'; on: boolean; screens?: number[] }
  | { t: 'next'; screen: number }
  /** Base64 of INPUT structures, see input/pack.ts. */
  | { t: 'input'; events: string }
  | { t: 'sas' }
  | { t: 'power'; action: PowerAction }
  /** Black screens, see PrivacyScreen. Another number each time they are turned on, not 0; the same one to change the names. */
  | { t: 'privacy'; id: number; on: true; names: string[] }
  | { t: 'privacy'; id: number; on: false }
  /** What the sign-in host needs to be this computer. Empty: there shall be no sign-in host. */
  | { t: 'store'; blob: string }
  /** What the next host needs to continue the open sessions. */
  | { t: 'handoff'; blob: string };

/** Physical pixels on the virtual desktop. The id is the number of the device, as in \\.\DISPLAY1. */
export interface ServiceScreen { id: number; name: string; x: number; y: number; width: number; height: number; primary: boolean }

/** `secure` is a permission prompt or the Ctrl+Alt+Del screen. */
export type Where = 'user' | 'lock' | 'login' | 'secure';

export interface ServiceState {
  version: string;
  where: Where;
  /** Windows session at the screen; 4294967295 while there is none. */
  session: number;
  /** Whether this host is in charge. */
  active: boolean;
  /** Whether pictures and input work right now. */
  agent: boolean;
  screens: ServiceScreen[];
}

/** app: JRYDesk of the user is here. session: another session is at the screen. absent: the user is at their desktop without JRYDesk. */
export type StandDownReason = 'app' | 'session' | 'replaced' | 'absent';

/** exit: Esc was held for 3 s. gone: the black screens went away by themselves. For above and touch see PrivacyStrength. */
export type PrivacyNews = { id: number } & (
  | { what: 'on'; above: boolean; touch: boolean }
  | { what: 'exit' }
  | { what: 'gone' }
  | { what: 'refused'; reason: PrivacyRefusal });

export type FromService =
  | ({ t: 'state' } & ServiceState)
  | { t: 'cursor'; x: number; y: number }
  | { t: 'takeover' }
  | { t: 'standdown'; reason: StandDownReason }
  | { t: 'store'; blob: string }
  | { t: 'handoff'; blob: string }
  | ({ t: 'privacy' } & PrivacyNews)
  | { t: 'inputFailed' }
  | { t: 'failed'; what: 'sas' | 'power' };

/** NV12, BT.709, limited range: width * height bytes of Y, then half as many of UV. */
export interface Picture { screen: number; width: number; height: number; data: Uint8Array<ArrayBuffer> }

export function encode(m: ToService): Buffer {
  const json = Buffer.from(JSON.stringify(m), 'utf8');
  const out = Buffer.allocUnsafe(HEADER_BYTES + json.length);
  out.writeUInt32LE(json.length, 0);
  out[4] = TYPE_JSON;
  json.copy(out, HEADER_BYTES);
  return out;
}

const maxContent = (type: number) => (type === TYPE_PICTURE ? MAX_PICTURE_BYTES : MAX_JSON_BYTES);

/** Cuts a stream into messages. Throws when the other side breaks the rules. */
export class MessageReader {
  private readonly header = Buffer.alloc(HEADER_BYTES);
  private have = 0;
  private content: Uint8Array<ArrayBuffer> | null = null;
  private filled = 0;
  private readonly onMessage: (type: number, content: Uint8Array<ArrayBuffer>) => void;

  constructor(onMessage: (type: number, content: Uint8Array<ArrayBuffer>) => void) {
    this.onMessage = onMessage;
  }

  push(chunk: Uint8Array): void {
    let at = 0;
    while (at < chunk.length) {
      if (!this.content) {
        const n = Math.min(HEADER_BYTES - this.have, chunk.length - at);
        this.header.set(chunk.subarray(at, at + n), this.have);
        this.have += n;
        at += n;
        if (this.have < HEADER_BYTES) return;
        const size = this.header.readUInt32LE(0);
        if (size > maxContent(this.header[4]!)) throw new Error('message too long');
        this.content = new Uint8Array(size);
        this.filled = 0;
      }
      const n = Math.min(this.content.length - this.filled, chunk.length - at);
      this.content.set(chunk.subarray(at, at + n), this.filled);
      this.filled += n;
      at += n;
      if (this.filled < this.content.length) return;
      const done = this.content;
      this.content = null;
      this.have = 0;
      this.onMessage(this.header[4]!, done);
    }
  }
}

const REFUSALS: readonly unknown[] = ['unsupported', 'capture', 'input', 'start'] satisfies PrivacyRefusal[];
const WHERE: readonly unknown[] = ['user', 'lock', 'login', 'secure'] satisfies Where[];

const int = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

function parseScreen(v: unknown): ServiceScreen | null {
  if (typeof v !== 'object' || v === null) return null;
  const { id, name, x, y, width, height, primary } = v as Record<string, unknown>;
  const ok = int(id, 0, 0xffffffff) && text(name, 64) && int(x, -(2 ** 20), 2 ** 20) && int(y, -(2 ** 20), 2 ** 20) &&
    int(width, 1, MAX_SIDE) && int(height, 1, MAX_SIDE) && typeof primary === 'boolean';
  return ok ? { id, name, x, y, width, height, primary } : null;
}

/** Null for anything unknown or broken. */
export function parseFromService(content: Uint8Array): FromService | null {
  let o: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content));
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
    o = v as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (o.t) {
    case 'state': {
      const { version, where, session, active, agent } = o;
      const screens = Array.isArray(o.screens) && o.screens.length <= MAX_SCREENS ? o.screens.map(parseScreen) : [null];
      if (!text(version, 64) || !WHERE.includes(where) || !int(session, 0, 0xffffffff) || typeof active !== 'boolean' || typeof agent !== 'boolean') return null;
      if (!screens.every((s) => s !== null)) return null;
      return { t: 'state', version, where: where as Where, session, active, agent, screens };
    }
    case 'cursor':
      return int(o.x, -(2 ** 20), 2 ** 20) && int(o.y, -(2 ** 20), 2 ** 20) ? { t: 'cursor', x: o.x, y: o.y } : null;
    case 'takeover':
    case 'inputFailed':
      return { t: o.t };
    case 'standdown':
      // A reason that a newer service came up with still means the same.
      return text(o.reason, 64) ? { t: 'standdown', reason: o.reason as StandDownReason } : null;
    case 'store':
      return text(o.blob, MAX_STORE_BYTES) ? { t: 'store', blob: o.blob } : null;
    case 'handoff':
      return text(o.blob, MAX_HANDOFF_BYTES) ? { t: 'handoff', blob: o.blob } : null;
    case 'privacy': {
      const { id, what, above, touch, reason } = o;
      if (!int(id, 1, 0xffffffff)) return null;
      if (what === 'exit' || what === 'gone') return { t: 'privacy', id, what };
      if (what === 'on') return typeof above === 'boolean' && typeof touch === 'boolean' ? { t: 'privacy', id, what, above, touch } : null;
      return what === 'refused' && REFUSALS.includes(reason) ? { t: 'privacy', id, what, reason: reason as PrivacyRefusal } : null;
    }
    case 'failed':
      return o.what === 'sas' || o.what === 'power' ? { t: 'failed', what: o.what } : null;
    default:
      return null;
  }
}

/** Content of `F`: u16 bytes of this header, u16 format (1 = NV12), u32 screen, u32 width, u32 height, then the picture. */
export function parsePicture(content: Uint8Array<ArrayBuffer>): Picture | null {
  if (content.length < 16) return null;
  const v = new DataView(content.buffer, content.byteOffset, content.length);
  const header = v.getUint16(0, true);
  const [screen, width, height] = [4, 8, 12].map((o) => v.getUint32(o, true)) as [number, number, number];
  const sizes = int(width, 2, MAX_SIDE) && int(height, 2, MAX_SIDE) && width % 2 === 0 && height % 2 === 0;
  if (header < 16 || v.getUint16(2, true) !== 1 || !sizes || content.length !== header + (width * height * 3) / 2) return null;
  return { screen, width, height, data: content.subarray(header) };
}
