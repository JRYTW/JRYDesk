import { contextBridge, ipcRenderer } from 'electron';
import type { Look } from '@jrydesk/paper';
import type { LookApi, LookInfo } from '../shared/ipc.ts';

export const onLook = (fn: (look: Look) => void) => void ipcRenderer.on('look', (_e, look: Look) => fn(look));

/** Asked for synchronously: the page needs it before its first paint. */
export function exposeLook(): void {
  const api: LookApi = { ...(ipcRenderer.sendSync('look') as LookInfo), onLook };
  contextBridge.exposeInMainWorld('jrydeskLook', api);
}
