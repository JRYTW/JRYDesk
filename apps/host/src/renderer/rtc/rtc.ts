import type { QualityPreset } from '@jrydesk/protocol';
import { Pace } from '../../../../client/src/lib/pace.ts';
import type { ChannelName, DisplayPick, RtcApi, RtcCommand, RtcEvent } from '../../shared/ipc.ts';
import { fakeStream, inkOn, showFake } from './fake.ts';
import { AutoQuality, FrameCap } from './auto-quality.ts';
import { nextCodec, rankCodec } from './codecs.ts';
import { PictureWatch, lightOf } from './blank.ts';
import { EncoderWatch } from './encoder-watch.ts';
import { DEGRADATION, PRESETS, scaleFor } from './presets.ts';

import { forgetPictures, serviceStream, showPicture } from './service.ts';

declare global {
  interface Window { rtc: RtcApi }
}

/** How much waits in a channel. Tunnels carry conversations, which a long queue would slow down. */
const BUFFER = { file: { high: 1024 * 1024, low: 256 * 1024 }, tunnel: { high: 256 * 1024, low: 64 * 1024 } };
type Bulk = keyof typeof BUFFER;
/** Windows sometimes never answers while another desktop is on the screen. */
const GRAB_MS = 10_000;
/** A phone in the background answers nothing; the pictures that it does not get say nothing about the encoder. */
const SILENT_MS = 1500;

interface Live {
  id: string;
  pc: RTCPeerConnection;
  video: RTCRtpSender;
  audio: RTCRtpSender;
  track: MediaStreamTrack | null;
  sound: MediaStreamTrack | null;
  soundOn: boolean;
  /** Goes up with every change of the source, so that a late capture is thrown away. */
  turn: number;
  quality: QualityPreset;
  /** Follows the connection all the time, and is used while the quality is `auto`. */
  auto: AutoQuality;
  cap: FrameCap;
  /** Of the display being captured, in physical pixels. */
  longSide: number;
  /** `tunnel` only when both sides know it. */
  channels: Record<Exclude<ChannelName, 'tunnel'>, RTCDataChannel> & { tunnel?: RTCDataChannel };
  /** Everything for these channels in order, so file-end cannot overtake the last chunk. */
  /** For files. A tunnel has little on its way at a time. */
  pace: Pace;
  paused: boolean;
  queues: Record<Bulk, { data: string | Uint8Array<ArrayBuffer>; seq: number }[]>;
  timer: number;
  closed: boolean;
}

const lives = new Map<string, Live>();
/** All sessions take turns: the main process has to know whose display is being asked for. */
let capturing: Promise<void> = Promise.resolve();

const errorText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

function tune(l: Live): Promise<void> {
  const p = { ...PRESETS[l.quality], ...(l.quality === 'auto' ? l.auto.level : {}) };
  if (l.track) l.track.contentHint = p.hint;
  const params = l.video.getParameters();
  params.degradationPreference = DEGRADATION;
  for (const e of params.encodings) {
    e.active = true;
    e.maxBitrate = p.maxBitrate;
    e.maxFramerate = Math.min(p.maxFramerate, l.cap.value);
    e.scaleResolutionDownBy = scaleFor(p.longSide, l.longSide);
    e.priority = 'high';
    e.networkPriority = 'high';
  }
  return l.video.setParameters(params).catch((e) => console.warn('setParameters', errorText(e)));
}

/**
 * Sends a whole picture next. A client that is behind goes on from there and leaves out all that waits. Chromium has no
 * call for it (it ignores `encodeOptions`), but an encoding that starts again begins with one; that takes a millisecond.
 */
async function refresh(l: Live): Promise<void> {
  const params = l.video.getParameters();
  for (const e of params.encodings) e.active = false;
  await l.video.setParameters(params).catch((e) => console.warn('setParameters', errorText(e)));
  await tune(l);
}

