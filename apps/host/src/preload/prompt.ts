import { contextBridge, ipcRenderer } from 'electron';
import type { PromptApi } from '../shared/ipc.ts';
import { exposeLook } from './look.ts';

const api: PromptApi = {
  info: () => ipcRenderer.invoke('prompt:info'),
  answer: (role) => ipcRenderer.send('prompt:answer', role),
};
exposeLook();
contextBridge.exposeInMainWorld('prompt_', api);
