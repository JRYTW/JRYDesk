import { t } from '@jrydesk/i18n';
import type { Platform, SessionController } from '../session/controller.ts';
import { recorder, recordingType, type RecordTarget } from '../session/recorder.ts';
import { DiskSink } from '../session/sinks.ts';
import type { FileManager } from '../session/files.ts';
import { offerText } from '../ui/clip.tsx';
import type { DeskBridge, DeskRecord, LanDoor } from './bridge.ts';

/** A computer has the line and the room for more than a phone. What is larger waits until it is asked for. */
export const AUTO_FILES_BYTES = 200 * 1024 * 1024;

/** What the main process does with things that come from the other PC. */
export function deskPlatform(bridge: DeskBridge, session: SessionController, onDoor: (door: LanDoor | null) => void): Platform {
  const { clip, record, tunnel } = bridge;
  return {
    autoClip: AUTO_FILES_BYTES,
    tunnel,
    wakeNearby: () => bridge.wake(),
    badge: () => bridge.badge(),
    openPlan: () => void bridge.openAccount(),
    saveLan: (lan) => void bridge.saveLan(lan).then(onDoor, () => {}),
    ...(recordingType() ? { record: recorder(recordTarget(record, session)) } : {}),
    clipArrived: ({ offer, step, saved }) => {
      const text = offerText(offer);
      if (step === 'there') session.toast(t('遠端電腦複製了{text}', { text }), { key: 'clip', actions: [{ label: t('取回'), run: () => void session.clip.fetch() }] });
      else if (step === 'failed') session.toast(t('無法取回{text}', { text }), { key: 'clip', actions: [{ label: t('重試'), run: () => void session.clip.fetch() }] });
      else if (saved?.job !== undefined) {
        const { job } = saved;
        const put = () =>
          void clip.put(job, offer.kind === 'image' ? 'image' : 'files').catch(() => false).then((ok) => {
            // What came by itself arrives as quietly as a text.
            if (!ok) session.toast(t('{what}已取回，剪貼簿使用中', { what: text.trim() }), { key: 'clip', actions: [{ label: t('再試一次'), run: put }] });
            else if (offer.size > AUTO_FILES_BYTES) session.toast(t('已放到剪貼簿'), { key: 'clip' });
          });
        put();
      }
    },
    printArrived: (offer, { job }) => {
      if (job === undefined) return;
      const run = () =>
        void bridge.print(job).catch(() => false).then((ok) => {
          if (!ok) session.toast(t('無法列印「{name}」', { name: offer.name }), { key: `print ${offer.id}`, stay: true, actions: [{ label: t('再試一次'), run }] });
        });
      run();
    },
  };
}

const recordTarget = (record: DeskRecord, session: SessionController) => async (extension: 'mp4' | 'webm'): Promise<RecordTarget> => {
  const id = await record.begin(extension);
  return {
    write: async (part) => record.write(id, new Uint8Array(await part.arrayBuffer())),
    finish: async () => {
      const name = await record.finish(id);
      session.toast(t('錄影已存成 {name}', { name }), { actions: [{ label: t('開啟資料夾'), run: () => void record.show() }] });
    },
  };
};

export function saveToDisk(files: FileManager, { disk }: DeskBridge): void {
  files.openSink = async (o) => new DiskSink(disk, await disk.begin(o));
}
