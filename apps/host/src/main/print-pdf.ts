import { BrowserWindow, type WebContentsPrintOptions } from 'electron';
import { t } from '@jrydesk/i18n';
import { asset, PREFS, PRINT_PARTITION } from './windows.ts';

const LOAD_MS = 20_000;

/** The viewer builds itself out of frames; the innermost one holds the pages. */
function shown(w: BrowserWindow): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the document was not shown')), LOAD_MS);
    w.webContents.on('did-frame-finish-load', () => {
      if (w.webContents.mainFrame.framesInSubtree.length < 3) return;
      clearTimeout(timer);
      resolve();
    });
    w.once('closed', () => {
      clearTimeout(timer);
      reject(new Error('closed'));
    });
  });
}

/** Shows a document from another computer and the print dialog of Windows. False when Windows could not print it. */
export async function printPdf(file: string, options: WebContentsPrintOptions = {}): Promise<boolean> {
  const w = new BrowserWindow({
    width: 900, height: 700, show: !options.silent, title: t('列印'), icon: asset('icon.ico'), autoHideMenuBar: true,
    webPreferences: { ...PREFS, partition: PRINT_PARTITION, plugins: true },
  });
  w.removeMenu();
  try {
    const ready = shown(w);
    await Promise.all([w.loadFile(file), ready]);
    return await new Promise((resolve) => w.webContents.print(options, (ok, why) => resolve(ok || /cancel/i.test(why))));
  } catch {
    // Closing the window is a way to say no.
    return w.isDestroyed();
  } finally {
    if (!w.isDestroyed()) w.destroy();
  }
}
