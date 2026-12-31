// Development only: a pretend PC that streams a canvas over loopback WebRTC.
import {
  CHANNEL, FEATURES, TUNNEL, decodeTunnel, encodeTunnel, parseControlFromClient, parseInput, randomToken,
  type ControlFromClient, type ControlFromHost, type DeskPlace, type InputMessage, type Offer, type PeerFromClient, type Permissions, type Person,
} from '@jrydesk/protocol';
import { FakeFiles } from './fake-files.ts';
import { FakeHost } from './fake-host.ts';

/** ?phone: it is a phone. */
const phone = new URLSearchParams(location.search).has('phone');
const W = 1920;
const H = phone ? 864 : 1080;
export const FEATURES_SHOWN = FEATURES.filter((f) => f !== 'touch' || phone);
const canvas = document.createElement('canvas');
canvas.width = W;
canvas.height = H;
const g = canvas.getContext('2d')!;
export const pc = { x: 0.5, y: 0.5, down: false, typed: '', scroll: 0, win: { x: 520, y: 220 }, log: [] as string[], where: 'user' as DeskPlace, clip: '' };
type Draw = Extract<ControlFromClient, { t: 'draw' }>;
let strokes: Draw[] = [];
/** The video of a real PC is behind by about this much. */
const LAG_MS = 180;

function lockScreen() {
  g.fillStyle = '#123';
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.font = '150px sans-serif';
  g.fillText(new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }), W / 2, 420);
  g.font = '44px sans-serif';
  g.fillText({ lock: '已鎖定', login: '登入', secure: '是否允許這個 App 變更你的裝置？', user: '' }[pc.where], W / 2, 640);
  g.textAlign = 'start';
}

function draw() {
  if (pc.where !== 'user') return lockScreen();
  g.fillStyle = '#27506b';
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#326583';
  for (let i = 0; i < 6; i++) g.fillRect(60, 60 + i * 130, 72, 72);
  const w = pc.win;
  g.fillStyle = '#f7f9fa';
  g.fillRect(w.x, w.y, 960, 600);
  g.fillStyle = '#dfe6ea';
  g.fillRect(w.x, w.y, 960, 48);
  g.fillStyle = '#1d2b33';
  g.font = '24px sans-serif';
  g.fillText('記事本', w.x + 20, w.y + 33);
  g.font = '30px sans-serif';
  (pc.typed || '在這裡輸入').split('\n').slice(-6).forEach((l, i) => g.fillText(l, w.x + 30, w.y + 110 + i * 44 - pc.scroll % 44));
  g.font = '20px monospace';
  g.fillStyle = '#60747f';
  pc.log.slice(-6).forEach((l, i) => g.fillText(l, w.x + 30, w.y + 440 + i * 26));
  g.fillStyle = '#16262f';
  g.fillRect(0, H - 56, W, 56);
  g.fillStyle = '#fff';
  g.font = '22px sans-serif';
  g.fillText(new Date().toLocaleTimeString('zh-TW'), W - 190, H - 20);
  if (pc.clip) g.fillText(`剪貼簿：${pc.clip}`, 40, H - 20);
  g.lineCap = g.lineJoin = 'round';
  for (const s of strokes) {
    g.globalAlpha = s.width >= 0.02 ? 0.4 : 1;
    g.strokeStyle = s.color;
    g.lineWidth = s.width * H;
    g.beginPath();
    for (let i = 0; i < s.points.length; i += 2) g.lineTo(s.points[i]! * W, s.points[i + 1]! * H);
    if (s.points.length === 2) g.lineTo(s.points[0]! * W, s.points[1]! * H);
    g.stroke();
  }
  g.globalAlpha = 1;
  const cx = pc.x * W;
  const cy = pc.y * H;
  g.beginPath();
  g.moveTo(cx, cy);
  g.lineTo(cx, cy + 34);
  g.lineTo(cx + 9, cy + 26);
  g.lineTo(cx + 24, cy + 24);
  g.closePath();
  g.fillStyle = pc.down ? '#f0b23c' : '#fff';
  g.strokeStyle = '#000';
  g.lineWidth = 2;
  g.fill();
  g.stroke();
}

