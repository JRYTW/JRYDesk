import type { Feature, Permissions } from './peer.ts';

export const CHANNEL = { input: 'input', control: 'control', file: 'file', tunnel: 'tunnel' } as const;

// ---------------------------------------------------------------- input

export type MouseButton = 'left' | 'right' | 'middle';

export const TOUCH_PHASES = ['down', 'move', 'up'] as const;
export type TouchPhase = (typeof TOUCH_PHASES)[number];
/** Keys of a phone. */
export const NAV_KEYS = [
  'back', 'home', 'recents', 'notifications', 'lock',
  // Of a remote control; only for a host with the feature `tv`.
  'up', 'down', 'left', 'right', 'ok', 'volume-up', 'volume-down', 'mute', 'play',
] as const;
export type NavKey = (typeof NAV_KEYS)[number];

/** client → host, on the `input` channel. x/y are 0..1 of the active display. */
export type InputMessage =
  | { t: 'move'; x: number; y: number }
  /** `raw`: as a mouse would report it, for games that look around; otherwise pixels of the cursor. */
  | { t: 'rel'; dx: number; dy: number; raw?: boolean }
  | { t: 'btn'; b: MouseButton; down: boolean; x?: number; y?: number }
  /** 120 = one notch; positive is down / right (DOM convention). */
  | { t: 'wheel'; dx: number; dy: number }
  /** KeyboardEvent.code */
  | { t: 'key'; code: string; down: boolean }
  | { t: 'text'; s: string }
  /** Press in order, release in reverse. */
  | { t: 'combo'; codes: string[] }
  /** Feature `touch`. One of up to ten fingers. */
  | { t: 'touch'; id: number; p: TouchPhase; x: number; y: number }
  | { t: 'release' };

// -------------------------------------------------------------- control

export interface DisplayInfo {
  id: string;
  name: string;
  /** Physical pixels. */
  width: number;
  height: number;
  primary: boolean;
}

/** `auto` (feature `auto`) follows the link: resolution and frame rate go down before text becomes unreadable. */
export type QualityPreset = 'auto' | 'smooth' | 'balanced' | 'sharp';
/** `sas` is Ctrl+Alt+Del and needs feature `sas`. */
export type SystemAction = 'lock' | 'sleep' | 'restart' | 'shutdown' | 'sas';

/** Someone who is connected to the same computer. */
export interface Person { id: string; name: string; input: boolean; recording: boolean }

/** What the screen shows now. `secure` is a permission prompt of Windows. */
export type DeskPlace = 'user' | 'lock' | 'login' | 'secure';

/** Everything a client must remember to wake this computer later. */
export interface WakeInfo {
  macs: string[];
  /** Directed broadcast addresses of its networks, for clients on the same network. */
  broadcasts: string[];
  /** For `client:wake`. */
  key: string;
}

/** Where a client on the same network finds this computer without the server. Empty addresses: nowhere now. */
export interface LanInfo {
  addresses: string[];
  port: number;
  /** For lanProof(). */
  key: string;
}

/**
 * Something the host has ready: a picture or files on its clipboard, or a printed document (PDF). The client fetches
 * the parts with `download` and `offer`; a new clipboard offer replaces the one before.
 */
export interface Offer {
  id: string;
  kind: 'image' | 'files' | 'print';
  /** File name of a single item, else a short title. */
  name: string;
  size: number;
  /** Relative paths with '/'; folders have size 0. A picture is one PNG, a print job one PDF. */
  items: OfferItem[];
}
export interface OfferItem { rel: string; size: number; dir: boolean }

