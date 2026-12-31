import { PERMISSION_KEYS, type ControlFromHost, type Feature, type Permissions, type WakeInfo } from '@jrydesk/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOTHING } from '../src/shared/roles.ts';
import { HostAuth } from '../src/main/auth.ts';
import { InputDevice } from '../src/main/input/controller.ts';
import { LiveSession } from '../src/main/live-session.ts';
import type { Peer } from '../src/main/session-manager.ts';
import { readPermissions } from '../src/main/settings.ts';
import { quietPc } from './fakes.ts';

vi.mock('electron', () => ({ safeStorage: {} }));

const WAKE = { macs: ['aa:bb:cc:dd:ee:ff'], broadcasts: ['192.168.1.255'], key: 'k'.repeat(43) };
let wake: WakeInfo | null = null;
const open: LiveSession[] = [];
afterEach(() => {
  wake = null;
  open.splice(0).forEach((s) => s.end());
});

function session(features: Feature[], hostFeatures: Feature[] = ['people', 'record', 'auto']) {
  const said: ControlFromHost[] = [];
  const peer: Peer = {
    id: `s${open.length}`, ip: '', iceServers: [], deviceId: `device${open.length}`, name: 'iPad', origin: 'one-time', epoch: 0, method: 'password', role: 'full', chosen: false, base: NOTHING,
    permissions: Object.fromEntries(PERMISSION_KEYS.map((k) => [k, true])) as Permissions, startedAt: 0, connected: true, recording: false, features,
  };
  let changes = 0;
  const badges: string[] = [];
  const s = new LiveSession(peer, {
    ...quietPc(), auth: new HostAuth('salt-salt-salt-salt-salt'), features: hostFeatures,
    input: new InputDevice({ inject: () => true, cursor: () => null, overOwnWindow: () => false, ownWindowFocused: () => false }),
    wake: () => wake, limit: () => 60_000, presence: () => 'p'.repeat(43), badge: (b) => badges.push(b),
    send: async (channel, data) => void (channel === 'control' && said.push(JSON.parse(data as string) as ControlFromHost)),
    changed: () => void changes++,
  });
  open.push(s);
  s.channel('control', true);
  const of = <T extends ControlFromHost['t']>(t: T) => said.filter((m) => m.t === t) as Extract<ControlFromHost, { t: T }>[];
  return { s, peer, of, badges, changes: () => changes, control: (x: object) => s.frame('control', JSON.stringify(x)) };
}
const somebody = { id: 's0', name: 'iPad', input: true, recording: false };

describe('features', () => {
  it('are listed to everyone, while an old client gets nothing it does not know', () => {
    const old = session([]);
    expect(old.of('welcome')[0]).toMatchObject({ quality: 'balanced', features: ['people', 'record', 'auto'] });
    old.s.sayPeople([somebody]);
    expect(old.of('people')).toEqual([]);
    expect(session(['auto']).of('welcome')[0]!.quality).toBe('auto');
    expect(session(['auto'], []).of('welcome')[0]!.quality).toBe('balanced');
  });
});

describe('limits and presence', () => {
  it('are told to those who know them', () => {
    const old = session([]);
    expect([old.of('limit'), old.of('presence')]).toEqual([[], []]);
    const x = session(['limit', 'presence'], ['limit', 'presence']);
    expect([x.of('limit'), x.of('presence')]).toEqual([[{ t: 'limit', leftMs: 60_000 }], [{ t: 'presence', key: 'p'.repeat(43) }]]);
    x.control({ t: 'badge', badge: `${'a'.repeat(30)}.${'b'.repeat(86)}` });
    expect(x.badges).toEqual([`${'a'.repeat(30)}.${'b'.repeat(86)}`]);
  });

  it('end a connection with a reason that the client knows', () => {
    const [old, x] = [session([]), session(['limit'], ['limit'])];
    old.s.end('time-limit');
    x.s.end('time-limit');
    expect([old.of('bye'), x.of('bye')]).toEqual([[{ t: 'bye', reason: 'closed-by-host' }], [{ t: 'bye', reason: 'time-limit' }]]);
  });
});

describe('people', () => {
  it('are told once per change', () => {
    const x = session(['people']);
    x.s.sayPeople([somebody]);
    x.s.sayPeople([{ ...somebody }]);
    x.s.sayPeople([{ ...somebody, input: false }]);
    expect(x.of('people')).toEqual([{ t: 'people', you: 's0', people: [somebody] }, { t: 'people', you: 's0', people: [{ ...somebody, input: false }] }]);
  });

  it('may record only with permission, and losing it ends the recording', () => {
    const x = session(['people', 'record']);
    x.control({ t: 'recording', on: true });
    expect([x.peer.recording, x.changes()]).toEqual([true, 1]);
    x.s.setPermission('record', false);
    expect(x.peer.recording).toBe(false);
    x.control({ t: 'recording', on: true });
    expect(x.peer.recording).toBe(false);
    expect(x.of('notice')).toEqual([{ t: 'notice', code: 'permission-denied', detail: 'record' }]);
  });
});

describe('waking', () => {
  it('is explained to clients that understand it, as soon as it is known and after every change', () => {
    const features: Feature[] = ['wake'];
    const early = session(features, features);
    expect(early.of('wake')).toEqual([]);
    wake = WAKE;
    early.s.sayWake();
    early.s.sayWake();
    expect(early.of('wake')).toEqual([{ t: 'wake', wake: WAKE }]);
    wake = { ...WAKE, broadcasts: ['10.0.0.255'] };
    early.s.sayWake();
    expect(early.of('wake').length).toBe(2);
    expect(session(features, features).of('wake').length).toBe(1);
    expect(session([], features).of('wake')).toEqual([]);
  });
});

describe('settings of an older version', () => {
  it('get the defaults for the new permissions and keep the old choices', () => {
    expect(readPermissions({ input: true, clipboard: false, files: true, audio: true, system: false })).toEqual({
      input: true, clipboard: false, files: true, audio: true, system: false, draw: true, record: true, print: true, privacy: true, tunnel: false,
    });
    expect(readPermissions(null)).toMatchObject({ input: true, tunnel: false });
    expect(readPermissions({ tunnel: true, draw: 'no' })).toMatchObject({ tunnel: true, draw: true });
  });
});
