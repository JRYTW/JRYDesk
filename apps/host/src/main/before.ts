import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** The name of this program until version 4.0. */
const BEFORE = 'PalmDesk';
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_NAME = 'app.palmdesk.host';

const locked = (file: string): boolean => {
  try {
    fs.closeSync(fs.openSync(file, 'r+'));
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ENOENT';
  }
};

/**
 * Takes over the data of the program under its former name, before anything reads the folder.
 * busy: that program is still running, and both would answer for the same ID.
 */
export function takeOver(userData: string): 'nothing' | 'moved' | 'busy' {
  const old = path.join(path.dirname(userData), BEFORE);
  if (fs.existsSync(path.join(userData, 'settings.json')) || !fs.existsSync(path.join(old, 'settings.json'))) return 'nothing';
  if (locked(path.join(old, 'lockfile'))) return 'busy';
  try {
    fs.rmdirSync(userData);
  } catch {
    // It does not exist, or there is something in it already.
  }
  try {
    fs.renameSync(old, userData);
  } catch {
    // settings.json goes last: without it the next start tries again.
    fs.cpSync(old, userData, { recursive: true, force: true, filter: (from) => !/cache|[\\/](lockfile|settings\.json)$/i.test(path.relative(old, from)) });
    fs.copyFileSync(path.join(old, 'settings.json'), path.join(userData, 'settings.json'));
  }
  return 'moved';
}

/** Whether Windows still starts the program under its former name; `clear` ends that. */
export function startedWithWindows(): boolean {
  try {
    execFileSync('reg.exe', ['query', RUN_KEY, '/v', RUN_NAME], { windowsHide: true, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
export const FORMER_LOGIN_ITEM = { openAtLogin: false, name: RUN_NAME };
