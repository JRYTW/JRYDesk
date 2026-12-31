import { randomToken, type ControlFromClient, type Offer } from '@jrydesk/protocol';
import type { FileManager, Source } from './files.ts';
import type { Saved } from './sinks.ts';

export interface ClipState {
  /** What the PC has on its clipboard, when that is not text. */
  offer: {
    offer: Offer;
    /** ready: it is here, and `saved` says where. */
    step: 'there' | 'coming' | 'ready' | 'failed';
    transfer?: number;
    saved?: Saved;
  } | null;
  /** On its way to the clipboard of the PC. */
  sending: { name: string; transfer: number } | null;
}
export const NO_CLIP: ClipState = { offer: null, sending: null };

export interface ClipLinkOptions {
  files: FileManager;
  send(msg: ControlFromClient): boolean;
  changed(state: ClipState): void;
  /** Pictures and files up to so many bytes come without asking; 0: none do. */
  auto(): number;
  /** Something new was copied on the PC; `step` is `there` when the user has to ask for it. */
  arrived(offer: NonNullable<ClipState['offer']>): void;
  /** A printed document is here. */
  printed(offer: Offer, saved: Saved): void;
  printGone(id: string): void;
}

const DONE_MS = 20_000;
/** Printed documents come without asking, too. */
export const MAX_PRINT_BYTES = 200 * 1024 * 1024;

/** Pictures and files between the clipboards, and documents that were printed on the PC. */
export class ClipLink {
  state: ClipState = NO_CLIP;
  private readonly o: ClipLinkOptions;
  private waiting: { id: string; answer(ok: boolean): void } | null = null;
  /** The PC offers a document again when the link comes back; one of them is enough. */
  private readonly prints = new Set<string>();

  constructor(o: ClipLinkOptions) {
    this.o = o;
  }

  // ----------------------------------------------------------- from the PC

  onOffer(offer: Offer): void {
    if (offer.kind === 'print') return void this.print(offer);
    this.dropOffer();
    this.patch({ offer: { offer, step: 'there' } });
    const auto = this.o.auto();
    if (auto > 0 && offer.size <= auto) void this.fetch(auto);
    else this.o.arrived(this.state.offer!);
  }

  onGone(id: string): void {
    this.o.printGone(id);
    const { offer } = this.state;
    // What is here already can still be used.
    if (offer?.offer.id === id && offer.step !== 'ready') this.dropOffer();
  }

  /** Something else is on the clipboard of the PC now, so there is nothing left to fetch. */
  dropOffer(): void {
    const { offer } = this.state;
    if (!offer) return;
    this.patch({ offer: null });
    if (offer.transfer !== undefined) this.o.files.cancel(offer.transfer);
  }

  async fetch(limit?: number): Promise<void> {
    const now = this.state.offer;
    if (!now || now.step === 'coming' || now.step === 'ready') return;
    const { offer } = now;
    const mine = () => this.state.offer?.offer.id === offer.id;
    const { id, done } = this.o.files.fetchOffer(offer, 'clip', limit);
    this.patch({ offer: { offer, step: 'coming', transfer: id } });
    const saved = await done;
    if (!mine()) return;
    this.patch({ offer: saved ? { offer, step: 'ready', saved } : { offer, step: 'failed' } });
    this.o.arrived(this.state.offer!);
  }

  private async print(offer: Offer): Promise<void> {
    if (this.prints.has(offer.id)) return;
    this.prints.add(offer.id);
    const saved = await this.o.files.fetchOffer(offer, 'print', MAX_PRINT_BYTES).done;
    if (saved) this.o.printed(offer, saved);
    else this.prints.delete(offer.id);
  }

  // ------------------------------------------------------------- to the PC

  /** True once it is on the clipboard of the PC, null when it was cancelled. A second call takes the place of the first. */
  async put(kind: 'image' | 'files', name: string, sources: Source[]): Promise<boolean | null> {
    this.cancel();
    const id = randomToken(12);
    const { id: transfer, done } = this.o.files.uploadClip(id, name, sources);
    this.patch({ sending: { name, transfer } });
    const mine = () => this.state.sending?.transfer === transfer;
    const sent = (await done) !== null;
    const ok = sent && mine() && (await this.commit(id, kind));
    if (!mine()) return null;
    this.patch({ sending: null });
    return ok;
  }

  private commit(id: string, kind: 'image' | 'files'): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), DONE_MS);
      this.waiting = {
        id,
        answer: (ok) => {
          clearTimeout(timer);
          resolve(ok);
        },
      };
      if (!this.o.send({ t: 'clip-set', id, kind })) this.waiting.answer(false);
    });
  }

  onDone(id: string, ok: boolean): void {
    if (this.waiting?.id === id) this.waiting.answer(ok);
  }

  cancel(): void {
    const { sending } = this.state;
    if (!sending) return;
    this.patch({ sending: null });
    this.waiting?.answer(false);
    this.o.files.cancel(sending.transfer);
  }

  /** The link is gone, and with it the clipboard as it was. */
  reset(): void {
    this.cancel();
    this.dropOffer();
  }

  private patch(p: Partial<ClipState>): void {
    this.state = { ...this.state, ...p };
    this.o.changed(this.state);
  }
}
