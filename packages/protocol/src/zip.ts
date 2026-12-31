/**
 * A zip file without compression, written front to back: how a browser that cannot write folders saves one. Sizes and
 * checksums follow each file, so nothing has to be known in advance. Limits of plain zip: 4 GiB and 65535 entries.
 */
export class ZipWriter {
  private readonly entries: { name: Uint8Array; crc: number; size: number; at: number; dir: boolean }[] = [];
  private pos = 0;
  private open: { name: Uint8Array; crc: number; size: number; at: number; dir: boolean } | null = null;

  private readonly out: (part: Uint8Array<ArrayBuffer>) => void;

  constructor(out: (part: Uint8Array<ArrayBuffer>) => void) {
    this.out = out;
  }

  private write(part: Uint8Array<ArrayBuffer>): void {
    this.pos += part.length;
    if (this.pos > 0xffffffff) throw new Error('zip too large');
    this.out(part);
  }

  /** rel uses '/'; a folder gets a trailing one. */
  begin(rel: string, dir = false): void {
    if (this.open || this.entries.length >= 0xffff) throw new Error('zip entry');
    const name = new TextEncoder().encode(dir ? `${rel}/` : rel);
    this.open = { name, crc: 0xffffffff, size: 0, at: this.pos, dir };
    this.write(record(0x04034b50, [[20, 2], [0x0808, 2], [0, 2], [0, 2], [0x21, 2], [0, 4], [0, 4], [0, 4], [name.length, 2], [0, 2]], name));
  }

  data(part: Uint8Array): void {
    if (!this.open) throw new Error('zip entry');
    this.open.crc = crc32(part, this.open.crc);
    this.open.size += part.length;
    this.write(new Uint8Array(part));
  }

  end(): void {
    const e = this.open;
    if (!e) throw new Error('zip entry');
    e.crc = ~e.crc >>> 0;
    this.write(record(0x08074b50, [[e.crc, 4], [e.size, 4], [e.size, 4]]));
    this.entries.push(e);
    this.open = null;
  }

  finish(): void {
    const start = this.pos;
    for (const e of this.entries) {
      this.write(record(0x02014b50, [
        [20, 2], [20, 2], [0x0808, 2], [0, 2], [0, 2], [0x21, 2], [e.crc, 4], [e.size, 4], [e.size, 4], [e.name.length, 2], [0, 2], [0, 2],
        [0, 2], [0, 2], [e.dir ? 0x10 : 0, 4], [e.at, 4],
      ], e.name));
    }
    const n = this.entries.length;
    this.write(record(0x06054b50, [[0, 2], [0, 2], [n, 2], [n, 2], [this.pos - start, 4], [start, 4], [0, 2]]));
  }
}

function record(signature: number, fields: [value: number, bytes: 2 | 4][], tail: Uint8Array = new Uint8Array()): Uint8Array<ArrayBuffer> {
  const length = fields.reduce((n, f) => n + f[1], 4);
  const out = new Uint8Array(length + tail.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, signature, true);
  let at = 4;
  for (const [v, bytes] of fields) {
    if (bytes === 2) view.setUint16(at, v, true);
    else view.setUint32(at, v, true);
    at += bytes;
  }
  out.set(tail, at);
  return out;
}

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(data: Uint8Array, crc: number): number {
  let c = crc;
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]!) & 255]! ^ (c >>> 8);
  return c >>> 0;
}