const MAX_SIDE = 7680;
async function grab(withAudio: boolean, display: DisplayPick): Promise<MediaStream> {
  if (display.service !== undefined) return serviceStream(display.service);
  if (display.fake) return fakeStream(display, withAudio);
  const video: MediaTrackConstraints & { cursor: string } = {
    frameRate: { ideal: 60, max: 60 }, width: { max: MAX_SIDE }, height: { max: MAX_SIDE }, cursor: 'always',
  };
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  await window.rtc.pick(display.id);
  try {
    return await navigator.mediaDevices.getDisplayMedia({ video, audio: withAudio && audio });
  } catch (e) {
    if (!withAudio) throw e;
    // A PC without a sound device still has a screen.
    await window.rtc.pick(display.id);
    return navigator.mediaDevices.getDisplayMedia({ video, audio: false });
  }
}

const end = (stream: MediaStream) => stream.getTracks().forEach((t) => t.stop());

function inTime(stream: Promise<MediaStream>): Promise<MediaStream> {
  return new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new Error('timeout'));
    }, GRAB_MS);
    void stream.then((s) => (late ? end(s) : resolve(s)), reject).finally(() => clearTimeout(timer));
  });
}

async function capture(l: Live, turn: number, display: DisplayPick): Promise<boolean> {
  const stream = await inTime(grab(l.sound?.readyState !== 'live', display));
  const track = stream.getVideoTracks()[0]!;
  const sound = stream.getAudioTracks()[0] ?? null;
  if (l.closed || l.turn !== turn) {
    end(stream);
    return false;
  }
  const old = l.track;
  l.track = track;
  track.addEventListener('ended', () => {
    if (l.track === track && !l.closed) window.rtc.emit({ e: 'capture', session: l.id, ok: false, message: 'ended' });
  });
  l.longSide = display.longSide;
  await tune(l);
  await l.video.replaceTrack(track);
  old?.stop();
  if (sound) {
    l.sound = sound;
    sound.enabled = l.soundOn;
    await l.audio.replaceTrack(sound);
  }
  return true;
}

function recapture(l: Live, display: DisplayPick): void {
  const turn = ++l.turn;
  const job = async () => {
    if (l.closed || l.turn !== turn) return;
    try {
      if (!(await capture(l, turn, display))) return;
      await tune(l);
      window.rtc.emit({ e: 'capture', session: l.id, ok: true, message: '' });
    } catch (e) {
      if (!l.closed && l.turn === turn) window.rtc.emit({ e: 'capture', session: l.id, ok: false, message: errorText(e) });
    }
  };
  // Pictures of the service are here already; a capture that hangs must not hold them up.
  if (display.service !== undefined) void job();
  else capturing = capturing.then(job);
}

/** The graphics card failed one connection, or was too slow. New ones do without it for a while, longer each time; the others keep it. */
const CARD_REST_MS = 60_000;
const CARD_REST_MAX_MS = 60 * 60_000;
let cardRestMs = CARD_REST_MS;
let cardRestsUntil = 0;
function cardFails(): void {
  cardRestsUntil = performance.now() + cardRestMs;
  cardRestMs = Math.min(CARD_REST_MAX_MS, cardRestMs * 4);
}

function preferH264(t: RTCRtpTransceiver): void {
  const all = RTCRtpSender.getCapabilities('video')?.codecs ?? [];
  const software = performance.now() < cardRestsUntil;
  t.setCodecPreferences([...all].sort((a, b) => rankCodec(a, software) - rankCodec(b, software)));
}

/**
 * Bandwidth estimation starts at 300 kbit/s, which makes the first seconds of a desktop blurry. Its first probes are
 * three and six times as large as this, so it finds a fast line at once and does not fill the queue of a slow one.
 * The answer was already verified; this only changes what our own encoder reads from it.
 */
function raiseStartBitrate(sdp: string): string {
  const section = sdp.indexOf('m=video');
  if (section < 0) return sdp;
  const payload = /^m=video \d+ \S+ (\d+)/.exec(sdp.slice(section))?.[1];
  const line = new RegExp(`^(a=fmtp:${payload} .*?)(\\r?)$`, 'm');
  const extra = 'x-google-start-bitrate=1500';
  const tail = sdp.slice(section);
  return line.test(tail) ? sdp.slice(0, section) + tail.replace(line, `$1;${extra}$2`) : sdp;
}

