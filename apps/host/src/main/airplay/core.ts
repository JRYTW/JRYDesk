import { readFileSync } from 'node:fs';

/** What comes from C (native/airplay): the key of a session from UxPlay, sound from FFmpeg. Every session has an instance of its own. */
interface Exports {
  memory: WebAssembly.Memory;
  _initialize?(): void;
  room(size: number): number;
  session_key(): number;
  sound_open(alac: number, extra: number, rate: number, channels: number): number;
  sound_decode(size: number): number;
  sound_out(): number;
}
export type Sound = 'alac' | 'aac' | 'eld';
/** As UxPlay describes them: 44100 Hz, stereo; 352, 1024 and 480 samples each. */
const ABOUT: Record<Sound, Buffer> = {
  alac: Buffer.from('00000024616c616300000000000001600010280a0e0200ff00000000000000000000ac44', 'hex'),
  aac: Buffer.from('1210', 'hex'),
  eld: Buffer.from('f8e85000', 'hex'),
};
export const RATE = 44_100;

const modules = new Map<string, WebAssembly.Module>();
export class Core {
  private readonly x: Exports;
  constructor(file: string) {
    let module = modules.get(file);
    if (!module) modules.set(file, (module = new WebAssembly.Module(new Uint8Array(readFileSync(file)))));
    // It asks for nothing that matters here: a clock, and a way to print.
    const imports: Record<string, Record<string, () => number>> = {};
    for (const i of WebAssembly.Module.imports(module)) (imports[i.module] ??= {})[i.name] = () => 0;
    this.x = new WebAssembly.Instance(module, imports).exports as unknown as Exports;
    this.x._initialize?.();
  }

  private put(...parts: Buffer[]): number {
    const all = Buffer.concat(parts);
    // The memory may have moved.
    const at = this.x.room(all.length);
    new Uint8Array(this.x.memory.buffer).set(all, at);
    return all.length;
  }

  /** `message`: what the phone sent last while it introduced itself (164). `key`: the sealed one (72). */
  sessionKey(message: Buffer, key: Buffer): Buffer {
    this.put(message, key);
    const at = this.x.session_key();
    return Buffer.from(new Uint8Array(this.x.memory.buffer, at, 16));
  }

  open(kind: Sound): boolean {
    return this.x.sound_open(kind === 'alac' ? 1 : 0, this.put(ABOUT[kind]), RATE, 2) === 0;
  }

  /** 16 bit, stereo; empty when there is nothing to hear. */
  decode(packet: Buffer): Int16Array {
    const n = this.x.sound_decode(this.put(packet));
    return n > 0 ? new Int16Array(this.x.memory.buffer.slice(this.x.sound_out(), this.x.sound_out() + n * 4)) : new Int16Array(0);
  }
}
