import type { Source } from '../session/files.ts';
import type { DeskClip, LocalClip } from './bridge.ts';

/** The modifier and the key of a paste: Ctrl+V or Shift+Insert. */
export type PasteKeys = ['Control', 'KeyV'] | ['Shift', 'Insert'];

export interface PasteLinkOptions {
  clip: Pick<DeskClip, 'read'>;
  /** Connected, permitted by the PC, and switched on. */
  allowed(): boolean;
  put(kind: LocalClip['kind'], name: string, sources: Source[]): Promise<boolean | null>;
  /** Presses the keys on the PC. */
  paste(keys: PasteKeys): void;
  /** This much goes over as soon as it is copied, so that it can be pasted there in any way. */
  auto: number;
  /** It is on the other clipboard, but the user has gone on to do something else. */
  arrived(clip: LocalClip): void;
  failed(clip: LocalClip): void;
}

type Key = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey' | 'repeat'>;
const MODIFIER = /^(Control|Shift|Alt|Meta)/;

function pasteKeys(e: Key): PasteKeys | null {
  if (e.altKey || e.metaKey) return null;
  if (e.code === 'KeyV' && e.ctrlKey && !e.shiftKey) return ['Control', 'KeyV'];
  return e.code === 'Insert' && e.shiftKey && !e.ctrlKey ? ['Shift', 'Insert'] : null;
}

/**
 * Pictures and files copied on this PC go to the other one, large ones only when they are pasted there: the keys wait until
 * everything has arrived.
 */
export class PasteLink {
  private readonly o: PasteLinkOptions;
  /** The newest thing copied on either side is a picture or files of this PC, not sent yet. */
  private pending: LocalClip | null = null;
  private keys: PasteKeys | null = null;
  private sending = false;

  constructor(o: PasteLinkOptions) {
    this.o = o;
  }

  /** Something was copied on this PC; null for anything but pictures and files. */
  local(clip: LocalClip | null): void {
    this.pending = clip;
    this.keys = null;
    if (clip && clip.size <= this.o.auto && !this.sending && this.o.allowed()) void this.send(clip, true);
  }
  /** Something was copied on the other PC, and is what a paste there means now. */
  remote(): void {
    this.pending = null;
  }

  /** Before a key goes to the other PC. True when it must not. */
  key(e: Key): boolean {
    const keys = pasteKeys(e);
    if (!keys || !this.pending || !this.o.allowed()) {
      if (!e.repeat && !MODIFIER.test(e.code)) this.keys = null;
      return false;
    }
    if (e.repeat) return true;
    this.keys = keys;
    if (!this.sending) void this.send(this.pending);
    return true;
  }
  /** Clicking elsewhere: pasting now could hit the wrong window. */
  click(): void {
    this.keys = null;
  }

  private async send(clip: LocalClip, quiet = false): Promise<void> {
    this.sending = true;
    const sources = clip.items.map(({ rel, size, dir }, i): Source => ({ rel, size, dir, read: (offset, length) => this.o.clip.read(clip.id, i, offset, length) }));
    const ok = await this.o.put(clip.kind, clip.name, sources);
    this.sending = false;
    const { keys } = this;
    this.keys = null;
    if (ok && this.pending === clip) this.pending = null;
    if (this.pending && this.pending !== clip && (keys || this.pending.size <= this.o.auto)) {
      // Something else was copied, and maybe pasted, meanwhile.
      this.keys = keys;
      return this.send(this.pending, !keys);
    }
    if (!ok) {
      if (ok === false && (!quiet || keys)) this.o.failed(clip);
    } else if (keys) this.o.paste(keys);
    else if (!quiet) this.o.arrived(clip);
  }
}
