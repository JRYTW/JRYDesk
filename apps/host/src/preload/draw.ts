import { contextBridge, ipcRenderer } from 'electron';
import type { DrawApi, InkCommand } from '../shared/ipc.ts';
import { exposeLook } from './look.ts';

const api: DrawApi = {
  onInk: (fn) => {
    ipcRenderer.on('draw:ink', (_e, c: InkCommand) => fn(c));
  },
  ready: () => ipcRenderer.send('draw:ready'),
};
exposeLook();
contextBridge.exposeInMainWorld('draw', api);
