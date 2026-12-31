import { desktopCapturer, session, type BrowserWindow, type DesktopCapturerSource } from 'electron';
import type { ChannelName, RtcCommand, RtcEvent } from '../shared/ipc.ts';
import type { Picture } from './service/protocol.ts';
import { createRtcWindow, PageIpc, RTC_PARTITION } from './windows.ts';

/** Data handed to the renderer but not yet accepted by the data channel. */
const WINDOW_BYTES = 1024 * 1024;

/** What one session has under way in a channel. Each has its own, so a slow viewer only holds up itself, and a download no tunnel. */
class Flow {
  private bytes = 0;
  private readonly inflight = new Map<number, number>();
  private blocked: (() => void)[] = [];
  over = false;

  full(bytes: number): boolean {
    return !this.over && this.bytes > 0 && this.bytes + bytes > WINDOW_BYTES;
  }

  change(): Promise<void> {
    return new Promise((r) => this.blocked.push(r));
  }

  sent(seq: number, bytes: number): void {
    this.bytes += bytes;
    this.inflight.set(seq, bytes);
  }

  ack(seq: number): void {
    const bytes = this.inflight.get(seq);
    if (bytes === undefined) return;
    this.inflight.delete(seq);
    this.bytes -= bytes;
    this.wake();
  }

  end(): void {
    this.over = true;
    this.wake();
  }

  private wake(): void {
    for (const r of this.blocked.splice(0)) r();
  }
}
type Flows = Record<'file' | 'tunnel', Flow>;

/** Main-process side of the hidden WebRTC window, with flow control for everything we send. */
export class RtcBridge {
  onEvent: (e: RtcEvent) => void = () => {};
  /** Which display the next capture request gets. The window asks for one capture at a time. */
  private picked = '';
  private window: BrowserWindow | null = null;
  private ready = false;
  private queue: RtcCommand[] = [];
  private readonly ipc = new PageIpc('rtc', () => this.window);
  private sources: Promise<DesktopCapturerSource[]> = Promise.resolve([]);
  private seq = 0;
  private readonly flows = new Map<string, Flows>();
  /** Pictures of the system service that the window has not taken yet. */
  private readonly pictures = new Map<number, () => void>();

  /** `capture`: false where there is no desktop of a user. */
  init(capture = true): void {
    session.fromPartition(RTC_PARTITION).setDisplayMediaRequestHandler((request, cb) => {
      void this.source().then((video) =>
        cb(video ? { video, ...(request.audioRequested ? { audio: 'loopback' as const } : {}) } : null),
      );
    });
    if (capture) this.refreshSources();
    this.ipc.handle('pick', (display) => void (this.picked = String(display)));
    this.ipc.on('event', (e) => {
      const ev = e as RtcEvent;
      if (ev.e === 'ready') {
        this.ready = true;
        for (const c of this.queue.splice(0)) this.ipc.send('command', c);
      } else if (ev.e === 'sent') this.ack(ev.session, ev.seq);
      else if (ev.e === 'pictured') this.pictured(ev.screen);
      else this.onEvent(ev);
    });
    this.open();
  }

  /** Listing screens is slow, so it happens ahead of time and after every change of monitors. */
  refreshSources(): void {
    this.sources = desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).catch(() => []);
  }

  private async source(): Promise<Pick<DesktopCapturerSource, 'id' | 'name'> | null> {
    const pick = async () => {
      const all = await this.sources;
      return all.find((x) => x.display_id === this.picked) ?? (all.length === 1 ? all[0] : undefined);
    };
    let s = await pick();
    if (!s) {
      this.refreshSources();
      s = await pick();
    }
    return s ? { id: s.id, name: s.name } : null;
  }

  private open(): void {
    this.ready = false;
    const w = createRtcWindow();
    this.window = w;
    w.webContents.on('render-process-gone', () => {
      if (this.window !== w) return;
      for (const id of [...this.flows.keys()]) this.end(id);
      for (const screen of [...this.pictures.keys()]) this.pictured(screen);
      this.onEvent({ e: 'failed', session: '*', message: 'renderer gone' });
      w.destroy();
      this.open();
    });
  }

  start(c: Extract<RtcCommand, { c: 'start' }>): void {
    this.flows.set(c.session, { file: new Flow(), tunnel: new Flow() });
    this.command(c);
  }

  command(c: RtcCommand): void {
    if (this.ready) this.ipc.send('command', c);
    else this.queue.push(c);
  }

  /** `done` asks for the next one, so a busy window gets fewer. */
  picture({ screen, width, height, data }: Picture, done: () => void): void {
    this.pictures.set(screen, done);
    this.command({ c: 'picture', screen, width, height, data });
  }

  private pictured(screen: number): void {
    const done = this.pictures.get(screen);
    this.pictures.delete(screen);
    done?.();
  }

  async send(id: string, channel: ChannelName, data: string | Uint8Array): Promise<void> {
    const flows = this.flows.get(id);
    if (!flows) return;
    // Only bulk data waits; control messages must not queue up behind a download.
    const flow = channel === 'file' || channel === 'tunnel' ? flows[channel] : null;
    while (flow?.full(data.length)) await flow.change();
    if (flow?.over) return;
    const seq = ++this.seq;
    flow?.sent(seq, data.length);
    this.command({ c: 'send', session: id, channel, data, seq });
  }

  private ack(id: string, seq: number): void {
    const flows = this.flows.get(id);
    flows?.file.ack(seq);
    flows?.tunnel.ack(seq);
  }

  /** Nothing of this session will be acknowledged any more. */
  private end(id: string): void {
    const flows = this.flows.get(id);
    this.flows.delete(id);
    flows?.file.end();
    flows?.tunnel.end();
  }

  stop(id: string): void {
    this.command({ c: 'stop', session: id });
    this.end(id);
  }

  destroy(): void {
    for (const id of [...this.flows.keys()]) this.end(id);
    const w = this.window;
    this.window = null;
    if (w && !w.isDestroyed()) w.destroy();
  }
}
