import { DEFAULT_LOOK } from '@jrydesk/paper';
import { MAX_CLIPBOARD_CHARS, TUNNEL, TUNNEL_DATA_BYTES, TUNNEL_WINDOW, decodeTunnel, encodeTunnel } from '@jrydesk/protocol';
import { describe, expect, it, vi } from 'vitest';
import type { DeskInfo, LocalClip, TunnelEvent, TunnelRule } from '../src/desktop/bridge.ts';
import { ClipboardLink } from '../src/desktop/clipboard.ts';
import { DeskKeyboard, type KeyInput, type KeyStep } from '../src/desktop/keys.ts';
import { PasteLink, type PasteKeys } from '../src/desktop/paste.ts';
import { deskStorage } from '../src/desktop/storage.ts';
import { buttonSteps, wheelSteps } from '../src/input/mouse.ts';
import { TunnelClient } from '../src/session/tunnel.ts';

const key = (code: string, o: Partial<KeyInput> & { altGraph?: boolean } = {}): KeyInput => ({
  code, key: 'x', repeat: false, timeStamp: 0, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
  getModifierState: () => o.altGraph === true, ...o,
});
const show = (steps: KeyStep[]) => steps.map((s) => ('text' in s ? s.text : `${s.down ? '+' : '-'}${s.code}`)).join(' ');

describe('desktop keyboard', () => {
  it('sends keys as they are: Win stays Win, right stays right', () => {
    const k = new DeskKeyboard();
    expect(show(k.down(key('MetaLeft', { metaKey: true })))).toBe('+MetaLeft');
    expect(show(k.down(key('KeyE', { metaKey: true })))).toBe('+KeyE');
    expect(show(k.up(key('KeyE')))).toBe('-KeyE');
    expect(show(k.up(key('MetaLeft')))).toBe('-MetaLeft');
    for (const c of ['ControlRight', 'NumpadEnter', 'CapsLock', 'IntlBackslash', 'F13', 'ContextMenu']) {
      expect(show([...k.down(key(c, { ctrlKey: c === 'ControlRight' })), ...k.up(key(c))])).toBe(`+${c} -${c}`);
    }
  });
  it('sends the physical key while the input method of this PC is busy', () => {
    const k = new DeskKeyboard();
    expect(show(k.down(key('KeyA', { key: 'Process' })))).toBe('+KeyA');
  });
  it('repeats held keys, but not keys that were pressed in another window', () => {
    const k = new DeskKeyboard();
    expect(show(k.down(key('Enter', { repeat: true })))).toBe('');
    k.down(key('KeyA'));
    expect(show(k.down(key('KeyA', { repeat: true })))).toBe('+KeyA');
    expect(show(k.up(key('Enter')))).toBe('');
  });
  it('takes back the Ctrl that Windows invents for AltGr, repeats included', () => {
    const k = new DeskKeyboard();
    expect(show(k.down(key('ControlLeft', { ctrlKey: true, timeStamp: 100 })))).toBe('+ControlLeft');
    expect(show(k.down(key('AltRight', { key: 'AltGraph', altGraph: true, timeStamp: 100 })))).toBe('-ControlLeft +AltRight');
    expect(show(k.down(key('ControlLeft', { repeat: true, altGraph: true, timeStamp: 600 })))).toBe('');
    expect(show(k.down(key('AltRight', { repeat: true, altGraph: true, timeStamp: 600 })))).toBe('+AltRight');
    expect(show(k.down(key('KeyQ', { key: '@', altGraph: true, timeStamp: 700 })))).toBe('+KeyQ');
    expect(show([...k.up(key('KeyQ')), ...k.up(key('ControlLeft')), ...k.up(key('AltRight'))])).toBe('-KeyQ -AltRight');
  });
  it('leaves a Ctrl alone that was pressed before the right Alt', () => {
    const k = new DeskKeyboard();
    k.down(key('ControlLeft', { ctrlKey: true, timeStamp: 100 }));
    expect(show(k.down(key('AltRight', { ctrlKey: true, altKey: true, timeStamp: 400 })))).toBe('+AltRight');
  });
  it('lets go of modifiers whose keyup was lost', () => {
    const k = new DeskKeyboard();
    k.down(key('MetaLeft', { metaKey: true }));
    k.down(key('ShiftRight', { shiftKey: true, metaKey: true }));
    expect(show(k.down(key('KeyA')))).toBe('-ShiftRight -MetaLeft +KeyA');
    k.down(key('AltLeft', { altKey: true }));
    expect(show(k.sync(key('')))).toBe('-AltLeft');
  });
  it('completes keys of which Windows reports only one half', () => {
    const k = new DeskKeyboard();
    expect(show(k.up(key('PrintScreen')))).toBe('+PrintScreen -PrintScreen');
    expect(show(k.down(key('Lang1')))).toBe('+Lang1 -Lang1');
    expect(show(k.up(key('Lang1')))).toBe('');
  });
  it('types characters without a key, and ignores nonsense', () => {
    const k = new DeskKeyboard();
    expect(k.down(key('', { key: '😀' }))).toEqual([{ text: '😀' }]);
    expect(k.down(key('', { key: 'Unidentified' }))).toEqual([]);
    expect(k.down(key('Unidentified'))).toEqual([]);
  });
});