export type ControlFromHost =
  | {
      t: 'welcome';
      hostName: string;
      permissions: Permissions;
      displays: DisplayInfo[];
      activeDisplayId: string;
      quality: QualityPreset;
      features?: Feature[];
    }
  /** Everyone who is connected, after each change. `you` is the receiver. */
  | { t: 'people'; you: string; people: Person[] }
  /** `service`: the system service is installed, so lock screen, sign-in and permission prompts can be seen and used. */
  | { t: 'desk'; where: DeskPlace; service: boolean }
  | { t: 'privacy'; on: boolean }
  | { t: 'offer'; offer: Offer }
  | { t: 'offer-gone'; id: string }
  /** Answer to `clip-set`. */
  | { t: 'clip-done'; id: string; ok: boolean }
  | { t: 'wake'; wake: WakeInfo }
  | { t: 'lan'; lan: LanInfo }
  /** A small copy of the desktop background, as base64 JPEG, for the list of computers; '' when there is none. */
  | { t: 'wallpaper'; image: string }
  /** With it, this client may ask the server whether the computer is online; see presenceProof(). */
  | { t: 'presence'; key: string }
  /** Feature `limit`: this connection ends in `leftMs`, or null: whenever people like. Sent at the start and after each change. */
  | { t: 'limit'; leftMs: number | null }
  | { t: 'displays'; displays: DisplayInfo[]; activeDisplayId: string }
  | { t: 'permissions'; permissions: Permissions }
  | { t: 'quality'; quality: QualityPreset }
  /** Position on the active display (0..1); inside=false when it is on another display. */
  | { t: 'cursor'; x: number; y: number; inside: boolean }
  | { t: 'clipboard'; text: string }
  | { t: 'chat'; text: string; at: number }
  /** base64url 32-byte token for auth method `token`. */
  | { t: 'token'; token: string; expiresAt: number | null; persistent: boolean }
  | { t: 'pong'; id: number }
  | { t: 'notice'; code: 'permission-denied' | 'action-failed'; detail?: string }
  | { t: 'bye'; reason: 'closed-by-host' | 'replaced' | 'host-quit' | 'handoff' | 'time-limit' | 'guest-limit' };

export type ControlFromClient =
  | { t: 'set-display'; id: string }
  | { t: 'set-quality'; quality: QualityPreset }
  | { t: 'set-audio'; enabled: boolean }
  /** Feature `auto`. Pictures pile up here: this client decodes only `fps` of them per second. Repeated while that lasts. */
  | { t: 'behind'; fps: number }
  | { t: 'clipboard'; text: string }
  | { t: 'chat'; text: string; at: number }
  /** Feature `touch`. */
  | { t: 'nav'; key: NavKey }
  | { t: 'system'; action: SystemAction }
  | { t: 'privacy'; on: boolean }
  /** This client started or stopped recording; everyone and the PC itself are told. */
  | { t: 'recording'; on: boolean }
  /**
   * A stroke on the shared screen. Points are x,y pairs 0..1 of the active display; the same id continues the stroke.
   * `width` is a fraction of the display height.
   */
  | { t: 'draw'; id: number; color: string; width: number; points: number[]; end: boolean }
  /** undo takes back this client's last stroke, clear removes every stroke of this client. */
  | { t: 'draw-undo' }
  | { t: 'draw-clear' }
  /** Everything uploaded with `clip: id` goes on the clipboard of the PC, as one picture or as files. */
  | { t: 'clip-set'; id: string; kind: 'image' | 'files' }
  /** Ask for a persistent token. Host refuses unless the unattended password was used. */
  | { t: 'trust' }
  /** Feature `limit`: the plan of this device, signed by the server. */
  | { t: 'badge'; badge: string }
  | { t: 'ping'; id: number }
  | { t: 'bye' };

export const MAX_WALLPAPER_CHARS = 90_000;
export const MAX_CLIPBOARD_CHARS = 60_000;
export const MAX_CHAT_CHARS = 2_000;
export const MAX_TEXT_CHARS = 4_000;
/** Numbers in one `draw` message; x and y count separately. */
export const MAX_DRAW_NUMBERS = 400;
/** Strokes at least this wide are a highlighter: everyone draws them at 40 % opacity, the others solid. */
export const HIGHLIGHTER_WIDTH = 0.02;
export const MAX_OFFER_ITEMS = 500;
/** Pictures up to this size are fetched without asking. */
export const AUTO_CLIP_BYTES = 12 * 1024 * 1024;

// ----------------------------------------------------------------- file

export const FILE_CHUNK_BYTES = 32 * 1024;
export const FILE_BUFFER_HIGH = 1024 * 1024;
export const FILE_BUFFER_LOW = 256 * 1024;

export interface FileEntry {
  name: string;
  /** Absolute path on the host. */
  path: string;
  kind: 'file' | 'dir' | 'drive';
  size: number;
  modified: number;
}

/**
 * Transfer ids are uint32 chosen by the client for both directions.
 * Download: `download` → `file-start` → chunks → `file-end`.
 * Upload:   `upload` → `upload-ready` → chunks → `upload-end` → `upload-done`.
 * Either side may send `file-cancel`; failures arrive as `file-error`.
 *
 * Resuming (feature `resume`): a download names the `offset` it already has and the `stamp` from the first
 * `file-start`; the host answers with the offset it really starts at, which is 0 when the file has changed. An upload
 * carries a `key` the client made up for this file; when the link is lost the host keeps the part for seven days, and
 * `upload-ready` tells how much of it is there. `file-cancel` deletes the part.
 *
 * Folders (feature `tree`): `tree` answers with everything below a folder. Uploads of one folder share a `batch` and give
 * `rel`, the path inside the target folder including the name of the folder itself; when that name is taken the host picks
 * a free one for the whole batch.
 */
