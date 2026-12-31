/**
 * An H.264 stream may leave open whether pictures come in another order than they are shown. Then a decoder holds some back,
 * and of a screen that stands still the last change would never be seen. An iPhone sends them in order; this writes it down.
 * Returns the parameters unchanged if they say so already, or cannot be read.
 */
export function inOrder(sps: Buffer): Buffer {
  try {
    let bits = '';
    for (let i = 1, zeros = 0; i < sps.length; i++) {
      const v = sps[i]!;
      if (zeros >= 2 && v === 3) {
        zeros = 0;
        continue;
      }
      zeros = v === 0 ? zeros + 1 : 0;
      bits += v.toString(2).padStart(8, '0');
    }
    let at = 0;
    const u = (n: number) => {
      if (at + n > bits.length) throw new Error('sps');
      return parseInt(bits.slice(at, (at += n)) || '0', 2);
    };
    const ue = () => {
      let n = 0;
      while (u(1) === 0) if (++n > 31) throw new Error('sps');
      return 2 ** n - 1 + (n ? u(n) : 0);
    };
    const profile = u(8);
    u(16);
    ue();
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
      const chroma = ue();
      if (chroma === 3) u(1);
      ue();
      ue();
      u(1);
      if (u(1)) {
        for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
          if (!u(1)) continue;
          for (let j = 0, last = 8, next = 8; j < (i < 6 ? 16 : 64); j++) {
            if (next) {
              const k = ue();
              next = (last + (k % 2 ? (k + 1) / 2 : -k / 2) + 256) % 256;
            }
            last = next || last;
          }
        }
      }
    }
    ue();
    const order = ue();
    if (order === 0) ue();
    else if (order === 1) {
      u(1);
      ue();
      ue();
      for (let n = ue(); n > 0; n--) ue();
    }
    const refs = ue();
    u(1);
    ue();
    ue();
    if (!u(1)) u(1);
    u(1);
    if (u(1)) for (let i = 0; i < 4; i++) ue();
    let head: string;
    if (!u(1)) head = `${bits.slice(0, at - 1)}1${'0'.repeat(8)}`;
    else {
      if (u(1) && u(8) === 255) u(32);
      if (u(1)) u(1);
      if (u(1)) {
        u(4);
        if (u(1)) u(24);
      }
      if (u(1)) {
        ue();
        ue();
      }
      if (u(1)) {
        u(32);
        u(32);
        u(1);
      }
      const hrd = () => {
        if (!u(1)) return false;
        const n = ue() + 1;
        u(8);
        for (let i = 0; i < n; i++) {
          ue();
          ue();
          u(1);
        }
        u(20);
        return true;
      };
      const [a, b] = [hrd(), hrd()];
      if (a || b) u(1);
      u(1);
      const start = at;
      if (u(1)) {
        u(1);
        for (let i = 0; i < 4; i++) ue();
        if (ue() === 0) return sps;
      }
      head = bits.slice(0, start);
    }
    const code = (v: number) => {
      const s = (v + 1).toString(2);
      return '0'.repeat(s.length - 1) + s;
    };
    let out = `${head}11${[2, 1, 16, 16, 0, Math.max(refs, 1)].map(code).join('')}1`;
    out = out.padEnd(Math.ceil(out.length / 8) * 8, '0');
    const bytes = [sps[0]!];
    for (let i = 0, zeros = 0; i < out.length; i += 8) {
      const v = parseInt(out.slice(i, i + 8), 2);
      if (zeros >= 2 && v <= 3) {
        bytes.push(3);
        zeros = 0;
      }
      bytes.push(v);
      zeros = v === 0 ? zeros + 1 : 0;
    }
    return Buffer.from(bytes);
  } catch {
    return sps;
  }
}