describe('mouse', () => {
  it('finds every button that changed, also while another one is held', () => {
    expect(buttonSteps(0, 1)).toEqual([{ b: 'left', down: true }]);
    expect(buttonSteps(1, 3)).toEqual([{ b: 'right', down: true }]);
    expect(buttonSteps(3, 4)).toEqual([{ b: 'left', down: false }, { b: 'right', down: false }, { b: 'middle', down: true }]);
    expect(buttonSteps(8, 16)).toEqual([{ code: 'BrowserBack', down: false }, { code: 'BrowserForward', down: true }]);
    expect(buttonSteps(5, 5)).toEqual([]);
  });
  it('keeps notches, fractions of them and the direction', () => {
    const w = (o: object) => wheelSteps({ deltaX: 0, deltaY: 0, deltaMode: 0, shiftKey: false, ...o }, true);
    expect(w({ deltaY: 80, wheelDeltaY: -120, wheelDeltaX: 0 })).toEqual({ dx: -0, dy: 120 });
    expect(w({ deltaY: -4, wheelDeltaY: 5, wheelDeltaX: 0 }).dy).toBe(-5);
    expect(w({ deltaX: 100, wheelDeltaX: -120, wheelDeltaY: 0 }).dx).toBe(120);
    expect(w({ deltaX: 100, wheelDeltaX: -120, wheelDeltaY: 0, shiftKey: true })).toEqual({ dx: 0, dy: 120 });
    expect(wheelSteps({ deltaX: 0, deltaY: 100, deltaMode: 0, shiftKey: false, wheelDeltaY: -400 }, false).dy).toBe(120);
  });
});

describe('clipboard', () => {
  function pair() {
    // Two PCs that both report every change of their clipboard, whoever caused it.
    const s = { allowed: true, online: true, sent: [] as string[], written: [] as string[], long: 0 };
    const link = new ClipboardLink({
      send: (t) => (s.online ? (s.sent.push(t), true) : false),
      write: (t) => {
        s.written.push(t);
        link.local(t.replace(/\n/g, '\r\n'));
      },
      allowed: () => s.allowed,
      tooLong: () => s.long++,
    });
    return { s, link };
  }
  it('does not send back what it has just received, line endings aside', () => {
    const { s, link } = pair();
    link.remote('a\nb');
    link.remote('a\r\nb');
    expect(s).toMatchObject({ written: ['a\nb'], sent: [] });
  });
  it('does not write back what it has just sent', () => {
    const { s, link } = pair();
    link.local('x\r\ny');
    link.remote('x\ny');
    expect(s).toMatchObject({ sent: ['x\ny'], written: [] });
  });
  it('carries the same text again after another one in between', () => {
    const { s, link } = pair();
    link.local('one');
    link.remote('two');
    link.local('one');
    expect(s.sent).toEqual(['one', 'one']);
  });
  it('moves nothing without permission, and the last text once it is given', () => {
    const { s, link } = pair();
    s.allowed = false;
    link.local('old');
    link.local('new');
    link.remote('theirs');
    expect(s).toMatchObject({ sent: [], written: [] });
    s.allowed = true;
    link.flush();
    link.flush();
    expect(s.sent).toEqual(['new']);
  });
  it('keeps a text that could not be sent for the next connection', () => {
    const { s, link } = pair();
    s.online = false;
    link.local('later');
    s.online = true;
    link.flush();
    expect(s.sent).toEqual(['later']);
  });
  it('sends no empty and no overlong text', () => {
    const { s, link } = pair();
    link.local('');
    link.local('x'.repeat(MAX_CLIPBOARD_CHARS + 1));
    expect(s).toMatchObject({ sent: [], long: 1 });
  });
});

