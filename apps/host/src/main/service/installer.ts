import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const programFiles = process.env.ProgramW6432 ?? process.env.ProgramFiles ?? 'C:\\Program Files';
const programData = process.env.ProgramData ?? 'C:\\ProgramData';

export const SERVICE_NAME = 'JRYDeskService';
export const PRINTER_NAME = 'JRYDesk 遠端列印';
/** Data of the sign-in host. Only LocalService and SYSTEM can open it. */
export const PRELOGIN_DATA = path.join(programData, 'JRYDesk', 'prelogin');
/**
 * Every document printed on PRINTER_NAME becomes this file. Windows keeps it open until it is complete and renaming fails
 * until then, so take it by renaming it into a work folder on the same drive.
 */
export const PRINT_FILE = path.join(programData, 'JRYDesk', 'print', 'output.pdf');

const PROGRAM = 'jrydesk-native.exe';
/** Whether the service is on this computer; whether it runs and its version tells ServiceLink. */
export const serviceInstalled = (): boolean => existsSync(path.join(programFiles, 'JRYDesk Service', 'app', PROGRAM));
/** The service from the time when the program had another name. Installing the present one removes it. */
export const formerService = (): boolean => existsSync(path.join(programFiles, 'PalmDesk Service', 'app', 'palmdesk-native.exe'));
export const printerInstalled = (): boolean => existsSync(path.dirname(PRINT_FILE));

/**
 * cancelled: the user said no to UAC. busy: another installation is running. source: the folder of the app is not usable.
 * service, printer: this part failed and its changes were undone. failed: the program could not run at all.
 */
export type InstallResult = 'ok' | 'cancelled' | 'busy' | 'source' | 'service' | 'printer' | 'failed';
/** The same numbers as in native/src/roles.h. */
const RESULTS: Record<number, InstallResult> = { 0: 'ok', 2: 'service', 3: 'printer', 4: 'busy', 5: 'source', 1223: 'cancelled' };
/** `step` and `error` (of Windows): where it failed, as listed in docs/ERROR_CODES.md; null when it did not get that far. */
export interface InstallOutcome { result: InstallResult; step: number | null; error: number | null }

/** Takes the exit code apart; see exit_code::detailed. */
export function readExit(code: number): InstallOutcome {
  const result = RESULTS[code >>> 24];
  if (result === 'service' || result === 'printer') return { result, step: (code >>> 16) & 0xff, error: code & 0xffff };
  return { result: RESULTS[code] ?? 'failed', step: null, error: null };
}

/** `exe` is jrydesk-native.exe of the app. It asks for administrator rights itself and remembers who asked. */
const run = (exe: string, args: string[]): Promise<InstallOutcome> =>
  new Promise((resolve) => {
    // Without a number the program did not start at all.
    execFile(exe, args, { windowsHide: true }, (error) => resolve(readExit(!error ? 0 : typeof error.code === 'number' ? error.code : 1)));
  });

/** Also updates an older service. `app`: the folder with JRYDesk.exe, which is copied to Program Files. Takes about half a minute. */
export const installService = (exe: string, app: string) => run(exe, ['install', '--service', '--from', app]);
export const installPrinter = (exe: string) => run(exe, ['install', '--printer']);
export const uninstallService = (exe: string) => run(exe, ['uninstall', '--service']);
export const uninstallPrinter = (exe: string) => run(exe, ['uninstall', '--printer']);
