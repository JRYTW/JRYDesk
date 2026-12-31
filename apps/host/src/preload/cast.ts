import { contextBridge, ipcRenderer } from 'electron';
import type { CastApi } from '../shared/ipc.ts';
import { exposeLook } from './look.ts';

const on = <T>(name: string) => (fn: (v: T) => void) => void ipcRenderer.on(`cast:${name}`, (_e, v: T) => fn(v));
const api: CastApi = {
  ready: () => ipcRenderer.send('cast:ready'),
  shown: (count) => ipcRenderer.send('cast:shown', count),
  key: () => ipcRenderer.send('cast:key'),
  size: (width, height) => ipcRenderer.send('cast:size', width, height),
  full: (on) => ipcRenderer.send('cast:full', on),
  top: (on) => ipcRenderer.send('cast:top', on),
  stop: () => ipcRenderer.send('cast:stop'),
  onConfig: on('config'),
  onVideo: on('video'),
  onSound: on('sound'),
};
exposeLook();
contextBridge.exposeInMainWorld('cast', api);
