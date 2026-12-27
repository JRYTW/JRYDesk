import { expect, it } from 'vitest';
import { renamed } from '../src/shared/config.ts';

const config = { serverUrl: 'https://new.example', formerUrl: 'https://old.example.com' };

it('moves everything that is noted under the former name of the server', () => {
  const before = { serverUrl: 'https://old.example.com', identities: { 'https://old.example.com': { hostId: '123456789' } }, tunnels: { '123456789@https://old.example.com': [] }, book: { origin: 'https://old.example.com/' } };
  expect(JSON.parse(renamed(JSON.stringify(before), config))).toEqual({
    serverUrl: 'https://new.example', identities: { 'https://new.example': { hostId: '123456789' } }, tunnels: { '123456789@https://new.example': [] }, book: { origin: 'https://new.example/' },
  });
});

it('leaves other servers alone', () => {
  for (const s of ['https://old.example.com.evil.example', 'https://old.example.com:8443', 'https://oldxexample.com', 'http://old.example.com']) expect(renamed(s, config)).toBe(s);
  expect(renamed('https://old.example.com', { serverUrl: 'https://new.example', formerUrl: '' })).toBe('https://old.example.com');
});
