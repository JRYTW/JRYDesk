import '../look.ts';
import { t } from '@jrydesk/i18n';
import type { CastApi } from '../../shared/ipc.ts';

declare global {
  interface Window { cast: CastApi }
}

const $ = (id: string) => document.getElementById(id)!;
const canvas = $('picture') as HTMLCanvasElement;
const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })!;
const api = window.cast;

/** More pictures than this in the decoder: it fell behind, and only a fresh start gets it back to now. */
const MAX_QUEUE = 8;

// --------------------------------------------------------------- picture

/** From the parameters at the start of a whole picture; an H.264 stream names its profile there. */
function codecOf(d: Uint8Array): string | null {
  for (let i = 0; i + 7 < Math.min(d.length, 512); i++) {
    if (d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 1 && (d[i + 3]! & 31) === 7) return `avc1.${[4, 5, 6].map((n) => d[i + n]!.toString(16).padStart(2, '0')).join('')}`;
  }
  return null;
}

let decoder: VideoDecoder | null = null;
let codec = '';
let waiting = true;
let asked = 0;
/** Numbers of the pictures: how many came, and those that are in the decoder. */
let came = 0;
let inside: number[] = [];
const askKey = () => {
  waiting = true;
  if (performance.now() - asked < 300) return;
  asked = performance.now();
  api.key();
};
const problem = (text: string | null) => {
  $('problem').hidden = text === null;
  $('problem').textContent = text ?? '';
};

/** An iPhone over AirPlay: nobody can ask it for a whole picture, so none is left out. */
let live = false;
let turn = 0;
/** Only the newest one is painted, right before the screen is. */
let next: VideoFrame | null = null;
function paint(): void {
  const f = next;
  next = null;
  if (!f) return;
  const [w, h] = [f.displayWidth, f.displayHeight];
  const [width, height] = turn % 180 ? [h, w] : [w, h];
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
    api.size(width, height);
  }
  ctx.setTransform(1, 0, 0, 1, width / 2, height / 2);
  ctx.rotate((turn * Math.PI) / 180);
  ctx.drawImage(f, -w / 2, -h / 2);
  f.close();
}

function start(name: string): void {
  if (decoder && decoder.state !== 'closed') decoder.close();
  codec = name;
  inside = [];
  const mine: VideoDecoder = new VideoDecoder({
    output: (f) => {
      const n = inside.shift();
      if (n !== undefined) api.shown(n);
      if (next) next.close();
      else requestAnimationFrame(paint);
      next = f;
    },
    error: () => {
      if (decoder !== mine) return;
      decoder = null;
      inside = [];
      if (live) problem(t('這台電腦無法播放這個畫面（PD-720）'));
      else askKey();
    },
  });
  decoder = mine;
  mine.configure({ codec: name, optimizeForLatency: true });
}

/** This one is not going to be seen; the phone must not wait for it. */
const skip = () => {
  api.shown(came);
  askKey();
};
api.onVideo((data) => {
  came++;
  const key = data[0] === 1;
  const picture = data.subarray(9);
  if (key) {
    const name = codecOf(picture);
    if (name && (name !== codec || !decoder)) {
      try {
        start(name);
      } catch {
        return problem(t('這台電腦無法播放這個畫面（PD-720）'));
      }
    }
    waiting = false;
  }
  if (!decoder || waiting) return skip();
  if (!live && decoder.decodeQueueSize > MAX_QUEUE) {
    decoder.close();
    codec = '';
    decoder = null;
    inside = [];
    return skip();
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  inside.push(came);
  decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: Number(view.getBigUint64(1)), data: picture }));
});

// ----------------------------------------------------------------- sound

const LEAD_S = 0.03;
const MOST_S = 0.18;
let audio: AudioContext | null = null;
let gain: GainNode | null = null;
let channels = 2;
let at = 0;
let muted = false;
api.onConfig((c) => {
  problem(null);
  turn = c.turn;
  live = c.live === true;
  $('only').hidden = c.only !== 'sound';
  $('only').textContent = c.name ?? '';
  if (c.only === 'sound') api.size(c.width, c.height);
  if (!c.sound) return;
  channels = c.sound.channels;
  if (audio?.sampleRate === c.sound.rate) return;
  void audio?.close();
  audio = new AudioContext({ sampleRate: c.sound.rate, latencyHint: 'interactive' });
  gain = audio.createGain();
  gain.gain.value = muted ? 0 : 1;
  gain.connect(audio.destination);
  at = 0;
});
api.onSound((data) => {
  if (!audio || !gain) return;
  const now = audio.currentTime;
  // Too late: a short gap. Too far ahead: this piece is left out, so that the sound stays with the picture.
  if (at < now) at = now + LEAD_S;
  if (at > now + MOST_S) return;
  const pcm = new DataView(data.buffer, data.byteOffset + 8, data.byteLength - 8);
  const frames = Math.floor(pcm.byteLength / 2 / channels);
  if (!frames) return;
  const buffer = audio.createBuffer(channels, frames, audio.sampleRate);
  for (let c = 0; c < channels; c++) {
    const out = buffer.getChannelData(c);
    for (let i = 0; i < frames; i++) out[i] = pcm.getInt16((i * channels + c) * 2, true) / 32768;
  }
  const source = audio.createBufferSource();
  source.buffer = buffer;
  source.connect(gain);
  source.start(at);
  at += buffer.duration;
});

// --------------------------------------------------------------- buttons

let hide = 0;
const show = () => {
  document.body.classList.add('busy');
  clearTimeout(hide);
  hide = window.setTimeout(() => document.body.classList.remove('busy'), 2200);
};
addEventListener('mousemove', show);
const press = (id: string, on: boolean) => $(id).setAttribute('aria-pressed', String(on));
$('mute').addEventListener('click', () => {
  muted = !muted;
  if (gain) gain.gain.value = muted ? 0 : 1;
  press('mute', muted);
});
let top_ = false;
$('top').addEventListener('click', () => {
  top_ = !top_;
  api.top(top_);
  press('top', top_);
});
$('full').addEventListener('click', () => api.full());
canvas.addEventListener('dblclick', () => api.full());
$('stop').addEventListener('click', () => api.stop());
addEventListener('keydown', (e) => {
  if (e.key === 'F11' || e.key === 'f') api.full();
  if (e.key === 'Escape') api.full(false);
});
api.ready();
