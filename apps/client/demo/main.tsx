// Development only: the real app against the pretend PC of host.ts.
// Open http://localhost:5199/demo/ (ID 123 456 789, password "demo"). `vite build` never includes this folder.
// ?code asks for the code 123456 as well, ?old is a PC of 2.0, ?offline one that has to be woken up.
// ?accounts=codes or none is a server without Google, or one of 3.x; ?signedin starts with an account, ?limit ends after 6 minutes.
// ?hosts fills the list. In the console: demo.host.copyPicture(), copyFiles(), print(), join(), show('lock'), handoff(), drop(), allow({ files: false }) …
import { mount } from '../src/mount.tsx';
import { DemoHost, pc } from './host.ts';
import { pretendServer } from './book.ts';

const q = new URLSearchParams(location.search);
const host = new DemoHost({
  password: 'demo', acceptDelayMs: 1500, helpers: 1, ...(q.has('code') ? { code: '123456' } : {}), ...(q.has('old') ? { features: [] } : {}), ...(q.has('offline') ? { refuse: 'host-offline' } : {}),
});
const server = pretendServer((q.get('accounts') ?? 'google') as 'google' | 'codes' | 'none');
if (q.has('signedin')) {
  const pass = 'p'.repeat(43);
  server.passes.set(pass, { account: true, licence: q.get('signedin') === 'paid' });
  localStorage.setItem('pd.pass', pass);
} else localStorage.removeItem('pd.pass');
if (q.has('hosts')) {
  const key = (n: number) => String(n).repeat(43);
  const hosts = [['123456789', '書房電腦', 2, true], ['222333444', '公司筆電 Latitude 7440', 60 * 27, false], ['555666777', 'NAS', 60 * 24 * 40, false], ['888999000', '舊電腦', 0, false]] as const;
  localStorage.setItem('pd.hosts', JSON.stringify(hosts.map(([id, name, min, favorite], i) => ({
    id, name, favorite, lastAt: min ? Date.now() - min * 60_000 : 0, editedAt: 1, ...(i < 3 ? { presence: key(i + 1) } : {}),
  }))));
  server.online.set('123456789', key(1)).set('222333444', key(2));
}
Object.assign(window, { demo: { host, pc, server } });
mount({ openSocket: host.openSocket, createPeer: (iceServers) => new RTCPeerConnection({ iceServers }) });
if (q.has('limit')) host.limitMs = 6 * 60_000;
