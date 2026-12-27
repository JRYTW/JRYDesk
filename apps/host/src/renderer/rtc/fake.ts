import type { DisplayPick, FakeState, InkCommand } from '../../shared/ipc.ts';
import { Ink } from '../ink.ts';

// A drawn Windows desktop for tests, so that no picture of a real one ever leaves the PC (JRYDESK_FAKE_SCREEN).

type Ctx = CanvasRenderingContext2D;
/** Not in TypeScript's DOM library. Works in a hidden window, unlike canvas.captureStream(). */
declare class MediaStreamTrackGenerator extends MediaStreamTrack {
  constructor(o: { kind: 'video' });
  readonly writable: WritableStream<VideoFrame>;
}

const FPS = 60;
const TIME_BITS = 16;
/** After each click a few pictures, then none. */
const CLICK_MS = 1024;
const CLICK_MOVES_MS = 64;
const UI = '"Segoe UI", "Microsoft JhengHei UI", sans-serif';
const FILES = [
  ['2026 年度預算.xlsx', '2026/12/18 下午 03:42', '48 KB'], ['會議紀錄（12 月）.docx', '2026/12/17 上午 10:05', '132 KB'], ['旅行照片', '2026/12/11 下午 09:20', ''],
  ['Invoice-0042.pdf', '2026/12/09 上午 08:31', '96 KB'], ['jrydesk-setup.exe', '2026/12/01 下午 01:17', '92,410 KB'], ['備份', '2026/11/28 上午 07:00', ''],
  ['待辦事項.txt', '2026/11/20 下午 06:48', '2 KB'], ['簡報 final (3).pptx', '2026/11/19 下午 11:59', '8,204 KB'], ['music', '2026/10/30 下午 02:12', ''], ['readme.md', '2026/10/02 上午 09:09', '5 KB'],
] as const;

let state: FakeState | null = null;
export const showFake = (s: FakeState) => void (state = s);

const inks = new Map<string, Ink>();
export function inkOn(display: string, c: InkCommand): void {
  let ink = inks.get(display);
  if (!ink) inks.set(display, (ink = new Ink()));
  ink.apply(c, Date.now());
}

function text(c: Ctx, s: string, x: number, y: number, size: number, color = '#1b1b1b', weight = 400): void {
  c.font = `${weight} ${size}px ${UI}`;
  c.fillStyle = color;
  c.fillText(s, x, y);
}

function windowFrame(c: Ctx, title: string, x: number, y: number, w: number, h: number): void {
  c.save();
  c.shadowColor = 'rgb(0 0 0 / .4)';
  c.shadowBlur = 24;
  c.shadowOffsetY = 8;
  c.fillStyle = '#fbfbfb';
  c.beginPath();
  c.roundRect(x, y, w, h, 8);
  c.fill();
  c.restore();
  c.fillStyle = '#e9eef5';
  c.beginPath();
  c.roundRect(x, y, w, 34, [8, 8, 0, 0]);
  c.fill();
  text(c, title, x + 14, y + 23, 13);
  text(c, '—    ☐    ✕', x + w - 104, y + 23, 13, '#333');
}

const EDITOR = { x: 1000, y: 80, w: 840, h: 420 };
const LIST = { x: 80, y: 80, w: 860, h: 420 };
const MOTION = { x: 1000, y: 560, w: 560, h: 380 };