describe('storage behind the bridge', () => {
  const token = { token: 'A'.repeat(43), expiresAt: null, verified: true };
  const info: DeskInfo = {
    server: 'https://desk.example.com', hostId: '482915037', name: '書房', deviceName: 'STUDIO-PC', deviceId: 'device_id-0123456789', token, member: true, out: false, prefs: '{"actualSize":true}',
    look: { ...DEFAULT_LOOK, palette: 'plum' }, locales: ['ja-JP'],
  };
  const rig = (o: Partial<DeskInfo> = {}) => {
    const bridge = { saveToken: vi.fn(async () => {}), savePrefs: vi.fn(async () => {}), saveWake: vi.fn(async () => {}), saveWallpaper: vi.fn(async () => {}), savePresence: vi.fn(async (_key: string) => {}) };
    return { bridge, storage: deskStorage({ ...info, ...o }, bridge) };
  };
  it('starts from what the main process knows, without writing anything back', () => {
    const { bridge, storage } = rig();
    expect(storage.deviceId).toBe(info.deviceId);
    expect(storage.token('trusted', info.hostId)).toEqual(token);
    expect(storage.prefs()).toMatchObject({ actualSize: true, syncClipboard: true });
    expect(storage.hosts()).toMatchObject([{ id: info.hostId, name: '書房' }]);
    expect(bridge.saveToken).not.toHaveBeenCalled();
    expect(bridge.savePrefs).not.toHaveBeenCalled();
  });
  it('takes the look from the main window, whatever it saved itself', () => {
    const { bridge, storage } = rig({ prefs: '{"actualSize":true,"look":{"palette":"ocean"}}' });
    expect(storage.prefs().look).toEqual(info.look);
    expect(storage.prefs().actualSize).toBe(true);
    expect(bridge.savePrefs).not.toHaveBeenCalled();
  });
  it('hands over the presence key once', () => {
    const { bridge, storage } = rig();
    const key = 'k'.repeat(43);
    storage.updateHost(info.hostId, { presence: key });
    storage.updateHost(info.hostId, { favorite: true });
    expect(bridge.savePresence.mock.calls).toEqual([[key]]);
  });
  it('hands over a new trusted login and forgets a refused one', () => {
    const { bridge, storage } = rig({ token: null });
    expect(storage.token('trusted', info.hostId)).toBeNull();
    storage.setToken('trusted', info.hostId, token);
    expect(bridge.saveToken).toHaveBeenLastCalledWith(token);
    storage.setToken('trusted', info.hostId, null);
    expect(bridge.saveToken).toHaveBeenLastCalledWith(null);
    expect(bridge.saveToken).toHaveBeenCalledTimes(2);
  });
  it('keeps the short-lived token of a session to itself', () => {
    const { bridge, storage } = rig();
    storage.setToken('resume', info.hostId, token);
    storage.active = info.hostId;
    expect(bridge.saveToken).not.toHaveBeenCalled();
    expect(storage.token('resume', info.hostId)).toEqual(token);
  });
  it('saves preferences, and survives damaged ones', () => {
    const { bridge, storage } = rig({ prefs: '{oops' });
    expect(storage.prefs().actualSize).toBe(false);
    storage.setPrefs({ syncClipboard: false });
    expect(JSON.parse((bridge.savePrefs.mock.calls[0] as unknown[])[0] as string)).toMatchObject({ syncClipboard: false });
  });
});