export type FileFromClient =
  /** path '' lists drives and common folders. */
  | { t: 'list'; req: number; path: string }
  /** path is ignored when `offer` is given. */
  | { t: 'download'; id: number; path: string; offset?: number; stamp?: string; offer?: { id: string; index: number } }
  /** clip: into a hidden folder that a later `clip-set` puts on the clipboard. */
  | { t: 'upload'; id: number; name: string; size: number; dir?: string; rel?: string; batch?: string; key?: string; clip?: string }
  /** An empty folder; answered with `made` or `list-error`. */
  | { t: 'mkdir'; req: number; dir?: string; rel: string; batch: string; clip?: string }
  | { t: 'tree'; req: number; path: string }
  | { t: 'upload-end'; id: number }
  | { t: 'file-cancel'; id: number };

export type FileErrorCode = 'denied' | 'not-found' | 'exists' | 'too-large' | 'io' | 'busy' | 'cancelled';

export type FileFromHost =
  /** truncated: the folder holds more than fits in one message. */
  | { t: 'listing'; req: number; path: string; parent: string | null; entries: FileEntry[]; truncated: boolean }
  | { t: 'list-error'; req: number; code: FileErrorCode }
  | { t: 'made'; req: number }
  /** Pages of one answer, in order; `last` ends it. `skipped` counts what could not be read or was beyond the limit. */
  | { t: 'tree'; req: number; entries: TreeEntry[]; last: boolean; skipped: number }
  | { t: 'file-start'; id: number; name: string; size: number; offset?: number; stamp?: string }
  | { t: 'file-end'; id: number }
  | { t: 'upload-ready'; id: number; offset?: number }
  | { t: 'upload-done'; id: number; path: string }
  | { t: 'file-error'; id: number; code: FileErrorCode }
  | { t: 'file-cancel'; id: number };

export interface TreeEntry {
  /** Below the folder that was asked for, with '/'. */
  rel: string;
  /** Absolute path on the host, for `download`. */
  path: string;
  size: number;
  dir: boolean;
}
export const MAX_TREE_ENTRIES = 20_000;

export function encodeChunk(id: number, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(4 + data.byteLength);
  new DataView(out.buffer).setUint32(0, id);
  out.set(data, 4);
  return out;
}

export function decodeChunk(buf: ArrayBuffer | Uint8Array): { id: number; data: Uint8Array } | null {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8.byteLength < 4 || u8.byteLength > 4 + FILE_CHUNK_BYTES) return null;
  const id = new DataView(u8.buffer, u8.byteOffset, 4).getUint32(0);
  return { id, data: u8.subarray(4) };
}

// --------------------------------------------------------------- tunnel

/**
 * Channel `tunnel` exists only when both sides have the feature. The client opens connections; the host dials.
 * Frame: u32 connection id (chosen by the client), u8 operation, payload.
 * Each side may have TUNNEL_WINDOW bytes of data on the way per connection; `credit` (u32) gives bytes back.
 */
export const TUNNEL = { open: 0, opened: 1, data: 2, end: 3, close: 4, credit: 5 } as const;
export type TunnelOp = (typeof TUNNEL)[keyof typeof TUNNEL];
export const TUNNEL_DATA_BYTES = 16 * 1024;
export const TUNNEL_WINDOW = 512 * 1024;
export const MAX_TUNNEL_CONNECTIONS = 128;
/** Payload of `close`, in ASCII. */
export type TunnelCloseCode = 'done' | 'refused' | 'unreachable' | 'timeout' | 'denied' | 'busy' | 'error';

export function encodeTunnel(id: number, op: TunnelOp, payload: Uint8Array = new Uint8Array()): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(5 + payload.byteLength);
  new DataView(out.buffer).setUint32(0, id);
  out[4] = op;
  out.set(payload, 5);
  return out;
}

export function decodeTunnel(buf: ArrayBuffer | Uint8Array): { id: number; op: TunnelOp; payload: Uint8Array } | null {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8.byteLength < 5 || u8.byteLength > 5 + TUNNEL_DATA_BYTES || u8[4]! > 5) return null;
  return { id: new DataView(u8.buffer, u8.byteOffset, 4).getUint32(0), op: u8[4] as TunnelOp, payload: u8.subarray(5) };
}
