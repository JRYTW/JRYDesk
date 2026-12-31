/** Where a recording goes while it runs. */
export interface RecordTarget {
  write(part: Blob): Promise<void>;
  /** Also called when something went wrong: what there is must stay playable. */
  finish(): Promise<void>;
}
export interface Recording {
  /** Resolves when everything has been written. */
  stop(): Promise<void>;
}
export type StartRecording = (o: { stream: MediaStream; width: number; height: number; sound: boolean; failed(): void }) => Promise<Recording>;

const TYPES = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.42E028,mp4a.40.2', 'video/mp4',
  'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm',
];
const MAX_EDGE = 1920;
const FPS = 30;
/** A still screen sends no frames, but its time has to pass in the recording too. */
const STILL_MS = 500;
const SLICE_MS = 1000;

export const recordingType = (): string | null =>
  typeof MediaRecorder === 'undefined' || !('captureStream' in HTMLCanvasElement.prototype) ? null : (TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? null);

/**
 * Records what the PC shows. The picture goes through a canvas of fixed size, because the video changes its size with the
 * network and with every switch of the display, which players and most recorders cannot cope with.
 */
export const recorder = (target: (extension: 'mp4' | 'webm') => Promise<RecordTarget>): StartRecording => async (o) => {
  const type = recordingType()!;
  const out = await target(type.startsWith('video/mp4') ? 'mp4' : 'webm');
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, MAX_EDGE / Math.max(o.width, o.height));
  // Encoders want even numbers.
  canvas.width = Math.round((o.width * scale) / 2) * 2;
  canvas.height = Math.round((o.height * scale) / 2) * 2;
  const g = canvas.getContext('2d', { alpha: false })!;

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream(o.stream.getVideoTracks());
  const draw = () => {
    const [vw, vh] = [video.videoWidth, video.videoHeight];
    if (!vw || !vh) return;
    const k = Math.min(canvas.width / vw, canvas.height / vh);
    const [w, h] = [vw * k, vh * k];
    if (w < canvas.width - 1 || h < canvas.height - 1) {
      g.fillStyle = '#000';
      g.fillRect(0, 0, canvas.width, canvas.height);
    }
    g.drawImage(video, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
  };
  let running = true;
  const next = () => {
    if (!running) return;
    draw();
    video.requestVideoFrameCallback(next);
  };
  const still = setInterval(draw, STILL_MS);

  // Through Web Audio there is always sound, if only silence; a track without data would hold back the picture.
  const audio = o.sound ? new AudioContext() : null;
  const mixed = audio?.createMediaStreamDestination();
  const tracks = o.stream.getAudioTracks();
  if (audio && mixed && tracks.length) audio.createMediaStreamSource(new MediaStream(tracks)).connect(mixed);

  const cleanUp = () => {
    running = false;
    clearInterval(still);
    video.srcObject = null;
    void audio?.close();
  };
  let queue = Promise.resolve();
  try {
    await video.play();
    next();
    const rec = new MediaRecorder(new MediaStream([...canvas.captureStream(FPS).getVideoTracks(), ...(mixed?.stream.getAudioTracks() ?? [])]), {
      mimeType: type, videoBitsPerSecond: Math.max(1_500_000, canvas.width * canvas.height * 3),
    });
    const stopped = new Promise<void>((resolve) => (rec.onstop = () => resolve()));
    rec.ondataavailable = (e) => {
      if (e.data.size) queue = queue.then(() => out.write(e.data)).catch(() => stop(true));
    };
    rec.onerror = () => stop(true);
    let ending: Promise<void> | null = null;
    const stop = (failed: boolean) => {
      if (ending) return;
      if (rec.state !== 'inactive') rec.stop();
      ending = stopped.then(async () => {
        cleanUp();
        await queue;
        await out.finish();
      });
      if (failed) o.failed();
    };
    rec.start(SLICE_MS);
    return {
      stop: () => {
        stop(false);
        return ending!;
      },
    };
  } catch (e) {
    cleanUp();
    await out.finish().catch(() => {});
    throw e;
  }
};

/** Kept in Blobs, which the browser may move to the disk; the user saves it at the end. */
export const memoryTarget = (done: (blob: Blob, name: string) => void) => async (extension: 'mp4' | 'webm'): Promise<RecordTarget> => {
  const name = `JRYDesk ${stamp(new Date())}.${extension}`;
  const parts: Blob[] = [];
  return {
    write: async (part) => void parts.push(part),
    finish: async () => {
      if (parts.length) done(new Blob(parts, { type: extension === 'mp4' ? 'video/mp4' : 'video/webm' }), name);
    },
  };
};

const two = (n: number) => String(n).padStart(2, '0');
const stamp = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}`;