/** Everything that never changes, drawn once. */
function backdrop(d: { width: number; height: number }, first: boolean): HTMLCanvasElement {
  const canvas = Object.assign(document.createElement('canvas'), { width: d.width, height: d.height });
  const c = canvas.getContext('2d')!;
  const sky = c.createLinearGradient(0, 0, d.width, d.height);
  for (const [at, color] of first ? [[0, '#0b3b5a'], [0.6, '#17807e'], [1, '#e8a15c']] as const : [[0, '#3a1f4d'], [1, '#c2566b']] as const) sky.addColorStop(at, color);
  c.fillStyle = sky;
  c.fillRect(0, 0, d.width, d.height);
  c.fillStyle = 'rgb(20 28 38 / .92)';
  c.fillRect(0, d.height - 48, d.width, 48);
  for (let i = 0; i < 6; i++) {
    c.fillStyle = `hsl(${i * 58} 65% 58%)`;
    c.beginPath();
    c.roundRect(d.width / 2 - 150 + i * 50, d.height - 38, 28, 28, 6);
    c.fill();
  }
  if (!first) {
    text(c, '測試螢幕 2', 80, 160, 72, '#fff', 700);
    text(c, `${d.width} × ${d.height}`, 84, 210, 28, '#fff');
    return canvas;
  }
  windowFrame(c, '檔案總管 - 文件', LIST.x, LIST.y, LIST.w, LIST.h);
  windowFrame(c, '記事本 - 遠端輸入的文字會出現在這裡', EDITOR.x, EDITOR.y, EDITOR.w, EDITOR.h);
  windowFrame(c, '動畫', MOTION.x, MOTION.y, MOTION.w, MOTION.h);
  windowFrame(c, '清晰度', 80, 560, 860, 380);
  [9, 10, 11, 12, 13, 14, 16, 20, 28].reduce((y, size) => {
    text(c, `${size} px　遠端桌面的小字要看得清楚 The quick brown fox${size < 28 ? ' jumps over the lazy dog 0123456789' : ''}`, 100, y + size, size);
    return y + size * 1.55;
  }, 612);
  for (let i = 0; i < 60; i++) {
    c.fillStyle = i % 2 ? '#000' : '#fff';
    c.fillRect(100 + i * 2, 850, 2, 60);
    c.fillRect(240 + i * (1 + (i % 4)), 850, 1, 60);
  }
  return canvas;
}