describe('pasting pictures and files', () => {
  const clip = (id: string): LocalClip => ({ id, kind: 'files', name: `${id}.txt`, size: 3, items: [{ rel: `${id}.txt`, size: 3, dir: false }] });
  const press = (code: string, o: object = {}) => ({ code, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, repeat: false, ...o });
  const V = press('KeyV', { ctrlKey: true });
  const rig = (auto = 0) => {
    const s = { allowed: true, puts: [] as string[], pasted: [] as PasteKeys[], arrived: [] as string[], failed: [] as string[], answer: (_: boolean | null) => {} };
    const link = new PasteLink({
      auto,
      clip: { read: async () => new Uint8Array(3) }, allowed: () => s.allowed,
      put: (_kind, name) => (s.puts.push(name), new Promise((r) => (s.answer = r))),
      paste: (k) => s.pasted.push(k), arrived: (c) => s.arrived.push(c.id), failed: (c) => s.failed.push(c.id),
    });
    const answer = async (v: boolean | null) => (s.answer(v), await new Promise((r) => setTimeout(r)));
    return { s, link, answer };
  };
  it('sends what is small as soon as it is copied, and a paste meanwhile waits for it', async () => {
    const { s, link, answer } = rig(1000);
    link.local(clip('a'));
    expect(s.puts).toEqual(['a.txt']);
    expect(link.key(V)).toBe(true);
    await answer(true);
    expect(s).toMatchObject({ pasted: [['Control', 'KeyV']], arrived: [], failed: [] });
    link.local(clip('b'));
    await answer(false);
    expect(s.failed).toEqual([]);
    expect(link.key(V)).toBe(true);
    await answer(false);
    expect(s.failed).toEqual(['b']);
  });
  it('holds Ctrl+V back until the files are there, and sends them once', async () => {
    const { s, link, answer } = rig();
    link.local(clip('a'));
    expect(s.puts).toEqual([]);
    expect(link.key(press('ControlLeft', { ctrlKey: true }))).toBe(false);
    expect(link.key(V)).toBe(true);
    expect(link.key({ ...V, repeat: true })).toBe(true);
    await answer(true);
    expect(s).toMatchObject({ puts: ['a.txt'], pasted: [['Control', 'KeyV']], arrived: [] });
    expect(link.key(V)).toBe(false);
  });
  it('knows Shift+Insert, and leaves other keys alone', async () => {
    const { s, link, answer } = rig();
    link.local(clip('a'));
    for (const k of [press('KeyC', { ctrlKey: true }), press('KeyV'), press('KeyV', { ctrlKey: true, altKey: true }), press('KeyV', { ctrlKey: true, shiftKey: true }), press('Insert')]) expect(link.key(k)).toBe(false);
    expect(link.key(press('Insert', { shiftKey: true }))).toBe(true);
    await answer(true);
    expect(s.pasted).toEqual([['Shift', 'Insert']]);
  });
  it('does not paste when the user has gone on meanwhile', async () => {
    for (const go of [(l: PasteLink) => void l.key(press('KeyA')), (l: PasteLink) => l.click()]) {
      const { s, link, answer } = rig();
      link.local(clip('a'));
      link.key(V);
      go(link);
      await answer(true);
      expect(s).toMatchObject({ pasted: [], arrived: ['a'] });
    }
  });
  it('pastes what is on the other PC when that was copied later, or when nothing may be sent', () => {
    const { s, link } = rig();
    link.local(clip('a'));
    link.remote();
    expect(link.key(V)).toBe(false);
    link.local(clip('b'));
    s.allowed = false;
    expect(link.key(V)).toBe(false);
    s.allowed = true;
    link.local(null);
    expect(link.key(V)).toBe(false);
    expect(s.puts).toEqual([]);
  });
  it('pastes the newest thing when that was copied while the one before was on its way', async () => {
    for (const first of [true, false]) {
      const { s, link, answer } = rig();
      link.local(clip('a'));
      link.key(V);
      link.local(clip('b'));
      link.key(V);
      await answer(first);
      expect(s).toMatchObject({ puts: ['a.txt', 'b.txt'], pasted: [], failed: [] });
      await answer(true);
      expect(s).toMatchObject({ pasted: [['Control', 'KeyV']], arrived: [] });
      expect(link.key(V)).toBe(false);
    }
  });
  it('reports a failure, but no cancelling, and can try again', async () => {
    const { s, link, answer } = rig();
    link.local(clip('a'));
    link.key(V);
    await answer(false);
    expect(s).toMatchObject({ failed: ['a'], pasted: [] });
    link.key(V);
    await answer(null);
    expect(s.failed).toEqual(['a']);
    expect(s.puts).toHaveLength(2);
  });
});

