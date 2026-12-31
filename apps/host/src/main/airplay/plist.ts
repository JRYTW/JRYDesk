/** Binary property lists, as far as AirPlay needs them. */
export type Plist = string | number | bigint | boolean | Buffer | Real | Plist[] | { [key: string]: Plist };
/** A number that has to be written with a decimal point. */
export class Real {
  constructor(readonly value: number) {}
}

const MAGIC = 'bplist00';
const uint = (b: Buffer, at: number, n: number): bigint => {
  let v = 0n;
  for (let i = 0; i < n; i++) v = (v << 8n) | BigInt(b[at + i]!);
  return v;
};
const plain = (v: bigint): number | bigint => (v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v);

/** null: nonsense. */
export function readPlist(b: Buffer): Plist | null {
  try {
    if (b.length < 40 || b.toString('latin1', 0, 8) !== MAGIC) return null;
    const tail = b.length - 32;
    const [offset, ref] = [b[tail + 6]!, b[tail + 7]!];
    const count = Number(uint(b, tail + 8, 8));
    const table = Number(uint(b, tail + 24, 8));
    if (offset < 1 || offset > 8 || ref < 1 || ref > 8 || count > 10_000 || table + count * offset > tail) return null;
    let left = 20_000;
    const at = (index: bigint, depth: number): Plist => {
      if (index >= BigInt(count) || depth > 16 || --left < 0) throw new Error('plist');
      let p = Number(uint(b, table + Number(index) * offset, offset));
      if (p < 8 || p >= table) throw new Error('plist');
      const kind = b[p]! >> 4;
      let n = b[p]! & 15;
      p++;
      if (kind === 0) return n === 9;
      if (kind === 1) return plain(BigInt.asUintN(64, uint(b, p, 1 << n)));
      if (kind === 2) return n === 2 ? b.readFloatBE(p) : b.readDoubleBE(p);
      if (kind === 3) return b.readDoubleBE(p);
      if (n === 15 && kind !== 8) {
        const size = 1 << (b[p]! & 15);
        n = Number(uint(b, p + 1, size));
        p += 1 + size;
      }
      const width = kind === 6 ? 2 : kind === 10 ? ref : kind === 13 ? ref * 2 : 1;
      if (p + n * width > table) throw new Error('plist');
      if (kind === 4) return Buffer.from(b.subarray(p, p + n));
      if (kind === 5) return b.toString('latin1', p, p + n);
      if (kind === 6) return Buffer.from(b.subarray(p, p + n * 2)).swap16().toString('utf16le');
      if (kind === 10) return Array.from({ length: n }, (_, i) => at(uint(b, p + i * ref, ref), depth + 1));
      if (kind === 13) return Object.fromEntries(Array.from({ length: n }, (_, i) => [String(at(uint(b, p + i * ref, ref), depth + 1)), at(uint(b, p + (n + i) * ref, ref), depth + 1)]));
      throw new Error('plist');
    };
    return at(uint(b, tail + 16, 8), 0);
  } catch {
    return null;
  }
}

export function writePlist(root: Plist): Buffer {
  const objects: Buffer[] = [];
  const be = (v: bigint | number, n: number) => {
    const out = Buffer.alloc(n);
    let x = BigInt(v);
    for (let i = n - 1; i >= 0; i--, x >>= 8n) out[i] = Number(x & 255n);
    return out;
  };
  const int = (v: bigint | number) => {
    const x = BigInt(v);
    const n = x < 256n ? 0 : x < 65536n ? 1 : x < 4294967296n ? 2 : 3;
    return Buffer.concat([Buffer.from([0x10 | n]), be(x, 1 << n)]);
  };
  const head = (kind: number, n: number) => (n < 15 ? Buffer.from([(kind << 4) | n]) : Buffer.concat([Buffer.from([(kind << 4) | 15]), int(n)]));
  const put = (v: Plist): number => {
    const index = objects.push(Buffer.alloc(0)) - 1;
    const refs = (list: Plist[]) => Buffer.concat(list.map((x) => be(put(x), 2)));
    objects[index] =
      typeof v === 'boolean' ? Buffer.from([v ? 9 : 8])
      : typeof v === 'number' || typeof v === 'bigint' ? int(v)
      : typeof v === 'string' ? (/^[\x00-\x7f]*$/.test(v) ? Buffer.concat([head(5, v.length), Buffer.from(v, 'latin1')]) : Buffer.concat([head(6, v.length), Buffer.from(v, 'utf16le').swap16()]))
      : v instanceof Real ? (() => { const b = Buffer.alloc(9); b[0] = 0x23; b.writeDoubleBE(v.value, 1); return b; })()
      : Buffer.isBuffer(v) ? Buffer.concat([head(4, v.length), v])
      : Array.isArray(v) ? Buffer.concat([head(10, v.length), refs(v)])
      : Buffer.concat([head(13, Object.keys(v).length), refs(Object.keys(v)), refs(Object.values(v))]);
    return index;
  };
  put(root);
  let at = 8;
  const table = objects.map((o) => {
    const b = be(at, 4);
    at += o.length;
    return b;
  });
  return Buffer.concat([Buffer.from(MAGIC, 'latin1'), ...objects, ...table, Buffer.from([0, 0, 0, 0, 0, 0, 4, 2]), be(objects.length, 8), be(0, 8), be(at, 8)]);
}
