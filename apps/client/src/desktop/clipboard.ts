import { MAX_CLIPBOARD_CHARS } from '@jrydesk/protocol';

const unix = (s: string) => s.replace(/\r\n?/g, '\n');

export interface ClipboardLinkOptions {
  /** False when the text could not be sent. */
  send(text: string): boolean;
  write(text: string): void;
  /** Connected, permitted by the PC, and switched on. */
  allowed(): boolean;
  tooLong?(): void;
}

/**
 * Keeps the clipboards of two PCs equal. `shared` is the text known to be on both; whatever equals it came from
 * the other side, or is there already, and is never sent back.
 */
export class ClipboardLink {
  private shared: string | null = null;
  /** Copied here while nothing could be sent. */
  private waiting: string | null = null;
  private readonly o: ClipboardLinkOptions;

  constructor(o: ClipboardLinkOptions) {
    this.o = o;
  }

  /** The clipboard of this PC changed. */
  local(raw: string): void {
    const text = unix(raw);
    if (!text || text === this.shared) {
      this.waiting = null;
      return;
    }
    if (text.length > MAX_CLIPBOARD_CHARS) {
      // Half a text is worse than none.
      this.waiting = null;
      if (this.o.allowed()) this.o.tooLong?.();
      return;
    }
    this.waiting = text;
    this.flush();
  }

  /** This is on the clipboard already, and nobody asked for it to be sent. */
  skip(raw: string): void {
    this.shared = unix(raw) || this.shared;
  }

  /** The clipboard of the other PC changed. */
  remote(raw: string): void {
    const text = unix(raw);
    if (!text || !this.o.allowed() || text === this.shared) return;
    this.shared = text;
    this.waiting = null;
    this.o.write(text);
  }

  /** Call when a connection is up or permission has been given. */
  flush(): void {
    if (this.waiting === null || !this.o.allowed()) return;
    const text = this.waiting;
    if (!this.o.send(text)) return;
    this.shared = text;
    this.waiting = null;
  }

  /** A new session may be with a PC whose clipboard has changed meanwhile. */
  forget(): void {
    this.shared = null;
  }
}
