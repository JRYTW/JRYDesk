import { contextBridge, ipcRenderer } from 'electron';
import type { IndicatorApi, IndicatorInfo } from '../shared/ipc.ts';
import { exposeLook } from './look.ts';

const api: IndicatorApi = {
  info: () => ipcRenderer.invoke('indicator:info'),
  onInfo: (fn) => {
    ipcRenderer.on('indicator:info', (_e, info: IndicatorInfo) => fn(info));
  },
  clearDrawing: () => ipcRenderer.send('indicator:clearDrawing'),
  disconnect: (session) => ipcRenderer.send('indicator:disconnect', session),
};
exposeLook();
contextBridge.exposeInMainWorld('indicator', api);