function pump(l: Live, name: Bulk): void {
  const ch = l.channels[name];
  const queue = l.queues[name];
  while (queue.length > 0 && ch?.readyState === 'open' && ch.bufferedAmount < BUFFER[name].high) {
    if (name === 'file') {
      if (l.paused) return;
      const wait = l.pace.take(queue[0]!.data.length);
      if (wait > 0) {
        l.paused = true;
        setTimeout(() => {
          l.paused = false;
          pump(l, name);
        }, wait);
        return;
      }
    }
    const { data, seq } = queue.shift()!;
    try {
      ch.send(data as string);
    } catch (e) {
      console.warn(`${name} send`, errorText(e));
    }
    window.rtc.emit({ e: 'sent', session: l.id, seq });
  }
}

async function start(c: Extract<RtcCommand, { c: 'start' }>): Promise<void> {
  const pc = new RTCPeerConnection({ iceServers: c.iceServers, bundlePolicy: 'max-bundle' });
  const stream = new MediaStream();
  const video = pc.addTransceiver('video', { direction: 'sendonly', streams: [stream] });
  const audio = pc.addTransceiver('audio', { direction: 'sendonly', streams: [stream] });
  preferH264(video);
  const channel = (name: ChannelName) => {
    const ch = pc.createDataChannel(name, { ordered: true });
    ch.binaryType = 'arraybuffer';
    ch.onopen = () => window.rtc.emit({ e: 'channel', session: c.session, channel: name, open: true });
    ch.onclose = () => window.rtc.emit({ e: 'channel', session: c.session, channel: name, open: false });
    ch.onmessage = (e: MessageEvent<string | ArrayBuffer>) =>
      window.rtc.emit({ e: 'frame', session: c.session, channel: name, data: e.data });
    return ch;
  };
  const l: Live = {
    id: c.session, pc, video: video.sender, audio: audio.sender, track: null, sound: null, soundOn: false, turn: 0, quality: c.quality, auto: new AutoQuality(() => l.longSide), cap: new FrameCap(), longSide: c.display.longSide,
    channels: { input: channel('input'), control: channel('control'), file: channel('file'), ...(c.tunnel ? { tunnel: channel('tunnel') } : {}) },
    queues: { file: [], tunnel: [] }, pace: new Pace(), paused: false, timer: 0, closed: false,
  };
  lives.set(l.id, l);
  for (const name of ['file', 'tunnel'] as const) {
    const ch = l.channels[name];
    if (!ch) continue;
    ch.bufferedAmountLowThreshold = BUFFER[name].low;
    ch.onbufferedamountlow = () => pump(l, name);
  }
  // Gathering starts before the offer has left, so candidates wait for it.
  let early: RtcEvent[] | null = [];
  pc.onicecandidate = (e) => {
    const k = e.candidate;
    const ev: RtcEvent = {
      e: 'ice', session: c.session,
      candidate: k ? { candidate: k.candidate, sdpMid: k.sdpMid, sdpMLineIndex: k.sdpMLineIndex } : null,
    };
    if (early) early.push(ev);
    else window.rtc.emit(ev);
  };
  pc.onconnectionstatechange = () => {
    window.rtc.emit({ e: 'state', session: c.session, state: pc.connectionState });
    if (pc.connectionState === 'connected' && !l.timer) l.timer = watch(l);
  };
  try {
    // Starting the capture takes a second or more; the connection is set up meanwhile.
    recapture(l, c.display);
    await pc.setLocalDescription(await pc.createOffer());
    if (l.closed) return;
    window.rtc.emit({ e: 'offer', session: c.session, sdp: pc.localDescription!.sdp });
    for (const ev of early) window.rtc.emit(ev);
    early = null;
  } catch (e) {
    if (!l.closed) window.rtc.emit({ e: 'failed', session: c.session, message: errorText(e) });
  }
}

