import { contextBridge, ipcRenderer } from 'electron';
import type { DeskBridge } from '../../../client/src/desktop/bridge.ts';
import { onLook } from './look.ts';

const ask = (name: string) => (...args: unknown[]) => ipcRenderer.invoke(`desk:${name}`, ...args);
const listen = <T>(name: string) => (fn: (v: T) => void) => void ipcRenderer.on(`desk:${name}`, (_e, v: T) => fn(v));

const bridge: DeskBridge = {
  info: ask('info'), desks: ask('desks'), go: ask('go'), connected: ask('connected'), saveToken: ask('saveToken'), savePrefs: ask('savePrefs'),
  saveWake: ask('saveWake'), saveLan: ask('saveLan'), wake: ask('wake'), saveWallpaper: ask('saveWallpaper'),
  onClipboard: listen('clipboard'), writeClipboard: ask('writeClipboard'),
  setFullscreen: ask('setFullscreen'), onFullscreen: listen('fullscreen'), onLeave: listen('leave'),
  showDownloads: ask('showDownloads'), setTitle: ask('setTitle'), close: ask('close'),
  onLook, badge: ask('badge'), pass: ask('pass'), openAccount: ask('openAccount'), savePresence: ask('savePresence'),
  disk: {
    begin: ask('disk.begin'), part: ask('disk.part'), open: ask('disk.open'), write: ask('disk.write'), close: ask('disk.close'),
    mkdir: ask('disk.mkdir'), finish: ask('disk.finish'), discard: ask('disk.discard'),
  },
  clip: { onChange: listen('clip'), read: ask('clip.read'), put: ask('clip.put') },
  print: ask('print'),
  record: { begin: ask('record.begin'), write: ask('record.write'), finish: ask('record.finish'), show: ask('record.show') },
  tunnel: {
    rules: ask('tunnel.rules'), saveRules: ask('tunnel.saveRules'), listen: ask('tunnel.listen'), unlisten: ask('tunnel.unlisten'),
    onEvent: listen('tunnel'), credit: ask('tunnel.credit'), write: ask('tunnel.write'), end: ask('tunnel.end'), close: ask('tunnel.close'),
  },
};
contextBridge.exposeInMainWorld('jrydeskDesk', bridge);