describe('tunnels', () => {
  const RULE: TunnelRule = { id: 'r1', localPort: 8080, host: '192.168.1.20', port: 80, on: true };
  const tick = () => new Promise((r) => setTimeout(r, 2));
  async function rig(rules = [RULE], listen: (port: number) => 'ok' | 'in-use' | 'failed' = () => 'ok') {
    const calls: string[] = [];
    const credits: [number, number][] = [];
    let emit!: (e: TunnelEvent) => void;
    let writes: (() => void)[] | null = null;
    const bridge = {
      rules: async () => rules, saveRules: async () => {}, listen: async (p: number) => (calls.push(`listen ${p}`), listen(p)), unlisten: async (p: number) => void calls.push(`unlisten ${p}`),
      onEvent: (fn: (e: TunnelEvent) => void) => void (emit = fn), credit: async (c: number, n: number) => void credits.push([c, n]),
      write: async (c: number, d: Uint8Array) => {
        calls.push(`write ${c} ${d.length}`);
        if (writes) await new Promise<void>((r) => writes!.push(r));
      },
      end: async (c: number) => void calls.push(`end ${c}`), close: async (c: number) => void calls.push(`close ${c}`),
    };
    const t = new TunnelClient(bridge, () => {});
    const sent: { id: number; op: number; text: string; bytes: number }[] = [];
    const ch = {
      readyState: 'open', bufferedAmount: 0, binaryType: '', bufferedAmountLowThreshold: 0, onmessage: null as ((e: { data: unknown }) => void) | null, onbufferedamountlow: null as (() => void) | null, onopen: null, onclose: null as (() => void) | null,
      send: (d: Uint8Array) => {
        const f = decodeTunnel(d.slice().buffer)!;
        sent.push({ id: f.id, op: f.op, text: new TextDecoder().decode(f.payload), bytes: f.payload.length });
      },
    };
    const remote = async (id: number, op: Parameters<typeof encodeTunnel>[1], payload?: Uint8Array) => (ch.onmessage!({ data: encodeTunnel(id, op, payload).buffer }), await tick());
    await tick();
    t.allow(true);
    t.attach(ch as unknown as RTCDataChannel);
    await tick();
    return { t, ch, calls, credits, sent, remote, emit, hold: () => (writes = []), release: () => writes!.splice(0).forEach((r) => r()) };
  }
  const u32 = (n: number) => new Uint8Array([n >>> 24, n >>> 16, n >>> 8, n]);

  it('listens only while the PC allows it and is connected', async () => {
    const r = await rig([RULE, { ...RULE, id: 'r2', localPort: 81, on: false }, { ...RULE, id: 'r3', localPort: 82 }], (p) => (p === 82 ? 'in-use' : 'ok'));
    expect([...new Set(r.calls)]).toEqual(['listen 8080', 'listen 82']);
    expect(r.t.state.states).toEqual({ r1: 'listening', r2: 'off', r3: 'in-use' });
    r.t.allow(false);
    await tick();
    expect(r.calls.at(-1)).toBe('unlisten 8080');
    expect(r.t.state.states.r1).toBe('off');
  });
  it('carries bytes both ways and gives credit only for what was taken', async () => {
    const r = await rig();
    r.emit({ t: 'open', conn: 5, localPort: 8080 });
    expect(r.sent[0]).toMatchObject({ id: 5, op: TUNNEL.open, text: JSON.stringify({ host: '192.168.1.20', port: 80 }) });
    expect(r.credits).toEqual([]);
    await r.remote(5, TUNNEL.opened);
    await r.remote(5, TUNNEL.opened);
    expect(r.credits).toEqual([[5, TUNNEL_WINDOW]]);
    r.emit({ t: 'data', conn: 5, data: new Uint8Array(TUNNEL_DATA_BYTES * 2 + 1) });
    expect(r.sent.slice(1).map((f) => f.bytes)).toEqual([TUNNEL_DATA_BYTES, TUNNEL_DATA_BYTES, 1]);
    await r.remote(5, TUNNEL.credit, u32(1000));
    expect(r.credits.at(-1)).toEqual([5, 1000]);

    r.hold();
    const n = r.sent.length;
    const blocks = Math.ceil(TUNNEL_WINDOW / 4 / TUNNEL_DATA_BYTES);
    for (let i = 0; i < blocks; i++) await r.remote(5, TUNNEL.data, new Uint8Array(TUNNEL_DATA_BYTES));
    expect(r.sent).toHaveLength(n);
    r.release();
    await tick();
    expect(r.sent.slice(n)).toMatchObject([{ op: TUNNEL.credit, bytes: 4 }]);
    await r.remote(5, TUNNEL.end);
    expect(r.calls.at(-1)).toBe('end 5');
    r.emit({ t: 'close', conn: 5 });
    expect(r.sent.at(-1)).toMatchObject({ op: TUNNEL.close, text: 'done' });
    expect(r.t.state.open.r1).toBe(0);
  });
  it('cuts a PC that sends more than it was given room for', async () => {
    const r = await rig();
    r.emit({ t: 'open', conn: 5, localPort: 8080 });
    await r.remote(5, TUNNEL.opened);
    r.hold();
    const block = new Uint8Array(TUNNEL_DATA_BYTES);
    for (let i = 0; i < TUNNEL_WINDOW / TUNNEL_DATA_BYTES; i++) await r.remote(5, TUNNEL.data, block);
    expect(r.t.state.open.r1).toBe(1);
    await r.remote(5, TUNNEL.data, new Uint8Array(1));
    expect(r.sent.at(-1)).toMatchObject({ op: TUNNEL.close, text: 'error' });
    expect(r.calls.at(-1)).toBe('close 5');
  });
  it('never gives the local program more room than one window, whatever the PC says', async () => {
    const r = await rig();
    r.emit({ t: 'open', conn: 5, localPort: 8080 });
    await r.remote(5, TUNNEL.opened);
    for (let i = 0; i < 5; i++) await r.remote(5, TUNNEL.credit, u32(TUNNEL_WINDOW));
    expect(r.credits).toEqual([[5, TUNNEL_WINDOW]]);
    r.emit({ t: 'data', conn: 5, data: new Uint8Array(100) });
    await r.remote(5, TUNNEL.credit, u32(TUNNEL_WINDOW));
    expect(r.credits.at(-1)).toEqual([5, 100]);
  });
  it('waits while the channel is full', async () => {
    const r = await rig();
    r.emit({ t: 'open', conn: 5, localPort: 8080 });
    r.ch.bufferedAmount = 1e9;
    r.emit({ t: 'data', conn: 5, data: new Uint8Array(10) });
    expect(r.sent).toHaveLength(1);
    r.ch.bufferedAmount = 0;
    r.ch.onbufferedamountlow!();
    expect(r.sent).toHaveLength(2);
  });
  it('survives nonsense from the PC', async () => {
    const r = await rig();
    r.emit({ t: 'open', conn: 5, localPort: 8080 });
    r.ch.onmessage!({ data: 'text' });
    r.ch.onmessage!({ data: new ArrayBuffer(2) });
    await r.remote(99, TUNNEL.data, new Uint8Array(5));
    await r.remote(5, TUNNEL.credit, new Uint8Array(3));
    await r.remote(5, TUNNEL.credit, u32(0xffffffff));
    expect(r.credits).toEqual([[5, TUNNEL_WINDOW]]);
    expect(r.calls).toEqual(['listen 8080']);
    await r.remote(5, TUNNEL.close, new TextEncoder().encode('<b>odd</b>'));
    expect(r.t.state.problems).toEqual({ r1: 'error' });
  });
  it('closes everything with the link, and refuses programs without a rule', async () => {
    const r = await rig();
    r.emit({ t: 'open', conn: 1, localPort: 9999 });
    expect(r.calls.at(-1)).toBe('close 1');
    expect(r.sent).toEqual([]);
    r.emit({ t: 'open', conn: 2, localPort: 8080 });
    r.ch.readyState = 'closed';
    r.ch.onclose!();
    await tick();
    expect(r.calls.slice(-2)).toEqual(['close 2', 'unlisten 8080']);
    expect(r.t.state.open.r1).toBe(0);
  });
});
