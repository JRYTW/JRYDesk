// Development only: the controller window with a pretend main process and the pretend PC of host.ts.
// Open http://localhost:5199/demo/desktop.html (password "demo"; ?pw=demo logs in at once, ?old is a PC of 2.0, ?limit ends after 6 minutes,
// ?look={"palette":"plum","theme":"dark"}). In the console: demo.heard.look({…}), demo.heard.full(true).
import type { DeskBridge, DeskClip, DeskDisk, DeskInfo, LocalClip, TunnelEvent, TunnelRule } from '../src/desktop/bridge.ts';
import { mountDesk } from '../src/desktop/mount.tsx';
import { DEFAULT_LOOK, readLook, type Look } from '@jrydesk/paper';
import { FEATURES_SHOWN, DemoHost, pc } from './host.ts';

const q = new URLSearchParams(location.search);
const pw = q.get('pw');
const host = new DemoHost({ password: 'demo', acceptDelayMs: 1500, name: 'STUDIO-PC', helpers: 1, features: q.has('old') ? [] : FEATURES_SHOWN, ...(q.has('offline') ? { refuse: 'host-offline' as const } : {}) });
const calls: [string, unknown?][] = [];
const heard: { clipboard?: (t: string) => void; full?: (on: boolean) => void; clip?: (c: LocalClip | null) => void; tunnel?: (e: TunnelEvent) => void; look?: (l: Look) => void } = {};
const note = (name: string) => async (arg?: unknown) => void calls.push([name, arg]);
const info: DeskInfo = {
  server: 'https://desk.example.com', hostId: '123456789', name: '書房電腦', deviceName: 'LAPTOP', deviceId: 'demo-device-0123456789', token: null, prefs: '', member: !q.has('free'), out: q.has('out'), locales: [...navigator.languages],
  look: q.has('look') ? readLook(JSON.parse(q.get('look')!)) : DEFAULT_LOOK, ...(pw ? { password: pw } : {}),
  ...(q.has('offline') ? { wake: { macs: ['02:00:00:00:00:01'], broadcasts: ['192.168.1.255'], key: 'demo_wake_key_demo_wake_key_demo_wake_key_0' } } : {}),
};

let jobs = 0;
const names = new Map<number, string>();
const parts = new Map<string, { offset: number; stamp: string }>();
let open = '';
const disk: DeskDisk = {
  begin: async (o) => (calls.push(['disk.begin', o]), names.set(++jobs, o.name), jobs),
  part: async (job, rel) => parts.get(`${job}/${rel}`) ?? null,
  open: async (job, rel, o) => void (calls.push(['disk.open', rel]), parts.set((open = `${job}/${rel}`), { offset: o.offset, stamp: o.stamp })),
  write: async (_job, data) => void (parts.get(open)!.offset += data.length),
  close: note('disk.close'), mkdir: note('disk.mkdir'), finish: async (job) => names.get(job)!, discard: note('disk.discard'),
};
const clip: DeskClip = {
  onChange: (fn) => void (heard.clip = fn),
  // Slow enough to see the progress and to press cancel.
  read: async (_id, _index, _offset, length) => (await new Promise((r) => setTimeout(r, 60)), new Uint8Array(length)),
  put: async (job, kind) => (calls.push(['clip.put', { job, kind }]), true),
};
const listening = new Set<number>();
let rules: TunnelRule[] = [];
const bridge: DeskBridge = {
  desks: async () => [], go: async () => null,
  info: async () => info, connected: note('connected'), saveToken: note('saveToken'), savePrefs: note('savePrefs'),
  onClipboard: (fn) => void (heard.clipboard = fn), writeClipboard: note('writeClipboard'),
  setFullscreen: async (on) => (calls.push(['setFullscreen', on]), heard.full?.(on)), onFullscreen: (fn) => void (heard.full = fn), onLeave: () => {},
  showDownloads: note('showDownloads'), setTitle: async (t) => (calls.push(['setTitle', t]), void (document.title = t)), close: note('close'),
  onLook: (fn) => void (heard.look = fn), badge: async () => `${'demo'.repeat(6)}.${'s'.repeat(86)}`, pass: async () => null, openAccount: note('openAccount'), savePresence: note('savePresence'),
  saveWake: note('saveWake'), saveWallpaper: note('saveWallpaper'), wake: note('wake'), saveLan: async (lan) => (calls.push(['saveLan', lan]), null), disk, clip,
  print: async (job: number) => (calls.push(['print', job]), true),
  record: { begin: async () => 1, write: async (_id: number, data: Uint8Array) => void calls.push(['record.write', data.length]), finish: async () => '錄影 2026-12-23 10.30.00.mp4', show: note('record.show') },
  tunnel: {
    rules: async () => rules, saveRules: async (r: TunnelRule[]) => void (rules = r),
    listen: async (port: number) => (port === 80 ? ('in-use' as const) : (listening.add(port), 'ok' as const)), unlisten: async (port: number) => void listening.delete(port),
    onEvent: (fn: (e: TunnelEvent) => void) => void (heard.tunnel = fn),
    credit: note('tunnel.credit'), write: async (_c: number, data: Uint8Array) => void calls.push(['tunnel.write', data.length]), end: note('tunnel.end'), close: note('tunnel.close'),
  },
};
if (q.has('limit')) host.limitMs = 6 * 60_000;
const session = mountDesk(bridge, info, { openSocket: host.openSocket, createPeer: (iceServers) => new RTCPeerConnection({ iceServers }) });
/** As if this PC had copied files. */
const copy = (kind: LocalClip['kind'] = 'files', size = 8_000_000) =>
  heard.clip?.({ id: `local-${Date.now()}`, kind, name: kind === 'image' ? '圖片.png' : '簡報.pptx', size, items: [{ rel: kind === 'image' ? '圖片.png' : '簡報.pptx', size, dir: false }] });
Object.assign(window, { demo: { host, pc, calls, heard, session, copy } });
