export interface LinkStats {
  rttMs: number | null;
  fps: number | null;
  kbps: number | null;
  width: number | null;
  height: number | null;
  codec: string | null;
  /** Whether packets go through a TURN relay. */
  relayed: boolean | null;
  /** Both devices are on one network, and nothing leaves it. */
  lan: boolean | null;
  /** How long a picture waited here for its turn, on average since the last reading. */
  waitMs: number | null;
  /** Whether a video chip does the work. Not every browser tells. */
  hardware: boolean | null;
}

type Row = Record<string, unknown> & { id: string; type: string };
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const MIN_MS = 500;
/** No connection worth using needs that long to put its packets in order. */
const LATE_MS = 500;

export class StatsReader {
  private last: { bytes: number; frames: number; at: number; waited: number | null; shown: number | null } | null = null;
  private answer: LinkStats | null = null;

  async read(pc: RTCPeerConnection): Promise<LinkStats> {
    const rows = new Map<string, Row>();
    (await pc.getStats()).forEach((r: Row) => rows.set(r.id, r));
    const all = [...rows.values()];
    const video = all.find((r) => r.type === 'inbound-rtp' && r.kind === 'video');
    const transport = all.find((r) => r.type === 'transport' && r.selectedCandidatePairId);
    const pair =
      rows.get(String(transport?.selectedCandidatePairId)) ??
      all.find((r) => r.type === 'candidate-pair' && r.state === 'succeeded' && r.nominated);
    const local = rows.get(String(pair?.localCandidateId));
    const remote = rows.get(String(pair?.remoteCandidateId));

    const bytes = num(video?.bytesReceived);
    const frames = num(video?.framesDecoded);
    const at = num(video?.timestamp) ?? 0;
    // Two askers must not spoil each other's averages.
    if (this.answer && this.last && at - this.last.at < MIN_MS) return this.answer;
    const waited = num(video?.jitterBufferDelay);
    const shown = num(video?.jitterBufferEmittedCount);
    let kbps: number | null = null;
    let waitMs: number | null = null;
    let fps = num(video?.framesPerSecond);
    if (bytes !== null && this.last && at > this.last.at) {
      const s = (at - this.last.at) / 1000;
      kbps = Math.max(0, ((bytes - this.last.bytes) * 8) / 1000 / s);
      if (waited !== null && shown !== null && this.last.waited !== null && this.last.shown !== null && shown > this.last.shown) {
        waitMs = Math.max(0, ((waited - this.last.waited) * 1000) / (shown - this.last.shown));
      }
      fps ??= frames === null ? null : Math.max(0, (frames - this.last.frames) / s);
    }
    if (bytes !== null) this.last = { bytes, frames: frames ?? 0, at, waited, shown };

    const rtt = num(pair?.currentRoundTripTime);
    const mime = rows.get(String(video?.codecId))?.mimeType;
    return (this.answer = {
      rttMs: rtt === null ? null : rtt * 1000,
      fps,
      kbps,
      width: num(video?.frameWidth),
      height: num(video?.frameHeight),
      codec: typeof mime === 'string' ? mime.replace(/^video\//i, '') : null,
      relayed: local || remote ? local?.candidateType === 'relay' || remote?.candidateType === 'relay' : null,
      lan: remote && remote.candidateType !== 'relay' && local?.candidateType !== 'relay' ? isPrivate(String(remote.address ?? remote.ip ?? '')) : null,
      waitMs,
      hardware: inHardware(video),
    });
  }
}

const inHardware = (video: Row | undefined): boolean | null => {
  if (typeof video?.powerEfficientDecoder === 'boolean') return video.powerEfficientDecoder;
  const name = video?.decoderImplementation;
  // Chrome falls back to these two, and says "unknown" until the first picture.
  return typeof name !== 'string' || !name || name === 'unknown' ? null : !/^(ffmpeg|libvpx|openh264|dav1d|libaom)/i.test(name);
};

/** Addresses that no router passes on, and the names that browsers put in their place. */
export const isPrivate = (address: string): boolean =>
  /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)|\.local$/i.test(address);

/** Says when pictures pile up because they cannot be decoded in time: then the computer has to send fewer. */
export class SlowWatch {
  private late = 0;

  /** To be called once a second. Frames per second that this device manages, if the computer should be told now. */
  add(s: LinkStats | null): number | null {
    this.late = s?.fps && s.waitMs !== null && s.waitMs > LATE_MS ? this.late + 1 : 0;
    return this.late > 0 && this.late % 2 === 0 ? s!.fps : null;
  }
}
