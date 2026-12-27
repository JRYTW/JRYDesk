import { ipcMain, screen, type BrowserWindow } from 'electron';
import type { InkCommand } from '../shared/ipc.ts';
import type { Surface } from './whiteboard.ts';
import { createDrawWindow } from './windows.ts';

interface Sheet { window: BrowserWindow; ready: boolean; waiting: InkCommand[] }

/** One transparent window above everything for each display that is drawn on. It is part of what is captured. */
export class DrawWindows implements Surface {
  private readonly sheets = new Map<string, Sheet>();

  constructor() {
    ipcMain.on('draw:ready', (e) => {
      const sheet = [...this.sheets.values()].find((s) => !s.window.isDestroyed() && s.window.webContents === e.sender);
      if (!sheet) return;
      sheet.ready = true;
      for (const c of sheet.waiting.splice(0)) sheet.window.webContents.send('draw:ink', c);
    });
    screen.on('display-metrics-changed', () => this.place());
  }

  send(display: string, c: InkCommand): void {
    let sheet = this.sheets.get(display);
    if (!sheet) {
      const d = screen.getAllDisplays().find((x) => String(x.id) === display);
      if (!d) return;
      const window = createDrawWindow(d.bounds);
      this.sheets.set(display, (sheet = { window, ready: false, waiting: [] }));
      window.on('closed', () => this.sheets.get(display)?.window === window && this.sheets.delete(display));
      window.webContents.on('render-process-gone', () => window.destroy());
    }
    if (sheet.ready) sheet.window.webContents.send('draw:ink', c);
    else sheet.waiting.push(c);
  }

  close(display: string): void {
    const sheet = this.sheets.get(display);
    this.sheets.delete(display);
    if (sheet && !sheet.window.isDestroyed()) sheet.window.destroy();
  }

  private place(): void {
    for (const d of screen.getAllDisplays()) this.sheets.get(String(d.id))?.window.setBounds(d.bounds);
  }
}