function dynamic(c: Ctx, first: boolean, s: FakeState, now: number): void {
  const { width, height } = c.canvas;
  const time = new Date(now);
  c.textAlign = 'right';
  text(c, time.toLocaleTimeString('zh-Hant'), width - 16, height - 26, 13, '#fff');
  text(c, time.toLocaleDateString('zh-Hant'), width - 16, height - 9, 12, '#fff');
  c.textAlign = 'left';
  const area = first ? { x: MOTION.x, y: MOTION.y + 34, w: MOTION.w, h: MOTION.h - 34 } : { x: 80, y: 300, w: 700, h: 400 };
  const swing = (period: number) => (s.paused ? 0.5 : Math.abs(((now / period) % 2) - 1));
  c.fillStyle = '#e05a3c';
  c.beginPath();
  c.arc(area.x + 40 + swing(2100) * (area.w - 80), area.y + 40 + swing(1300) * (area.h - 80), 32, 0, 7);
  c.fill();
  // The time of the frame in milliseconds, to measure the delay: digits for a camera, bars for the live test.
  text(c, String(Math.floor(now) % 100_000).padStart(5, '0'), area.x + 20, area.y + area.h - 20, 40, first ? '#1b1b1b' : '#fff', 700);
  if (!first) return;
  const [bx, by] = [area.x + 220, area.y + area.h - 52];
  c.fillStyle = '#fff';
  c.fillRect(bx - 16, by - 8, TIME_BITS * 16 + 32, 48);
  c.fillStyle = '#000';
  for (let i = 0; i < TIME_BITS; i++) if ((Math.floor(now) >> i) & 1) c.fillRect(bx + i * 16, by, 16, 32);
  c.fillStyle = '#1f6f5c';
  c.beginPath();
  c.roundRect(s.pause.x, s.pause.y, s.pause.width, s.pause.height, 6);
  c.fill();
  text(c, s.paused ? '繼續' : '暫停', s.pause.x + 29, s.pause.y + 24, 16, '#fff', 600);

  c.save();
  c.beginPath();
  c.rect(LIST.x, LIST.y + 34, LIST.w, LIST.h - 34);
  c.clip();
  for (let i = 0; i < 60; i++) {
    const y = LIST.y + 62 + i * 30 - (s.scroll / 120) * 30;
    if (y < LIST.y || y > LIST.y + LIST.h + 30) continue;
    const [name, date, size] = FILES[i % FILES.length]!;
    text(c, `${i + 1}. ${name}`, LIST.x + 20, y, 14);
    text(c, date, LIST.x + 430, y, 13, '#555');
    text(c, size, LIST.x + 700, y, 13, '#555');
  }
  c.restore();

  // A tilde stands for something heavy: a full page of text that scrolls. It leaves the bars alone.
  if (s.text.startsWith('~')) {
    c.save();
    c.beginPath();
    c.rect(0, 0, width, MOTION.y + 34);
    c.rect(0, MOTION.y + 34, MOTION.x, height);
    c.clip();
    c.fillStyle = '#fff';
    c.fillRect(0, 0, width, height);
    for (let i = 0, top = (now / 4) % 22; i < 52; i++) text(c, `${Math.floor(now / 88) - i} 遠端桌面的小字要看得清楚 The quick brown fox jumps over the lazy dog 0123456789 會議紀錄 預算 簡報 旅行 備份 待辦事項 Invoice jrydesk`, 20 + ((Math.floor(now / 88) - i) % 7) * 30, top + i * 22, 15);
    c.restore();
  }

  // A percent sign for someone at work: twice a second another window is in front. An ampersand: one a second, and nothing between.
  if (/^[%&]/.test(s.text)) {
    const step = Math.floor(now / (s.text.startsWith('%') ? 500 : CLICK_MS));
    c.save();
    c.beginPath();
    c.rect(0, 0, width, MOTION.y + 34);
    c.rect(0, MOTION.y + 34, MOTION.x, height);
    c.clip();
    c.fillStyle = `hsl(${(step * 67) % 360} 30% 94%)`;
    c.fillRect(0, 0, width, height);
    for (let i = 0; i < height / 19; i++) text(c, `${step * 31 + i * 7} 遠端桌面的小字要看得清楚 The quick brown fox jumps over the lazy dog ${(step * 7919 + i * 104_729) % 99_991} 會議紀錄 預算 簡報 旅行 備份 待辦事項 Invoice jrydesk`.repeat(3), 20 + ((step + i) % 9) * 24, i * 19, 14);
    c.restore();
  }
  // And a circumflex for a film: nothing in it is where it was in the last picture.
  if (s.text.startsWith('^')) {
    c.save();
    c.beginPath();
    c.rect(0, 0, width, MOTION.y + 34);
    c.rect(0, MOTION.y + 34, MOTION.x, height);
    c.clip();
    for (let i = 0; i < 400; i++) {
      const [turn, r] = [now / (900 + i * 7) + i * 2.4, 20 + ((i * 37) % 130)];
      c.fillStyle = `hsl(${(i * 47 + now / 40) % 360} 60% ${25 + ((i * 13) % 50)}%)`;
      c.beginPath();
      c.ellipse(width * (0.5 + 0.5 * Math.sin(turn * 1.3 + i)), height * (0.5 + 0.5 * Math.cos(turn)), r, r * (0.4 + 0.5 * Math.abs(Math.sin(turn))), turn, 0, 7);
      c.fill();
    }
    c.restore();
  }

  const lines = s.text.split('\n').flatMap((l) => (l.length > 46 ? l.match(/.{1,46}/gu)! : [l])).slice(-13);
  lines.forEach((l, i) => text(c, l, EDITOR.x + 20, EDITOR.y + 66 + i * 27, 17));
  if (now % 1000 < 500) {
    c.font = `400 17px ${UI}`;
    c.fillRect(EDITOR.x + 21 + c.measureText(lines.at(-1)!).width, EDITOR.y + 51 + (lines.length - 1) * 27, 2, 20);
  }

  c.fillStyle = '#e05a3c';
  c.beginPath();
  c.roundRect(s.own.x, s.own.y, s.own.width, s.own.height, 8);
  c.fill();
  text(c, 'JRYDesk 正在被遠端控制', s.own.x + 16, s.own.y + 34, 15, '#fff', 700);
}

