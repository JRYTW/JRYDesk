import type { RtcCommand } from '../../shared/ipc.ts';
import { FrameTrack } from './frames.ts';

// Pictures of the system service: lock screen, sign-in and permission prompts, which Electron cannot capture.

interface Source { last: VideoFrame | null; tracks: Set<FrameTrack> }
const sources = new Map<number, Source>();

function source(screen: number): Source {
  let s = sources.get(screen);
  if (!s) sources.set(screen, (s = { last: null, tracks: new Set() }));
  for (const t of s.tracks) if (t.ended) s.tracks.delete(t);
  return s;
}

export function showPicture({ screen, width, height, data }: Extract<RtcCommand, { c: 'picture' }>): void {
  const s = source(screen);
  s.last?.close();
  s.last = new VideoFrame(data, {
    format: 'NV12', codedWidth: width, codedHeight: height, timestamp: Math.round(performance.now() * 1000),
    colorSpace: { matrix: 'bt709', primaries: 'bt709', transfer: 'bt709', fullRange: false },
  });
  for (const t of s.tracks) t.push(s.last);
}

/** Nothing comes any more; the next picture will show something else. */
export function forgetPictures(): void {
  for (const s of sources.values()) {
    s.last?.close();
    s.last = null;
  }
}

export function serviceStream(screen: number): MediaStream {
  const s = source(screen);
  const t = new FrameTrack();
  s.tracks.add(t);
  if (s.last) t.push(s.last);
  return new MediaStream([t.track]);
}
