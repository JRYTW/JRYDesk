// Development only: the address book of the server, in this page.
import { ACCOUNT_PATH, BOOK_PATH, STATUS_PATH, formatSyncKey, newSyncKey } from '@jrydesk/protocol';
import { fakeAccounts } from './account.ts';

/** Answers like apps/server: revisions as ETag, If-Match, 404 and 412. */
export function fakeBook() {
  const books = new Map<string, { rev: number; data: Uint8Array<ArrayBuffer>; auth: string }>();
  const answer = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const id = url.slice(url.indexOf(BOOK_PATH) + BOOK_PATH.length);
    const auth = new Headers(init.headers).get('Authorization') ?? '';
    const book = books.get(id);
    if (book && book.auth !== auth) return new Response(null, { status: 403 });
    if (init.method === 'DELETE') return new Response(null, { status: books.delete(id) ? 204 : 404 });
    if (init.method === 'PUT') {
      if (new Headers(init.headers).get('If-Match') !== `"${book?.rev ?? 0}"`) return new Response(null, { status: 412 });
      const rev = (book?.rev ?? 0) + 1;
      books.set(id, { rev, auth, data: new Uint8Array(init.body as Uint8Array<ArrayBuffer>) });
      return new Response(null, { status: 204, headers: { ETag: `"${rev}"` } });
    }
    return book ? new Response(book.data, { headers: { ETag: `"${book.rev}"` } }) : new Response(null, { status: 404 });
  };
  return { books, answer };
}

/** All that this page asks a server for. `accounts` 'none': one of 3.x. */
export function pretendServer(accounts: 'google' | 'codes' | 'none') {
  const real = window.fetch.bind(window);
  const { answer } = fakeBook();
  const account = fakeAccounts({ info: accounts === 'none' ? null : { signIn: accounts === 'google', limits: true, guests: false }, book: formatSyncKey(newSyncKey()) });
  window.fetch = (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes(BOOK_PATH)) return answer(url, init);
    if (url.includes(ACCOUNT_PATH) || url.includes(STATUS_PATH)) return account.answer(url, init);
    // There is no server behind this page.
    return url.endsWith('/api/health') ? Promise.resolve(new Response('ok')) : real(input, init);
  };
  return account.server;
}