function input(m: InputMessage) {
  pc.log.push(JSON.stringify(m).slice(0, 80));
  const from = { x: pc.x, y: pc.y };
  if ('x' in m && m.x !== undefined && m.y !== undefined) Object.assign(pc, { x: m.x, y: m.y });
  if (m.t === 'rel') Object.assign(pc, { x: Math.min(1, Math.max(0, pc.x + m.dx / W)), y: Math.min(1, Math.max(0, pc.y + m.dy / H)) });
  if (pc.down) {
    pc.win.x += (pc.x - from.x) * W;
    pc.win.y += (pc.y - from.y) * H;
  }
  if (m.t === 'btn' && m.b === 'left') pc.down = m.down;
  if (m.t === 'release') pc.down = false;
  if (m.t === 'wheel') pc.scroll += m.dy / 4;
  if (m.t === 'text') pc.typed += m.s;
  if (m.t === 'combo' && m.codes[0] === 'Enter') pc.typed += '\n';
  if (m.t === 'combo' && m.codes[0] === 'Backspace') pc.typed = [...pc.typed].slice(0, -1).join('');
}

/** A small picture with a gradient, as PNG. */
async function picture(): Promise<Uint8Array> {
  const c = document.createElement('canvas');
  Object.assign(c, { width: 640, height: 400 });
  const p = c.getContext('2d')!;
  const fill = p.createLinearGradient(0, 0, 640, 400);
  fill.addColorStop(0, '#ff8552');
  fill.addColorStop(1, '#0f6a58');
  p.fillStyle = fill;
  p.fillRect(0, 0, 640, 400);
  const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}
