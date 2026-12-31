import { clipboard, ClipboardItem } from 'electron';
import koffi from 'koffi';
import { MAX_OFFER_ITEMS } from '@jrydesk/protocol';
import type { Win32 } from './input/winapi.ts';
import type { PcClipboard } from './pc-clipboard.ts';

const PNG = 'image/png';
const CF_HDROP = 15;
const GMEM_MOVEABLE = 2;
const HWND_MESSAGE = -3;
/** Another program has it open for a moment, often because it was told about the same change. */
const TRIES = 10;
const RETRY_MS = 20;
const DROPEFFECT_COPY = 1;

type Handle = number | bigint;

/** DROPFILES: where the names begin, a point that nobody reads, and that they are UTF-16. Each name ends with a zero, the list with another. */
export function dropFiles(paths: readonly string[]): Buffer {
  const head = Buffer.alloc(20);
  head.writeUInt32LE(20, 0);
  head.writeUInt32LE(1, 16);
  return Buffer.concat([head, Buffer.from(`${paths.join('\0')}\0\0`, 'utf16le')]);
}

/** Files as Explorer puts them on the clipboard; Electron only knows texts and pictures. */
function loadFiles(): Pick<PcClipboard, 'files' | 'writeFiles'> {
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const shell32 = koffi.load('shell32.dll');
  const OpenClipboard = user32.func('__stdcall', 'OpenClipboard', 'int', ['intptr']);
  const CloseClipboard = user32.func('__stdcall', 'CloseClipboard', 'int', []);
  const EmptyClipboard = user32.func('__stdcall', 'EmptyClipboard', 'int', []);
  const GetClipboardData = user32.func('__stdcall', 'GetClipboardData', 'intptr', ['uint32']);
  const SetClipboardData = user32.func('__stdcall', 'SetClipboardData', 'intptr', ['uint32', 'intptr']);
  const IsClipboardFormatAvailable = user32.func('__stdcall', 'IsClipboardFormatAvailable', 'int', ['uint32']);
  const RegisterClipboardFormatW = user32.func('__stdcall', 'RegisterClipboardFormatW', 'uint32', ['str16']);
  const CreateWindowExW = user32.func('__stdcall', 'CreateWindowExW', 'intptr', [
    'uint32', 'str16', 'str16', 'uint32', 'int', 'int', 'int', 'int', 'intptr', 'intptr', 'intptr', 'intptr',
  ]);
  const DragQueryFileW = shell32.func('__stdcall', 'DragQueryFileW', 'uint32', ['intptr', 'uint32', 'void *', 'uint32']);
  const GlobalAlloc = kernel32.func('__stdcall', 'GlobalAlloc', 'intptr', ['uint32', 'size_t']);
  const GlobalFree = kernel32.func('__stdcall', 'GlobalFree', 'intptr', ['intptr']);
  const GlobalLock = kernel32.func('__stdcall', 'GlobalLock', 'intptr', ['intptr']);
  const GlobalUnlock = kernel32.func('__stdcall', 'GlobalUnlock', 'int', ['intptr']);
  const RtlMoveMemory = kernel32.func('__stdcall', 'RtlMoveMemory', 'void', ['intptr', 'void *', 'size_t']);

  /** Without a window as its owner, the clipboard does not take data. */
  let owner: Handle = 0;

  async function opened<T>(use: () => T): Promise<T> {
    owner ||= CreateWindowExW(0, 'STATIC', '', 0, 0, 0, 0, 0, HWND_MESSAGE, 0, 0, 0) as Handle;
    for (let i = 0; !OpenClipboard(owner); i++) {
      if (i >= TRIES) throw new Error('the clipboard is in use');
      await new Promise((r) => setTimeout(r, RETRY_MS));
    }
    try {
      return use();
    } finally {
      CloseClipboard();
    }
  }

  function put(format: number, data: Buffer): void {
    const memory = GlobalAlloc(GMEM_MOVEABLE, data.byteLength) as Handle;
    const at = memory && (GlobalLock(memory) as Handle);
    if (!at) throw new Error('out of memory');
    RtlMoveMemory(at, data, data.byteLength);
    GlobalUnlock(memory);
    // From here on it belongs to Windows.
    if (SetClipboardData(format, memory)) return;
    GlobalFree(memory);
    throw new Error('the clipboard refused the files');
  }

  return {
    async files() {
      if (!IsClipboardFormatAvailable(CF_HDROP)) return null;
      return opened(() => {
        const drop = GetClipboardData(CF_HDROP) as Handle;
        if (!drop) return null;
        const count = DragQueryFileW(drop, 0xffffffff, null, 0) as number;
        // One more than can be sent is enough to know that it is too many.
        return Array.from({ length: Math.min(count, MAX_OFFER_ITEMS + 1) }, (_, i) => {
          const name = Buffer.alloc(((DragQueryFileW(drop, i, null, 0) as number) + 1) * 2);
          return name.toString('utf16le', 0, (DragQueryFileW(drop, i, name, name.byteLength / 2) as number) * 2);
        });
      });
    },
    async writeFiles(paths) {
      await opened(() => {
        EmptyClipboard();
        put(CF_HDROP, dropFiles(paths));
        // Otherwise Explorer may move them out of the folder they lie in.
        const effect = Buffer.alloc(4);
        effect.writeUInt32LE(DROPEFFECT_COPY);
        put(RegisterClipboardFormatW('Preferred DropEffect') as number, effect);
      });
    },
  };
}

/** The clipboard that the user of this PC works with. */
export function windowsClipboard(win32: Pick<Win32, 'clipboardSequence' | 'clipboardIsPrivate'>): PcClipboard {
  return {
    sequence: () => win32.clipboardSequence(),
    isPrivate: () => win32.clipboardIsPrivate(),
    read: () => clipboard.readText(),
    write: (text) => clipboard.writeText(text),
    ...loadFiles(),
    async image() {
      if (!(await clipboard.has(PNG))) return null;
      for (const item of await clipboard.read()) {
        if (item.types.includes(PNG)) return new Uint8Array(await (await item.getType(PNG)).arrayBuffer());
      }
      return null;
    },
    writeImage: (png) => clipboard.write([new ClipboardItem({ [PNG]: new Blob([new Uint8Array(png)], { type: PNG }) })]),
  };
}
