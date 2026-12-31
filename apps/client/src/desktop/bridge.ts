import type { LanInfo, WakeInfo } from '@jrydesk/protocol';
import type { Look } from '@jrydesk/paper';
import type { StoredToken } from '../lib/storage.ts';

/** What a controller window learns from the main process. Implemented by apps/host/src/preload/desk.ts. */
export interface DeskInfo {
  /** Origin of the server that knows the computer, e.g. https://desk.example.com */
  server: string;
  hostId: string;
  /** Alias, else the last known name; empty for a first connection. */
  name: string;
  /** From a pasted link. Used once and never stored. */
  password?: string;
  /** This Windows PC: name shown to the other side, and the id that trusted tokens are bound to. */
  deviceName: string;
  deviceId: string;
  /** Trusted login. The main process keeps it encrypted. */
  token: StoredToken | null;
  /** Opaque JSON written with savePrefs(). */
  prefs: string;
  /** What the computer said about waking it, from an earlier session. */
  wake?: WakeInfo;
  /** Where it can be reached on the network that this PC is in now. */
  door?: LanDoor;
  /** Its desktop background from an earlier session, as base64 JPEG. */
  cover?: string;
  look: Look;
  /** False: on a free plan of a server that has limits. */
  member: boolean;
  /** Nobody is signed in on this PC, but its server wants that. */
  out: boolean;
  /** Languages of Windows, the preferred one first. */
  locales: string[];
}

export interface LanDoor { url: string; key: string }

/** A computer in the address book, as an empty window shows it. */
export interface KnownDesk { key: string; hostId: string; name: string; alias: string; online: boolean | null; open: boolean }

export interface DeskBridge {
  info(): Promise<DeskInfo>;
  /** For an empty window, whose DeskInfo names no computer. */
  desks(): Promise<KnownDesk[]>;
  /** Makes this window that of a computer, and loads it again. Resolves to what went wrong. */
  go(to: { address: string } | { key: string }): Promise<string | null>;
  /** Logged in: adds the computer to the address book under the name it reported. */
  connected(hostName: string): Promise<void>;
  /** null forgets it. */
  saveToken(token: StoredToken | null): Promise<void>;
  savePrefs(prefs: string): Promise<void>;
  /** The clipboard of this PC. Texts that a password manager marked as private never arrive. */
  onClipboard(fn: (text: string) => void): void;
  writeClipboard(text: string): Promise<void>;
  setFullscreen(on: boolean): Promise<void>;
  onFullscreen(fn: (on: boolean) => void): void;
  /** The window is about to close: time for a goodbye. */
  onLeave(fn: () => void): void;
  /** Opens 下載\JRYDesk. */
  showDownloads(): Promise<void>;
  setTitle(title: string): Promise<void>;
  close(): Promise<void>;
  /** The look was changed in the main window. The text size is the zoom factor of the window and needs nothing here. */
  onLook(fn: (look: Look) => void): void;
  /** Shows the plan of this PC to the computer (channels.ts `badge`); null without one. Asked again for every connection. */
  badge(): Promise<string | null>;
  /** Of this PC, for the server of this computer only. */
  pass(): Promise<string | null>;
  /** Opens the main window where a licence code can be entered. */
  openAccount(): Promise<void>;
  /** With it, the server tells whether the computer is online. */
  savePresence(key: string): Promise<void>;

  // Everything a remote computer names (names, `rel`) is untrusted: the main process has to clean and confine it.

  /** The computer told how to wake it. */
  saveWake(wake: WakeInfo): Promise<void>;
  /** The computer told where it is on its network. Resolves to where that is for this PC, if it is on the same one. */
  saveLan(lan: LanInfo): Promise<LanDoor | null>;
  /** Sends magic packets for this computer on the networks of this PC. The page asks the server for help by itself. */
  wake(): Promise<void>;
  /** Its desktop background, as base64 JPEG; '' when it has none. */
  saveWallpaper(image: string): Promise<void>;
  disk: DeskDisk;
  clip: DeskClip;
  /** Opens the print dialog of Windows for the PDF of a finished `print` job. False when that failed. */
  print(job: number): Promise<boolean>;
  record: DeskRecord;
  tunnel: DeskTunnel;
}