const PDF = new TextEncoder().encode(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>>>>>endobj
4 0 obj<</Length 45>>stream
BT /F 24 Tf 60 100 Td (JRYDesk demo) Tj ET
endstream endobj
trailer<</Root 1 0 R>>`);

function demoFiles(): FakeFiles {
  const f = new FakeFiles('下載\\JRYDesk');
  for (const dir of ['桌面', '下載', '文件', '系統 (C:)', '下載\\JRYDesk', '文件\\專案資料', '文件\\專案資料\\空資料夾', '文件\\專案資料\\圖面']) f.disk.set(dir, null);
  f.disk.set('文件\\報價單 2026-12 最終版（客戶確認後修改）.pdf', PDF);
  f.disk.set('文件\\會議紀錄.txt', 640);
  f.disk.set('文件\\螢幕錄影.mp4', 60_000_000);
  f.disk.set('文件\\備份.vhdx', 3_000_000_000);
  for (let i = 1; i < 25; i++) f.disk.set(`文件\\專案資料\\圖面\\平面圖 ${i}.dwg`, i * 150_000);
  return f;
}

export class DemoHost extends FakeHost {
  readonly files = demoFiles();
  private peer: RTCPeerConnection | null = null;
  private ending: ReturnType<typeof setTimeout> | undefined;
  private stream = canvas.captureStream(30);
  control: RTCDataChannel | null = null;
  /** As the free plan does. */
  limitMs: number | null = null;
  permissions: Permissions = this.o.permissions;
  people: Person[] = [{ id: 'me', name: '這台裝置', input: true, recording: false }];

  say(m: ControlFromHost) {
    if (this.control?.readyState === 'open') this.control.send(JSON.stringify(m));
  }

  // ------------------------------------------- things to try from the console

  allow(patch: Partial<Permissions>) {
    this.permissions = { ...this.permissions, ...patch };
    this.say({ t: 'permissions', permissions: this.permissions });
  }
  join(name = '客廳 iPad', recording = false) {
    this.people = [...this.people.filter((p) => p.name !== name), { id: name.length + '-other', name, input: true, recording }];
    this.say({ t: 'people', you: 'me', people: this.people });
  }
  show(where: DeskPlace, service = true) {
    pc.where = where;
    this.say({ t: 'desk', where, service });
  }
  private propose(kind: Offer['kind'], name: string, parts: [string, Uint8Array | null][]) {
    const offer: Offer = {
      id: randomToken(12), kind, name, size: parts.reduce((n, [, d]) => n + (d?.length ?? 0), 0),
      items: parts.map(([rel, d]) => ({ rel, size: d?.length ?? 0, dir: d === null })),
    };
    this.files.offers.set(offer.id, { offer, data: parts.map(([, d]) => d ?? new Uint8Array()) });
    this.say({ t: 'offer', offer });
  }
  async copyPicture() {
    const png = await picture();
    this.propose('image', '圖片.png', [['圖片.png', png]]);
  }
  copyFiles() {
    this.propose('files', '照片', [['照片', null], ['照片/海邊.jpg', new Uint8Array(400_000)], ['照片/山.jpg', new Uint8Array(900_000)]]);
  }
  print() {
    this.propose('print', '請款單.pdf', [['請款單.pdf', PDF]]);
  }
  /** As when someone signs in to Windows. */
  handoff() {
    pc.where = 'user';
    this.say({ t: 'bye', reason: 'handoff' });
  }
  limit(ms: number | null) {
    this.say({ t: 'limit', leftMs: ms });
    clearTimeout(this.ending);
    if (ms !== null) this.ending = setTimeout(() => this.say({ t: 'bye', reason: 'time-limit' }), ms);
  }
  drop() {
    this.peer?.close();
    this.dropSocket();
  }

  // ------------------------------------------------------------------------

  protected override async onAuthenticated() {
    this.peer?.close();
    const peer = (this.peer = new RTCPeerConnection());
    peer.addTrack(this.stream.getVideoTracks()[0]!, this.stream);
    peer.onicecandidate = (e) =>
      this.relay({ t: 'ice', candidate: e.candidate ? { candidate: e.candidate.candidate, sdpMid: e.candidate.sdpMid, sdpMLineIndex: e.candidate.sdpMLineIndex } : null });

    const inp = peer.createDataChannel(CHANNEL.input);
    inp.onmessage = (e) => {
      const m = parseInput(e.data);
      if (!m) throw new Error(`invalid input: ${e.data}`);
      input(m);
    };
    const control = (this.control = peer.createDataChannel(CHANNEL.control));
    control.onopen = () => {
      this.say({
        t: 'welcome', hostName: this.o.name, quality: 'balanced', activeDisplayId: 'a', permissions: this.permissions, features: [...this.o.features],
        displays: [{ id: 'a', name: '內建螢幕', width: W, height: H, primary: true }, { id: 'b', name: 'DELL U2720Q', width: 3840, height: 2160, primary: false }],
      });
      const token = randomToken();
      this.o.tokens.add(token);
      this.say({ t: 'token', token, expiresAt: Date.now() + 600_000, persistent: false });
      if (this.o.features.includes('people')) this.say({ t: 'people', you: 'me', people: this.people });
      if (this.o.features.includes('presence')) this.say({ t: 'presence', key: '1'.repeat(43) });
      if (this.limitMs !== null) this.limit(this.limitMs);
      if (this.o.features.includes('wake')) this.say({ t: 'wake', wake: { macs: ['02:00:00:00:00:01'], broadcasts: ['192.168.1.255'], key: 'demo_wake_key_demo_wake_key_demo_wake_key_0' } });
    };
    control.onmessage = (e) => {
      const m = parseControlFromClient(e.data);
      if (!m) throw new Error(`invalid control: ${e.data}`);
      this.onControl(m);
    };
    const cursor = setInterval(() => (control.readyState === 'closed' ? clearInterval(cursor) : this.say({ t: 'cursor', x: pc.x, y: pc.y, inside: true })), 50);
    const file = peer.createDataChannel(CHANNEL.file);
    file.binaryType = 'arraybuffer';
    file.onmessage = (e) => this.files.onMessage(e.data);
    this.files.attach(file);
    if (this.o.features.includes('tunnel')) this.echoTunnel(peer.createDataChannel(CHANNEL.tunnel));

    await peer.setLocalDescription(await peer.createOffer());
    this.offer(peer.localDescription!.sdp);
  }

  private onControl(m: ControlFromClient) {
    switch (m.t) {
      case 'ping':
        return this.say({ t: 'pong', id: m.id });
      case 'chat':
        return void setTimeout(() => this.say({ t: 'chat', text: '收到，我看一下。', at: Date.now() }), 700);
      case 'trust': {
        const token = randomToken();
        this.o.tokens.add(token);
        return this.say({ t: 'token', token, expiresAt: null, persistent: true });
      }
      case 'set-quality':
        return this.say({ t: 'quality', quality: m.quality });
      case 'clipboard':
        return void (pc.clip = m.text);
      case 'clip-set': {
        const clip = this.files.clips.get(m.id);
        if (clip) pc.clip = [...clip.keys()].join('、');
        return this.say({ t: 'clip-done', id: m.id, ok: clip !== undefined });
      }
      case 'privacy':
        return void setTimeout(() => this.say({ t: 'privacy', on: m.on }), 300);
      case 'recording':
        this.people = this.people.map((p) => (p.id === 'me' ? { ...p, recording: m.on } : p));
        return this.say({ t: 'people', you: 'me', people: this.people });
      case 'system':
        pc.log.push(`system ${m.action}`);
        if (m.action === 'lock') this.show('lock');
        else if (m.action === 'sas' && pc.where !== 'user') this.show('user');
        return;
      case 'draw':
        return void setTimeout(() => {
          const old = strokes.find((s) => s.id === m.id);
          if (old) old.points.push(...m.points);
          else if (m.points.length) strokes.push({ ...m, points: [...m.points] });
        }, LAG_MS);
      case 'draw-undo':
        return void setTimeout(() => strokes.pop(), LAG_MS);
      case 'draw-clear':
        return void setTimeout(() => (strokes = []), LAG_MS);
    }
  }

  /** Sends back whatever comes in, one window at a time. Port 1 refuses. */
  private echoTunnel(ch: RTCDataChannel) {
    ch.binaryType = 'arraybuffer';
    ch.onmessage = (e) => {
      const f = decodeTunnel(e.data as ArrayBuffer);
      if (!f) throw new Error('invalid tunnel frame');
      if (f.op === TUNNEL.open) {
        const { port } = JSON.parse(new TextDecoder().decode(f.payload)) as { port: number };
        ch.send(port === 1 ? encodeTunnel(f.id, TUNNEL.close, new TextEncoder().encode('refused')) : encodeTunnel(f.id, TUNNEL.opened));
      } else if (f.op === TUNNEL.data) {
        const credit = new Uint8Array(4);
        new DataView(credit.buffer).setUint32(0, f.payload.length);
        ch.send(encodeTunnel(f.id, TUNNEL.credit, credit));
        ch.send(encodeTunnel(f.id, TUNNEL.data, f.payload));
      } else if (f.op === TUNNEL.end) ch.send(encodeTunnel(f.id, TUNNEL.close, new TextEncoder().encode('done')));
    };
  }

  protected override onPeerMessage(m: PeerFromClient) {
    if (m.t === 'sdp') void this.peer?.setRemoteDescription({ type: 'answer', sdp: m.sdp });
    if (m.t === 'ice' && m.candidate) void this.peer?.addIceCandidate(m.candidate);
  }
  protected override onLeft() {
    this.peer?.close();
    this.peer = null;
  }
}

setInterval(draw, 33);
