import koffi from 'koffi';
import type { Backdrop, Fit } from '../wallpaper.ts';
import type { Point, Rect } from './coords.ts';

/** MOUSEKEYS */
export interface MouseKeys { flags: number; maxSpeed: number; timeToMaxSpeed: number; ctrlSpeed: number }

/** Thin Win32 bindings. Electron is per-monitor DPI aware, so every pixel here is physical. */
export interface Win32 {
  sendInput(buf: Buffer, count: number, size: number): number;
  cursorPos(): Point | null;
  virtualScreen(): Rect;
  buttonsSwapped(): boolean;
  /** Exact bounds of the monitor nearest to a physical point. */
  monitorRect(p: Point): Rect | null;
  /** Whether the topmost window at a physical point belongs to this process. */
  ownWindowAt(p: Point): boolean;
  /** Whether this process has the keyboard focus. */
  ownWindowFocused(): boolean;
  /** The lock screen, a permission prompt or the like has the screen, and this process may not touch it. */
  desktopHidden(): boolean;
  /** Changes every time anything writes to the clipboard. */
  clipboardSequence(): number;
  /** Password managers mark secrets with this format so that monitors leave them alone. */
  clipboardIsPrivate(): boolean;
  scanToVk(scan: number): number;
  /** The desktop background of the primary monitor. */
  wallpaper(): Backdrop;
  /** What Windows believes: Mouse Keys and a mouse of a remote desktop count as well. */
  mousePresent(): boolean;
  /** Mice, touchpads and whatever else moves the pointer and is really attached. */
  mice(): number;
  /** CURSORINFO: 1 shown, 0 hidden, 2 suppressed after touch or pen; null while another desktop has the screen. */
  cursorFlags(): number | null;
  mouseKeys(): MouseKeys | null;
  /** For this session of Windows only, nothing is saved. */
  setMouseKeys(k: MouseKeys): boolean;
}

const text = (b: Buffer, offset = 0, chars = (b.length - offset) >> 1) => b.toString('utf16le', offset, offset + chars * 2).split('\0')[0]!;

/** WallpaperStyle and TileWallpaper of the control panel. */
export const fitOf = (style: string, tile: string): Fit =>
  ({ 2: 'stretch', 6: 'fit', 10: 'fill', 22: 'span' } as const)[style] ?? (tile === '1' ? 'tile' : 'center');

/** TranscodedImageCache_00N: the picture of one monitor and which one that is. */
export const readImageCache = (b: Buffer): { file: string; monitor: string } | null =>
  (b.length >= 800 && b.readUInt32LE(0) === 0x1c37a ? { file: text(b, 24, 260), monitor: text(b, 544, 128) } : null);