/**
 * Downloads, written by the main process as they arrive. A job is one item of the list: a file, or a folder with
 * everything below it. Its files come one after the other: open, write…, close.
 *
 * Unfinished files (`.part`) are kept for seven days unless discarded. They are found again by the key of the job and `rel`,
 * also from a later window. Calls of one job arrive in order; the page waits for `write` before it sends much more.
 */
export interface DeskDisk {
  /**
   * `key` names what is being fetched, e.g. the path on the other computer; begin() with the key of an unfinished job goes on
   * with that job and its folder. `into`: `downloads` is 下載\JRYDesk (the main process picks a free name), `clip` and `print`
   * are hidden folders of which only the newest few are kept.
   */
  begin(o: { key: string; name: string; folder: boolean; into: 'downloads' | 'clip' | 'print' }): Promise<number>;
  /** What is there of a file: an unfinished part, or all of it when it was closed before. */
  part(job: number, rel: string): Promise<{ offset: number; stamp: string } | null>;
  /** Cuts the part to `offset` and appends from there. `rel` uses '/'; for a single file it is the file name. */
  open(job: number, rel: string, o: { size: number; offset: number; stamp: string }): Promise<void>;
  write(job: number, data: Uint8Array): Promise<void>;
  /** The open file is complete. Rejects when its size is not the announced one. */
  close(job: number): Promise<void>;
  mkdir(job: number, rel: string): Promise<void>;
  /** All files are there. Resolves to the name used in the folder. */
  finish(job: number): Promise<string>;
  /** Cancelled: deletes the part that is open. Files that were closed stay. */
  discard(job: number): Promise<void>;
}

/** Pictures and files on the clipboard of this PC. Texts keep using onClipboard() and writeClipboard(). */
export interface DeskClip {
  /**
   * A picture or files were copied on this PC; null when something else was. Same rules as onClipboard(): only for the
   * window in front, nothing private, nothing that put() placed there.
   */
  onChange(fn: (clip: LocalClip | null) => void): void;
  /** At most `length` bytes of one item; fewer only at its end. Rejects when it is gone or has changed. */
  read(id: string, index: number, offset: number, length: number): Promise<Uint8Array>;
  /** Puts a finished `clip` job on the clipboard, as a picture or as files. False when another program is in front. */
  put(job: number, kind: 'image' | 'files'): Promise<boolean>;
}
export interface LocalClip {
  id: string;
  kind: 'image' | 'files';
  /** File name of a single item, else a short title. */
  name: string;
  size: number;
  /** As in Offer: relative paths with '/', folders with size 0 before what is in them. A picture is one PNG. */
  items: { rel: string; size: number; dir: boolean }[];
}

/**
 * A recording, appended to a file in 影片\JRYDesk while it runs. When the window closes without finish(), the file is kept:
 * what was written so far can be played.
 */
export interface DeskRecord {
  begin(extension: 'mp4' | 'webm'): Promise<number>;
  write(id: number, data: Uint8Array): Promise<void>;
  /** Resolves to the file name. */
  finish(id: number): Promise<string>;
  show(): Promise<void>;
}

export interface TunnelRule {
  id: string;
  localPort: number;
  /** As seen from the other computer; `localhost` is that computer itself. */
  host: string;
  port: number;
  on: boolean;
}
/** `conn` is a uint32 that is unique in this window; it is used as connection id in the data channel as well. */
export type TunnelEvent =
  | { t: 'open'; conn: number; localPort: number }
  | { t: 'data'; conn: number; data: Uint8Array }
  /** The local program sends nothing more, but may still read. */
  | { t: 'end'; conn: number }
  | { t: 'close'; conn: number };

/** TCP listeners on 127.0.0.1. The page speaks the tunnel protocol; the main process only knows sockets. */
export interface DeskTunnel {
  /** Rules of this computer. */
  rules(): Promise<TunnelRule[]>;
  saveRules(rules: TunnelRule[]): Promise<void>;
  /** On 127.0.0.1 only. */
  listen(localPort: number): Promise<'ok' | 'in-use' | 'failed'>;
  /** Also closes the connections that came in through it. */
  unlisten(localPort: number): Promise<void>;
  onEvent(fn: (e: TunnelEvent) => void): void;
  /** Lets the main process read this many more bytes from the local program. A new connection starts with none. */
  credit(conn: number, bytes: number): Promise<void>;
  /** Resolves when the local program has taken the data. */
  write(conn: number, data: Uint8Array): Promise<void>;
  end(conn: number): Promise<void>;
  close(conn: number): Promise<void>;
}
