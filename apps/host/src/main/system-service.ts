import path from 'node:path';
import { app } from 'electron';
import { t } from '@jrydesk/i18n';
import type { ServiceView } from '../shared/ipc.ts';
import { env } from './env.ts';
import {
  formerService, installPrinter, installService, printerInstalled, serviceInstalled, uninstallPrinter, uninstallService, type InstallOutcome,
} from './service/installer.ts';
import type { ServiceLink } from './service/service-link.ts';
import { isNewer } from './update-core.ts';

export const nativeExe = (): string =>
  app.isPackaged ? path.join(process.resourcesPath, 'native', 'jrydesk-native.exe') : path.join(app.getAppPath(), 'native', 'bin', 'jrydesk-native.exe');

/** One sentence for the settings; null when it worked. */
export function problemText({ result, step, error }: InstallOutcome, removing = false): string | null {
  switch (result) {
    case 'ok': return null;
    case 'cancelled': return t('已取消');
    case 'busy': return t('另一個安裝正在進行（PD-831）');
    case 'source': return t('請重新安裝 JRYDesk（PD-832）');
    case 'failed': return t('安裝程式無法執行（PD-835）');
    default: {
      const code = [result === 'service' ? 'PD-833' : 'PD-834', step, error].filter((x) => x !== null).join('-');
      return removing ? t('移除失敗（{code}）', { code }) : t('安裝失敗（{code}）', { code });
    }
  }
}

type Job = 'service' | 'printer';

/** What the settings can change about the system: always through UAC, never from the portable build. */
export class SystemSetup {
  private busy: Job | null = null;
  private problem: { of: Job; text: string } | null = null;

  constructor(private readonly link: ServiceLink, private readonly d: { changed(): void; autostart(): void }) {}

  private get available(): boolean {
    return (app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE) || env.servicePipe !== null;
  }

  view(): ServiceView {
    const { link, busy, problem } = this;
    const version = link.state?.version ?? null;
    const real = app.isPackaged;
    const former = real && formerService();
    return {
      available: this.available,
      service: real ? serviceInstalled() || former : version !== null,
      printer: real && printerInstalled(),
      running: version !== null,
      outdated: former || version !== null && isNewer(app.getVersion(), version),
      busy, problem,
    };
  }

  /** Also updates an older one. */
  enable(): Promise<void> {
    return this.run('service', async () => {
      const r = await installService(nativeExe(), path.dirname(process.execPath));
      // Otherwise the computer would be reachable before signing in and not afterwards.
      if (r.result === 'ok') this.d.autostart();
      return r;
    });
  }

  disable(): Promise<void> {
    return this.run('service', () => uninstallService(nativeExe()), true);
  }

  addPrinter(): Promise<void> {
    return this.run('printer', () => installPrinter(nativeExe()));
  }

  removePrinter(): Promise<void> {
    return this.run('printer', () => uninstallPrinter(nativeExe()), true);
  }

  private async run(of: Job, action: () => Promise<InstallOutcome>, removing = false): Promise<void> {
    // A development build has nothing that could be copied to Program Files.
    if (this.busy || !app.isPackaged || !this.available) return;
    this.busy = of;
    this.problem = null;
    this.d.changed();
    const r = await action().catch((): InstallOutcome => ({ result: 'failed', step: null, error: null }));
    const text = problemText(r, removing);
    if (text) console.error('system service:', removing ? 'remove' : 'install', of, r.result, r.step ?? '', r.error ?? '');
    this.busy = null;
    this.problem = text === null ? null : { of, text };
    this.d.changed();
  }
}
