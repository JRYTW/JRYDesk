import { app, Notification } from 'electron';

/** Only the installed program: from the source folder, Electron would put a shortcut of itself into the start menu to be allowed to. */
export function notify(title: string, body: string, silent = false, clicked?: () => void): void {
  if (!app.isPackaged || !Notification.isSupported()) return;
  const n = new Notification({ title, body, silent });
  if (clicked) n.on('click', clicked);
  n.show();
}
