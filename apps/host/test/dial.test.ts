import { expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ net: {} }));
const { causeOf, obstacle } = await import('../src/main/dial.ts');

it('names what stands in the way', () => {
  expect(['ERR_INTERNET_DISCONNECTED', 'ERR_NAME_NOT_RESOLVED', 'ERR_CONNECTION_TIMED_OUT', 'ERR_CERT_AUTHORITY_INVALID', 'ERR_TUNNEL_CONNECTION_FAILED', 'ERR_PROXY_CONNECTION_FAILED', 'aborted'].map((m) => causeOf(`net::${m}`)))
    .toEqual(['no-network', 'no-name', 'no-way', 'certificate', 'proxy', 'proxy', 'no-way']);
});

it('knows the server from somebody who answers in its place', async () => {
  const says = (body: string, status = 200) => obstacle('https://desk.test', async () => new Response(body, { status }));
  expect(await says('{"ok":true,"protocol":1}')).toBeNull();
  expect(await says('<h1>blocked</h1>')).toBe('stranger');
  expect(await says('<h1>blocked</h1>', 403)).toBe('stranger');
  expect(await says('', 407)).toBe('proxy');
  expect(await says('', 502)).toBeNull();
});
