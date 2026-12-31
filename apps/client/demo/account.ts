// The accounts of the server, in this page. For the demo and the tests.
import { ACCOUNT_PATH, STATUS_PATH, normalizeLicence, presenceProof, randomToken, type AccountDevice, type AccountInfo, type AccountProblem, type Me } from '@jrydesk/protocol';

export const LICENCE = 'ABCDEFGHJKMNPQRSTUVW';
const badge = (n: number) => `${'demo'.repeat(6)}${n}.${'s'.repeat(86)}`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (error: AccountProblem, status = 400) => json({ error }, status);

/** Answers like apps/server. */
export function fakeAccounts(o: { info?: AccountInfo | null; name?: string; book?: string | null } = {}) {
  const passes = new Map<string, { account: boolean; licence: boolean }>();
  const codes = new Map<string, string>();
  const server = {
    info: o.info === undefined ? ({ signIn: true, limits: true } as AccountInfo | null) : o.info,
    book: o.book ?? null, badges: 1, passes, codes,
    /** What the cookie of this browser says. */
    cookie: '',
    /** Computers that are online, with their presence key. */
    online: new Map<string, string>(), asked: [] as { id: string; proof: string }[][], calls: [] as string[],
    devices: [
      { id: 'device-of-this-page-0', name: 'iPhone', kind: 'web', hostId: null, online: true, seenAt: Date.now(), current: true },
      { id: 'device-of-the-study-0', name: 'STUDIO-PC', kind: 'windows', hostId: '123456789', online: true, seenAt: Date.now(), current: false },
      { id: 'device-of-the-couch-0', name: 'iPad', kind: 'ios', hostId: null, online: false, seenAt: Date.now() - 5 * 86_400_000, current: false },
    ] as AccountDevice[],
  };
  const me = (p: { account: boolean; licence: boolean }): Me => ({
    account: p.account ? { id: 'a1', name: o.name ?? '林小雨', email: 'rain@example.com', picture: '', plan: 'free', until: null } : null,
    licence: p.licence ? { hint: 'TUVW', plan: 'paid', until: Date.UTC(2027, 0, 31) } : null,
    plan: p.licence ? 'paid' : 'free', until: p.licence ? Date.UTC(2027, 0, 31) : null, owner: false, badge: badge(server.badges), book: p.account ? server.book : null,
  });
  const answer = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const path = new URL(url, 'http://server').pathname;
    const what = `${init.method ?? 'GET'} ${path.replace(ACCOUNT_PATH, '')}`;
    server.calls.push(what);
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, never>) : {};
    if (path === STATUS_PATH) {
      const hosts = body.hosts as unknown as { id: string; proof: string }[];
      server.asked.push(hosts);
      return json({ online: hosts.filter((h) => server.online.has(h.id) && presenceProof(server.online.get(h.id)!) === h.proof).map((h) => h.id) });
    }
    if (!server.info) return new Response(null, { status: 404 });
    if (what === 'GET /info') return json(server.info);
    const pass = new Headers(init.headers).get('Authorization')?.slice(7) ?? '';
    if (what === 'POST /restore') {
      const old = passes.get(server.cookie);
      return old ? json({ pass: server.cookie, me: me(old) }) : problem('signed-out', 401);
    }
    const known = passes.get(pass);
    const grant = (patch: Partial<{ account: boolean; licence: boolean }>) => {
      const mine = known ? pass : randomToken(32);
      passes.set(mine, { account: false, licence: false, ...known, ...patch });
      return json({ pass: mine, me: me(passes.get(mine)!) });
    };
    const left = (patch: Partial<{ account: boolean; licence: boolean }>) => {
      const next = { ...known!, ...patch };
      if (next.account || next.licence) return passes.set(pass, next), json(me(next));
      return passes.delete(pass), new Response(null, { status: 204 });
    };
    if (what === 'POST /token') return codes.delete(String(body.code)) ? grant({ account: true }) : problem('expired', 410);
    if (what === 'POST /licence') return normalizeLicence(String(body.code)) === LICENCE ? grant({ licence: true }) : problem('licence-unknown', 404);
    if (!known) return problem('signed-out', 401);
    if (what === 'GET /me') return json(me(known));
    if (what === 'POST /signout') return left({ account: false });
    if (what === 'DELETE /licence') return left({ licence: false });
    if (what === 'GET /devices') return json({ devices: server.devices });
    if (what === 'POST /confirm') return codes.delete(String(body.code)) ? json({ ticket: 'demo-ticket' }) : problem('expired', 410);
    if (what === 'DELETE ' && (body.ticket !== 'demo-ticket' || body.email !== 'rain@example.com')) return problem('expired', 410);
    if (what === 'DELETE ') return passes.delete(pass), new Response(null, { status: 204 });
    server.devices = server.devices.filter((d) => what !== `DELETE /devices/${d.id}`);
    return new Response(null, { status: 204 });
  };
  return { server, answer };
}
