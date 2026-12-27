import { contextBridge, ipcRenderer } from 'electron';
import { MAIN_INVOKE, type AppState } from '../shared/ipc.ts';
import { exposeLook } from './look.ts';

const api: Record<string, unknown> = {
  onState: (fn: (s: AppState) => void) => {
    ipcRenderer.on('main:state', (_e, s: AppState) => fn(s));
  },
  onGoto: (fn: (where: 'account') => void) => {
    ipcRenderer.on('main:goto', (_e, where: 'account') => fn(where));
  },
};
for (const name of MAIN_INVOKE) api[name] = (...args: unknown[]) => ipcRenderer.invoke(`main:${name}`, ...args);
exposeLook();
contextBridge.exposeInMainWorld('jrydesk', api);