const MARK = { left: '#ff3b30', right: '#0a84ff', middle: '#34c759' } as const;

function pointer(c: Ctx, s: FakeState, origin: { x: number; y: number }): void {
  for (const m of s.marks) {
    c.strokeStyle = MARK[m.b];
    c.lineWidth = 3;
    c.beginPath();
    c.arc(m.x - origin.x, m.y - origin.y, 11, 0, 7);
    c.stroke();
  }
  const [x, y] = [s.cursor.x - origin.x, s.cursor.y - origin.y];
  const pressed = s.buttons.at(-1);
  if (pressed) {
    c.fillStyle = `${MARK[pressed]}66`;
    c.beginPath();
    c.arc(x, y, 22, 0, 7);
    c.fill();
  }
  c.fillStyle = '#fff';
  c.strokeStyle = '#000';
  c.lineWidth = 1.5;
  c.beginPath();
  for (const [dx, dy] of [[0, 0], [0, 22], [5.5, 17], [9, 25], [13, 23.5], [9.5, 15.5], [16, 15.5]] as const) c.lineTo(x + dx, y + dy);
  c.closePath();
  c.fill();
  c.stroke();
}

function tone(): MediaStreamTrack {
  const audio = new AudioContext();
  const out = audio.createMediaStreamDestination();
  const [osc, gain] = [audio.createOscillator(), audio.createGain()];
  gain.gain.value = 0;
  osc.connect(gain).connect(out);
  osc.start();
  const timer = setInterval(() => gain.gain.setTargetAtTime(Date.now() % 1000 < 150 ? 0.08 : 0, audio.currentTime, 0.01), 50);
  const track = out.stream.getAudioTracks()[0]!;
  const stop = track.stop.bind(track);
  track.stop = () => {
    clearInterval(timer);
    void audio.close();
    stop();
  };
  return track;
}

/** Chromium tells which encoder it uses only to a page that captures something. The device is made up, too; see setSwitches(). */
let capturing: Promise<unknown> | null = null;

/** Takes the place of getDisplayMedia(): a picture that moves and a short beep every second. */
export function fakeStream(display: DisplayPick, withAudio: boolean): MediaStream {
  const { fake } = display;
  if (!fake) throw new Error('no fake display');
  capturing ??= navigator.mediaDevices.getUserMedia({ audio: true }).catch((e) => console.warn('fake device', String(e)));
  const first = display.id === 'fake-1';
  const still = backdrop(fake, first);
  const c = Object.assign(document.createElement('canvas'), { width: fake.width, height: fake.height }).getContext('2d')!;
  const track = new MediaStreamTrackGenerator({ kind: 'video' });
  const writer = track.writable.getWriter();
  let shown = '';
  const timer = setInterval(() => {
    if (track.readyState === 'ended') return clearInterval(timer);
    // Like the real thing: no new frame while nothing changes. The caret blinks on.
    let now = performance.timeOrigin + performance.now();
    const clicks = state?.text.startsWith('&');
    if (clicks) now = Math.floor(now) - Math.max(0, (Math.floor(now) % CLICK_MS) - CLICK_MOVES_MS);
    const look = clicks ? String(now) : state?.paused ? JSON.stringify([state, inks.get(display.id)?.version, Math.floor(now / 500)]) : '';
    if (look && look === shown) return;
    // A frame that nobody has taken yet would only add delay.
    if ((writer.desiredSize ?? 0) <= 0) return;
    shown = look;
    c.drawImage(still, 0, 0);
    if (state) {
      dynamic(c, first, state, state.paused ? Math.floor(now / 500) * 500 : now);
      inks.get(display.id)?.paint(c, fake.width, fake.height, Date.now());
      pointer(c, state, fake);
    }
    void writer.write(new VideoFrame(c.canvas, { timestamp: performance.now() * 1000 })).catch(() => {});
  }, 1000 / FPS);
  return new MediaStream([track, ...(withAudio ? [tone()] : [])]);
}
