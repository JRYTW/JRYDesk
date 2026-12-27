import { contextBridge, ipcRenderer } from 'electron';
import type { RtcApi, RtcCommand } from '../shared/ipc.ts';

const api: RtcApi = {
  onCommand: (fn) => {
    ipcRenderer.on('rtc:command', (_e, c: RtcCommand) => fn(c));
  },
  pick: (display) => ipcRenderer.invoke('rtc:pick', display),
  emit: (e) => ipcRenderer.send('rtc:event', e),
};
contextBridge.exposeInMainWorld('rtc', api);
