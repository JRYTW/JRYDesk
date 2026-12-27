import fs from 'node:fs';
import type { PcClipboard } from './pc-clipboard.ts';

interface Content { text?: string; files?: string[]; image?: string; private?: boolean }

/**
 * Stands in for the clipboard of the PC while a made-up desktop is shown. A test copies something by writing
 * `{text}`, `{files}` or `{image: path of a PNG}` as JSON into `inbox`; everything written here is printed.
 */
export class FakeClipboard implements PcClipboard {
  private seq = 1;
  private text = '';
  private paths: string[] | null = null;
  private png: Uint8Array | null = null;
  private secret = false;

  constructor(private readonly print: (line: string) => void, private readonly inbox: string | null = null) {}

  private set(o: { text?: string; files?: string[]; png?: Uint8Array; secret?: boolean }): void {
    this.seq++;
    [this.text, this.paths, this.png, this.secret] = [o.text ?? '', o.files ?? null, o.png ?? null, o.secret ?? false];
  }

  sequence(): number {
    if (this.inbox && fs.existsSync(this.inbox)) {
      try {
        const c = JSON.parse(fs.readFileSync(this.inbox, 'utf8')) as Content;
        fs.rmSync(this.inbox);
        this.set({
          ...(c.text === undefined ? {} : { text: c.text }), ...(c.files ? { files: c.files } : {}),
          ...(c.image ? { png: fs.readFileSync(c.image) } : {}), secret: c.private === true,
        });
      } catch {
        // Still being written.
      }
    }
    return this.seq;
  }

  isPrivate(): boolean {
    return this.secret;
  }

  async read(): Promise<string> {
    return this.text;
  }

  async write(text: string): Promise<void> {
    this.set({ text });
    this.print(`FAKE_CLIPBOARD ${JSON.stringify(text)}`);
  }

  async files(): Promise<string[] | null> {
    return this.paths;
  }

  async writeFiles(paths: readonly string[]): Promise<void> {
    this.set({ files: [...paths] });
    this.print(`FAKE_CLIPBOARD_FILES ${JSON.stringify(paths)}`);
  }

  async image(): Promise<Uint8Array | null> {
    return this.png;
  }

  async writeImage(png: Uint8Array): Promise<void> {
    this.set({ png });
    this.print(`FAKE_CLIPBOARD_IMAGE ${png.byteLength}`);
  }

  /** What Ctrl+V in a text field gives. */
  get pasted(): string {
    return this.paths ? this.paths.map((p) => `[${p.split('\\').at(-1)}]`).join('') : this.png ? '[圖片]' : this.text;
  }
}