/** Reports statistics, adapts the automatic quality, and moves on to another encoder when the one in use is no good. */
function watch(l: Live): number {
  let bytes = 0;
  let at = performance.now();
  let encoded = 0;
  let screen = 0;
  let qpSum = 0;
  let encodeS = 0;
  const encoder = new EncoderWatch();
  const sight = new PictureWatch();
  let turn = l.turn;
  let tried = 0;
  let packets = 0;
  let waited = 0;
  let sign = '';
  let heard = at;
  return window.setInterval(async () => {
    const report = await l.pc.getStats().catch(() => null);
    if (!report || l.closed) return;
    type Out = RTCOutboundRtpStreamStats & { encoderImplementation?: string; powerEfficientEncoder?: boolean };
    let out: Out | undefined;
    let captured = 0;
    let used = '';
    let pair: RTCIceCandidatePairStats | undefined;
    let estimate = 0;
    let rtt = 0;
    let loss = 0;
    report.forEach((s: RTCStats) => {
      if (s.type === 'outbound-rtp' && (s as Out).kind === 'video') out = s as Out;
      if (s.type === 'transport') used = (s as RTCTransportStats).selectedCandidatePairId ?? '';
      // Several pairs can be nominated; only the one in use has an estimate.
      if (s.type === 'candidate-pair' && (s as RTCIceCandidatePairStats).nominated) pair = s as RTCIceCandidatePairStats;
      if (s.type === 'candidate-pair') estimate = Math.max(estimate, (s as RTCIceCandidatePairStats).availableOutgoingBitrate ?? 0);
      if (s.type === 'remote-inbound-rtp' && (s as RTCStats & { kind: string }).kind === 'video') {
        const r = s as RTCStats & { roundTripTime?: number; fractionLost?: number };
        [rtt, loss] = [(r.roundTripTime ?? 0) * 1000, r.fractionLost ?? 0];
      }
      if (s.type === 'media-source' && (s as RTCStats & { kind: string }).kind === 'video') captured = (s as RTCStats & { frames?: number }).frames ?? 0;
    });
    if (!out) return;
    const now = performance.now();
    // Reports about the picture, answers and questions of the link itself, input: whatever comes in on the way in use.
    const way = ((used && report.get(used)) || pair) as (RTCIceCandidatePairStats & { packetsReceived?: number }) | undefined;
    const signs = [way?.id, way?.packetsReceived, way?.bytesReceived, way?.responsesReceived, way?.requestsReceived].join();
    if (signs !== sign) [sign, heard] = [signs, now];
    const kind = (id?: string) => (id && (report.get(id) as { candidateType?: string } | undefined)?.candidateType) || '?';
    const route = `${kind(way?.localCandidateId)}-${kind(way?.remoteCandidateId)}`;
    const codec = (out.codecId && (report.get(out.codecId) as { mimeType?: string } | undefined)?.mimeType) || '';
    const kbps = Math.round((((out.bytesSent ?? 0) - bytes) * 8) / (now - at));
    const before = l.auto.level;
    const frames = (out.framesEncoded ?? 0) - encoded;
    const qp = frames > 0 && out.qpSum !== undefined && /h26[45]/i.test(codec) ? (out.qpSum - qpSum) / frames : null;
    const { packetsSent = 0, totalPacketSendDelay = 0 } = out as Out & { totalPacketSendDelay?: number };
    const sendMs = packetsSent > packets ? ((totalPacketSendDelay - waited) * 1000) / (packetsSent - packets) : 0;
    [packets, waited] = [packetsSent, totalPacketSendDelay];
    const level = l.auto.add({
      at: now, estimateKbps: estimate / 1000, kbps, rttMs: rtt, sendMs, loss, screenFps: ((captured - screen) * 1000) / (now - at),
      fps: (frames * 1000) / (now - at), qp, cap: l.cap.value,
    });
    if (turn !== l.turn) {
      turn = l.turn;
      sight.restart();
    }
    if (sight.open && l.track) {
      const seen = sight.add(captured - screen, await lightOf(l.track));
      if (l.closed) return;
      if (seen && turn === l.turn) window.rtc.emit({ e: 'sight', session: l.id, sight: seen, route });
    }
    if (l.cap.tick(now)) void tune(l);
    else if (l.quality === 'auto' && (level.longSide !== before.longSide || level.maxFramerate !== before.maxFramerate || level.hint !== before.hint)) void tune(l);
    const hardware = out.powerEfficientEncoder === true;
    const bad = encoder.add({
      captured: captured - screen, encoded: frames, encodeMs: frames > 0 ? (((out.totalEncodeTime ?? 0) - encodeS) * 1000) / frames : 0,
      allowed: Math.min(PRESETS[l.quality].maxFramerate, l.cap.value, l.quality === 'auto' ? level.maxFramerate : Infinity), hardware,
      jammed: out.qualityLimitationReason === 'bandwidth' || l.auto.jammed(now) || now - heard > SILENT_MS,
    });
    encodeS = out.totalEncodeTime ?? 0;
    encoded = out.framesEncoded ?? 0;
    bytes = out.bytesSent ?? 0;
    screen = captured;
    qpSum = out.qpSum ?? 0;
    at = now;
    window.rtc.emit({
      e: 'stats', session: l.id,
      stats: {
        codec: codec.replace('video/', ''), encoder: out.encoderImplementation ?? '', hardware, width: out.frameWidth ?? 0,
        height: out.frameHeight ?? 0, fps: Math.round(out.framesPerSecond ?? 0), kbps,
        targetKbps: Math.round((out.targetBitrate ?? 0) / 1000), estimateKbps: Math.round(estimate / 1000), limitedBy: out.qualityLimitationReason ?? '',
        rttMs: Math.round(rtt), sendMs: Math.round(sendMs), loss, qp, silentMs: Math.round(now - heard), route,
      },
    });
    if (!bad) return;
    if (hardware) cardFails();
    const params = l.video.getParameters() as RTCRtpSendParameters & { encodings: { codec?: RTCRtpCodec }[] };
    const next = nextCodec(params.codecs, tried++);
    if (!next) return;
    console.warn('encoder', out.encoderImplementation, 'gives way to', next.mimeType);
    for (const e of params.encodings) e.codec = next;
    await l.video.setParameters(params).catch((e) => console.warn('codec fallback', errorText(e)));
  }, 1000);
}

