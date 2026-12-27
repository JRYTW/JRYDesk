import fs from 'node:fs';
import path from 'node:path';
import { MAX_CLIPBOARD_CHARS, MAX_OFFER_ITEMS, type Offer } from '@jrydesk/protocol';
import type { ClipFolders } from './clip-folders.ts';
import { isPng, readCopied, type Copied, type PcClipboard } from './pc-clipboard.ts';

const unix = (s: string) => s.replace(/\r\n?/g, '\n');
/** Has to fit in one message. */
const MAX_OFFER_BYTES = 240_000;

/** The clipboard of this PC for all sessions together: it is read once per change, however many are connected. */
export class ClipboardHub {
  private copied: { sequence: number; what: Promise<Copied | null> } | null = null;
  /** Holds the picture that was copied last. */
  private picture = '';
  /** Holds the files that came from a client and are on the clipboard. */
  private received = '';

  constructor(readonly io: PcClipboard, readonly folders: ClipFolders) {}

  look(sequence: number): Promise<Copied | null> {
    if (this.copied?.sequence === sequence) return this.copied.what;
    const what = readCopied(this.io, MAX_OFFER_ITEMS, async () => {
      const old = this.picture;
      this.picture = await this.folders.make();
      void this.folders.remove(old);
      return this.picture;
    }).then((c) => (c && 'items' in c && Buffer.byteLength(JSON.stringify(offerOf(c))) > MAX_OFFER_BYTES ? { kind: 'too-many' as const } : c));
    this.copied = { sequence, what };
    what.catch(() => (this.copied = null));
    return what;
  }

  /** Puts everything in this folder on the clipboard, and keeps the folder until the next one comes. */
  async put(dir: string, kind: 'image' | 'files'): Promise<string[]> {
    const paths = (await fs.promises.readdir(dir)).map((n) => path.join(dir, n));
    if (paths.length === 0) throw new Error('nothing there');
    if (kind === 'image') {
      const png = await fs.promises.readFile(paths[0]!);
      if (paths.length > 1 || !isPng(png)) throw new Error('not a picture');
      await this.io.writeImage(png);
    } else await this.io.writeFiles(paths);
    const old = this.received;
    this.received = dir;
    if (old !== dir) await this.folders.remove(old);
    return paths;
  }
}

export const offerOf = ({ id, kind, name, size, items }: Extract<Copied, { items: unknown }>): Offer =>
  ({ id, kind, name, size, items: items.map(({ rel, size: s, dir }) => ({ rel, size: s, dir })) });

export interface ClipboardOut {
  text(text: string): void;
  offer(offer: Offer): void;
  /** The offer is no longer on the clipboard. */
  gone(id: string): void;
  tooMany(): void;
}

/** One session's side of it, both ways. What was on the clipboard before it started is never sent. */
export class ClipboardSync {
  private timer: NodeJS.Timeout | null = null;
  private seq = 0;
  /** Last text known to be on both sides; equal text is never sent back. */
  private last: string | null = null;
  /** Files that came from this client: some programs put what they find on the clipboard there once more. */
  private mine = '';
  private offered: Extract<Copied, { items: unknown }> | null = null;
  private busy: Promise<unknown> = Promise.resolve();
  private polling = false;

  /** `rich`: the client knows pictures and files. */
  constructor(private readonly hub: ClipboardHub, private readonly out: ClipboardOut, private readonly rich: boolean, private readonly intervalMs = 700) {}

  start(): void {
    if (this.timer) return;
    this.seq = this.hub.io.sequence();
    this.last = null;
    this.timer = setInterval(() => void this.poll(), this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.withdraw();
  }

  /** File of an item that this client was offered. */
  offer(id: string, index: number): string | null {
    const item = this.offered?.id === id ? this.offered.items[index] : undefined;
    return item && !item.dir ? item.path : null;
  }

  poll(): Promise<void> {
    if (!this.polling) {
      this.polling = true;
      void this.run(() => this.look().finally(() => (this.polling = false)));
    }
    return this.busy.then(() => {});
  }

  private async look(): Promise<void> {
    const { io } = this.hub;
    const seq = io.sequence();
    if (seq === this.seq) return;
    if (io.isPrivate()) {
      this.seq = seq;
      return this.withdraw();
    }
    const what = this.rich ? await this.hub.look(seq) : { kind: 'text' as const, text: await io.read() };
    // Something else, perhaps a secret, was copied meanwhile. The next look tells.
    if (io.sequence() !== seq) return;
    this.seq = seq;
    if (!this.timer) return;
    if (what && 'items' in what) {
      if (this.mine !== '' && this.mine === key(what.items.map((i) => i.path))) return;
      [this.offered, this.last] = [what, null];
      return this.out.offer(offerOf(what));
    }
    this.withdraw();
    if (what?.kind === 'too-many') return this.out.tooMany();
    const text = unix(what?.text ?? '');
    if (text === '' || text === this.last || text.length > MAX_CLIPBOARD_CHARS) return;
    this.last = text;
    this.out.text(text);
  }

  private withdraw(): void {
    const { offered } = this;
    this.offered = null;
    if (offered) this.out.gone(offered.id);
  }

  receive(text: string): Promise<unknown> {
    return this.run(async () => {
      if (!this.timer) return;
      this.last = unix(text);
      await this.hub.io.write(this.last.replace(/\n/g, '\r\n'));
      this.wrote();
    });
  }

  /** Everything the client has put in this folder. False when it is not on the clipboard now. */
  async receiveFiles(dir: string, kind: 'image' | 'files'): Promise<boolean> {
    let ok = false;
    await this.run(async () => {
      if (!this.timer) return;
      const paths = await this.hub.put(dir, kind);
      ok = true;
      [this.mine, this.last] = [key(kind === 'files' ? paths : []), null];
      this.wrote();
    });
    if (!ok) await this.hub.folders.remove(dir);
    return ok;
  }

  private wrote(): void {
    this.seq = this.hub.io.sequence();
    this.withdraw();
  }

  /** Reads and writes are async; in sequence, a poll cannot mistake our own write for the user's. */
  private run(job: () => Promise<void>): Promise<unknown> {
    this.busy = this.busy.then(job).catch(() => {});
    return this.busy;
  }
}

/** Only files directly in the folder of a client count, not what is below them. */
const key = (paths: readonly string[]) => paths.map((p) => p.toLowerCase()).sort().join('|');
