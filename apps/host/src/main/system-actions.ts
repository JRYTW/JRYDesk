import type { SystemAction } from '@jrydesk/protocol';

export interface Command { file: string; args: readonly string[] }

const sys32 = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32`;

/**
 * Fixed commands, run with execFile and no shell; the remote side only ever picks a key.
 * Restart and shutdown are not forced, so a program with unsaved work can still stop them.
 * SetSuspendState through .NET really sleeps; the well-known rundll32 call hibernates instead.
 */
export const SYSTEM_COMMANDS: Record<Exclude<SystemAction, 'sas'>, Command> = {
  lock: { file: `${sys32}\\rundll32.exe`, args: ['user32.dll,LockWorkStation'] },
  sleep: {
    file: `${sys32}\\WindowsPowerShell\\v1.0\\powershell.exe`,
    args: [
      '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
      "Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)",
    ],
  },
  restart: { file: `${sys32}\\shutdown.exe`, args: ['/r', '/t', '0'] },
  shutdown: { file: `${sys32}\\shutdown.exe`, args: ['/s', '/t', '0'] },
};