function stop(l: Live): void {
  if (l.closed) return;
  l.closed = true;
  clearInterval(l.timer);
  l.track?.stop();
  l.sound?.stop();
  // Closing at once would discard a `bye` that is still in the send buffer.
  setTimeout(() => l.pc.close(), l.channels.control.readyState === 'open' ? 250 : 0);
  lives.delete(l.id);
}


window.rtc.onCommand((c) => {
  switch (c.c) {
    case 'start': return void start(c);
    case 'fake': return showFake(c.state);
    case 'ink': return inkOn(c.display, c.ink);
    case 'picture':
      showPicture(c);
      return window.rtc.emit({ e: 'pictured', screen: c.screen });
    case 'forget-pictures': return forgetPictures();
  }
  const l = lives.get(c.session);
  if (!l) return;
  switch (c.c) {
    case 'answer':
      l.pc.setRemoteDescription({ type: 'answer', sdp: raiseStartBitrate(c.sdp) }).then(() => tune(l)).catch((e) =>
        window.rtc.emit({ e: 'failed', session: l.id, message: errorText(e) }),
      );
      break;
    case 'ice':
      l.pc.addIceCandidate(c.candidate ?? undefined).catch((e) => console.warn('ice', errorText(e)));
      break;
    case 'quality':
      l.quality = c.quality;
      void tune(l);
      break;
    case 'behind':
      // Pictures that are still on their way say nothing about the speed of the client.
      if (!l.auto.jammed(performance.now()) && l.cap.behind(c.fps, performance.now())) void refresh(l);
      break;
    case 'audio':
      l.soundOn = c.enabled;
      if (l.sound) l.sound.enabled = c.enabled;
      break;
    case 'display':
      recapture(l, c.display);
      break;
    case 'send':
      if (c.channel === 'file' || c.channel === 'tunnel') {
        l.queues[c.channel].push({ data: c.data as string | Uint8Array<ArrayBuffer>, seq: c.seq });
        pump(l, c.channel);
      } else if (l.channels[c.channel].readyState === 'open') {
        l.channels[c.channel].send(c.data as string);
      }
      break;
    case 'stop':
      stop(l);
      break;
  }
});
window.rtc.emit({ e: 'ready' });
// The first connection of all has to look for the encoders of this PC, which takes a second or two. So that nobody waits for it:
void (async () => {
  const pc = new RTCPeerConnection();
  preferH264(pc.addTransceiver('video', { direction: 'sendonly' }));
  await pc.createOffer().catch(() => {});
  pc.close();
})();
