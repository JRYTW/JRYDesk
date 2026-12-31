/**
 * Best first. High profile is what every graphics card encodes and every Chromium decodes, and is sharper than Baseline at the
 * same bitrate. `packetization-mode=0` is the one that Chromium encodes with the processor even when there is a graphics card.
 * HEVC comes with the others: a client that decodes it in hardware may put it first in its answer.
 */
export function rankCodec(c: Pick<RTCRtpCodec, 'mimeType' | 'sdpFmtpLine'>, software: boolean): number {
  const type = c.mimeType.toLowerCase();
  if (type === 'video/vp8') return 3;
  if (type !== 'video/h264') return 4;
  const byCard = /packetization-mode=1/.test(c.sdpFmtpLine ?? '');
  if (software) return byCard ? 2 : 0;
  return !byCard ? 2 : /profile-level-id=64/i.test(c.sdpFmtpLine!) ? 0 : 1;
}

/** Among those that both sides have, the next one to try after `tried` were no good. */
export function nextCodec<C extends Pick<RTCRtpCodec, 'mimeType' | 'sdpFmtpLine'>>(all: readonly C[], tried: number): C | undefined {
  const order = [(c: C) => rankCodec(c, true) === 0, (c: C) => rankCodec(c, true) === 3];
  for (const fits of order.slice(tried)) {
    const c = all.find(fits);
    if (c) return c;
  }
  return undefined;
}