export function loadWin32(): Win32 {
  const user32 = koffi.load('user32.dll');
  const advapi32 = koffi.load('advapi32.dll');
  const POINT = koffi.struct({ x: 'int32', y: 'int32' });
  const SendInput = user32.func('__stdcall', 'SendInput', 'uint32', ['uint32', 'void *', 'int']);
  const GetCursorPos = user32.func('__stdcall', 'GetCursorPos', 'int', ['void *']);
  const GetSystemMetrics = user32.func('__stdcall', 'GetSystemMetrics', 'int', ['int']);
  const MonitorFromPoint = user32.func('__stdcall', 'MonitorFromPoint', 'intptr', [POINT, 'uint32']);
  const GetMonitorInfoW = user32.func('__stdcall', 'GetMonitorInfoW', 'int', ['intptr', 'void *']);
  const WindowFromPoint = user32.func('__stdcall', 'WindowFromPoint', 'intptr', [POINT]);
  const GetAncestor = user32.func('__stdcall', 'GetAncestor', 'intptr', ['intptr', 'uint32']);
  const GetForegroundWindow = user32.func('__stdcall', 'GetForegroundWindow', 'intptr', []);
  const GetWindowThreadProcessId = user32.func('__stdcall', 'GetWindowThreadProcessId', 'uint32', ['intptr', 'void *']);
  const OpenInputDesktop = user32.func('__stdcall', 'OpenInputDesktop', 'intptr', ['uint32', 'int', 'uint32']);
  const CloseDesktop = user32.func('__stdcall', 'CloseDesktop', 'int', ['intptr']);
  const GetClipboardSequenceNumber = user32.func('__stdcall', 'GetClipboardSequenceNumber', 'uint32', []);
  const RegisterClipboardFormatW = user32.func('__stdcall', 'RegisterClipboardFormatW', 'uint32', ['str16']);
  const IsClipboardFormatAvailable = user32.func('__stdcall', 'IsClipboardFormatAvailable', 'int', ['uint32']);
  const SystemParametersInfoW = user32.func('__stdcall', 'SystemParametersInfoW', 'int', ['uint32', 'uint32', 'void *', 'uint32']);
  const MapVirtualKeyW = user32.func('__stdcall', 'MapVirtualKeyW', 'uint32', ['uint32', 'uint32']);

  const EnumDisplayDevicesW = user32.func('__stdcall', 'EnumDisplayDevicesW', 'int', ['str16', 'uint32', 'void *', 'uint32']);
  const GetSysColor = user32.func('__stdcall', 'GetSysColor', 'uint32', ['int']);
  const GetCursorInfo = user32.func('__stdcall', 'GetCursorInfo', 'int', ['void *']);
  const GetRawInputDeviceList = user32.func('__stdcall', 'GetRawInputDeviceList', 'uint32', ['void *', 'void *', 'uint32']);
  const GetRawInputDeviceInfoW = user32.func('__stdcall', 'GetRawInputDeviceInfoW', 'uint32', ['intptr', 'uint32', 'void *', 'void *']);
  const RegGetValueW = advapi32.func('__stdcall', 'RegGetValueW', 'int32', ['intptr', 'str16', 'str16', 'uint32', 'void *', 'void *', 'void *']);

  /** A value of HKEY_CURRENT_USER\Control Panel\Desktop, or an empty buffer. */
  const desktopValue = (name: string): Buffer => {
    const data = Buffer.alloc(4096);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(data.length, 0);
    return RegGetValueW(-0x7fffffff, 'Control Panel\\Desktop', name, 0xffff, null, data, size) === 0 ? data.subarray(0, size.readUInt32LE(0)) : data.subarray(0, 0);
  };
  const monitorInfo = (monitor: number | bigint): { rect: Rect; device: string } | null => {
    const info = Buffer.alloc(104);
    info.writeUInt32LE(104, 0);
    if (!GetMonitorInfoW(monitor, info)) return null;
    const [l, t, r, b] = [4, 8, 12, 16].map((o) => info.readInt32LE(o)) as [number, number, number, number];
    return { rect: { x: l, y: t, width: r - l, height: b - t }, device: text(info, 40) };
  };
  /** \\?\DISPLAY#…, the same name that the wallpaper is stored with. */
  const monitorPath = (device: string): string => {
    const b = Buffer.alloc(840);
    b.writeUInt32LE(840, 0);
    return EnumDisplayDevicesW(device, 0, b, 1) ? text(b, 328, 128) : '';
  };
  const virtualScreen = (): Rect => ({
    x: GetSystemMetrics(76) as number,
    y: GetSystemMetrics(77) as number,
    width: GetSystemMetrics(78) as number,
    height: GetSystemMetrics(79) as number,
  });

  const privateFormats = ['ExcludeClipboardContentFromMonitorProcessing', 'Clipboard Viewer Ignore'].map(
    (n) => RegisterClipboardFormatW(n) as number,
  );

  const isOwn = (hwnd: number | bigint): boolean => {
    if (!hwnd) return false;
    const pid = Buffer.alloc(4);
    GetWindowThreadProcessId(hwnd, pid);
    return pid.readUInt32LE(0) === process.pid;
  };

  return {
    ownWindowAt(p) {
      const hwnd = WindowFromPoint(p) as number | bigint;
      return isOwn((GetAncestor(hwnd, 2) as number | bigint) || hwnd);
    },
    desktopHidden() {
      const desktop = OpenInputDesktop(0, 0, 1) as number | bigint;
      if (desktop) CloseDesktop(desktop);
      return !desktop;
    },
    ownWindowFocused: () => isOwn(GetForegroundWindow() as number | bigint),
    sendInput: (buf, count, size) => SendInput(count, buf, size) as number,
    cursorPos() {
      const b = Buffer.alloc(8);
      return GetCursorPos(b) ? { x: b.readInt32LE(0), y: b.readInt32LE(4) } : null;
    },
    virtualScreen,
    buttonsSwapped: () => GetSystemMetrics(23) !== 0,
    monitorRect: (p) => monitorInfo(MonitorFromPoint(p, 2) as number | bigint)?.rect ?? null,
    clipboardSequence: () => GetClipboardSequenceNumber() as number,
    clipboardIsPrivate: () => privateFormats.some((f) => f !== 0 && IsClipboardFormatAvailable(f) !== 0),
    wallpaper() {
      const b = Buffer.alloc(2 * 1024);
      const all = virtualScreen();
      const primary = monitorInfo(MonitorFromPoint({ x: 0, y: 0 }, 1) as number | bigint);
      const color = GetSysColor(1) as number;
      const fit = fitOf(text(desktopValue('WallpaperStyle')), text(desktopValue('TileWallpaper')));
      let file = SystemParametersInfoW(0x73, 1024, b, 0) ? text(b) : '';
      let copy = 'TranscodedWallpaper';
      const path = primary && fit !== 'span' ? monitorPath(primary.device).toLowerCase() : '';
      for (let i = 0; path && i < 16; i++) {
        const n = String(i).padStart(3, '0');
        const own = readImageCache(desktopValue(`TranscodedImageCache_${n}`));
        if (own?.monitor.toLowerCase() === path) [file, copy] = [own.file, `Transcoded_${n}`];
      }
      return { file, copy, fit, color: [color & 255, (color >> 8) & 255, (color >> 16) & 255], screen: primary?.rect ?? all, all };
    },
    mousePresent: () => GetSystemMetrics(19) !== 0,
    mice() {
      const count = Buffer.alloc(4);
      GetRawInputDeviceList(null, count, 16);
      const list = Buffer.alloc(16 * count.readUInt32LE(0));
      const got = GetRawInputDeviceList(list, count, 16) as number;
      let mice = 0;
      // A device that comes or goes in between makes the call fail with -1; the next look gets it right.
      for (let i = 0; i * 16 < list.length && got !== 0xffffffff && i < got; i++) {
        if (list.readUInt32LE(i * 16 + 8) !== 0) continue;
        const name = Buffer.alloc(1024);
        const size = Buffer.alloc(4);
        size.writeUInt32LE(512, 0);
        GetRawInputDeviceInfoW(list.readBigInt64LE(i * 16), 0x20000007, name, size);
        if (!text(name).toUpperCase().includes('ROOT#RDP_')) mice++;
      }
      return mice;
    },
    cursorFlags() {
      const info = Buffer.alloc(24);
      info.writeUInt32LE(24, 0);
      return GetCursorInfo(info) ? info.readUInt32LE(4) : null;
    },
    mouseKeys() {
      const k = Buffer.alloc(28);
      k.writeUInt32LE(28, 0);
      if (!SystemParametersInfoW(0x36, 28, k, 0)) return null;
      const [flags, maxSpeed, timeToMaxSpeed, ctrlSpeed] = [4, 8, 12, 16].map((o) => k.readUInt32LE(o)) as [number, number, number, number];
      return { flags, maxSpeed, timeToMaxSpeed, ctrlSpeed };
    },
    setMouseKeys(m) {
      const k = Buffer.alloc(28);
      [28, m.flags, m.maxSpeed, m.timeToMaxSpeed, m.ctrlSpeed].forEach((v, i) => k.writeUInt32LE(v, i * 4));
      return SystemParametersInfoW(0x37, 28, k, 0) !== 0;
    },
    scanToVk: (scan) => MapVirtualKeyW(scan, 3) as number,
  };
}
