import { presenceProof } from '@jrydesk/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LOOK_MS, PresencePoll, type Watched } from '../src/main/presence.ts';

let desks: Watched[];
let visible: boolean;
let asked: { url: string; ids: string[]; proofs: string[] }[];
let reply: () => Response | Promise<Response>;
let changes: number;
let poll: PresencePoll;

const desk = (hostId: string, server = 'https://a.example', presence: string | null = `key ${hostId}`): Watched => ({ key: `${hostId}@${server}`, server, hostId, presence });
beforeEach(() => {
  vi.useFakeTimers();
  [desks, visible, asked, changes] = [[desk('1'), desk('2'), desk('3', 'https://a.example', null)], true, [], 0];
  reply = () => Response.json({ online: ['1'] });
  poll = new PresencePoll({
    desks: () => desks, visible: () => visible, changed: () => changes++,
    fetch: async (url, init) => {
      const { hosts } = JSON.parse(init!.body as string) as { hosts: { id: string; proof: string }[] };
      asked.push({ url: String(url), ids: hosts.map((h) => h.id), proofs: hosts.map((h) => h.proof) });
      return reply();
    },
  });
});
afterEach(() => {
  poll.close();
  vi.useRealTimers();
});

it('asks about those whose key is known, while somebody looks', async () => {
  await poll.look();
  expect(asked).toEqual([{ url: 'https://a.example/api/status', ids: ['1', '2'], proofs: [presenceProof('key 1'), presenceProof('key 2')] }]);
  expect(desks.map((d) => poll.of(d.key))).toEqual([true, false, null]);
  await vi.advanceTimersByTimeAsync(LOOK_MS);
  expect([asked.length, changes]).toEqual([2, 1]);
  visible = false;
  await vi.advanceTimersByTimeAsync(10 * LOOK_MS);
  expect([asked.length, poll.of(desks[0]!.key)]).toEqual([2, null]);
  visible = true;
  await poll.look();
  await poll.look();
  expect(asked).toHaveLength(3);
  // A computer that has just come into the list does not wait.
  desks.push(desk('4'));
  await poll.look();
  expect(asked.at(-1)!.ids).toEqual(['1', '2', '4']);
});

it('asks a server that does not answer less and less, and the others as before', async () => {
  desks = [desk('1'), desk('9', 'https://b.example')];
  await poll.look();
  reply = () => (asked.at(-1)!.url.startsWith('https://a') ? new Response('', { status: 404 }) : Response.json({ online: ['9'] }));
  await vi.advanceTimersByTimeAsync(20 * LOOK_MS);
  const count = (server: string) => asked.filter((a) => a.url.startsWith(server)).length;
  expect([count('https://a'), count('https://b')]).toEqual([6, 21]);
  expect(desks.map((d) => poll.of(d.key))).toEqual([null, true]);
});
