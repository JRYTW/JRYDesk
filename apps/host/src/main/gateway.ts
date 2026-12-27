import { createSocket } from 'node:dgram';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';

/** A way through the router of this computer, for as long as it is needed. */
export interface Way { ip: string; port: number; close(): void }
interface Router { control: string; service: string; local: string }

const GROUP = { host: '239.255.255.250', port: 1900 };
const KIND = 'urn:schemas-upnp-org:device:InternetGatewayDevice:1';
const SEARCH = Buffer.from(['M-SEARCH * HTTP/1.1', `HOST: ${GROUP.host}:${GROUP.port}`, 'MAN: "ssdp:discover"', 'MX: 1', `ST: ${KIND}`, '', ''].join('\r\n'));
const SEARCH_MS = 1500;
const ASK_MS = 3000;
const MAX_BYTES = 256 * 1024;
/** The router forgets the way by itself, also when this program ends without a word. */
const LEASE_S = 3600;
const RENEW_MS = 1800_000;
/** Networks change, and a router that did not answer may be there later. */
const KEEP_MS = 600_000;

export const isHome = (ip: string): boolean => isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
/** An address that the internet can reach. Behind a second router or a shared address, a way through this one leads nowhere. */
export const isOutside = (ip: string): boolean =>
  isIPv4(ip) && !isHome(ip) && !/^(0\.|127\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|198\.1[89]\.|2(2[4-9]|[3-5]\d)\.)/.test(ip);

/** Where the router says that it is; only the one that answered itself counts. */
export function locationOf(answer: string, from: string): string | null {
  const at = /^location:\s*(\S+)\s*$/im.exec(answer)?.[1];
  if (!at || !isHome(from) || !URL.canParse(at)) return null;
  const url = new URL(at);
  return url.protocol === 'http:' && url.hostname === from ? url.href : null;
}

/** The service that opens ways, out of the description of the router. */
export function serviceOf(xml: string, location: string): Pick<Router, 'control' | 'service'> | null {
  for (const [, body] of xml.matchAll(/<service>([\s\S]*?)<\/service>/g)) {
    if (!body) continue;
    const service = /<serviceType>\s*(urn:schemas-upnp-org:service:WAN(?:IP|PPP)Connection:[12])\s*</.exec(body)?.[1];
    const path = /<controlURL>\s*([^<\s]+)\s*</.exec(body)?.[1];
    if (!service || !path || !URL.canParse(path, location)) continue;
    const control = new URL(path, location);
    if (control.host === new URL(location).host && control.protocol === 'http:') return { service, control: control.href };
  }
  return null;
}

/** The candidate for the other side; null when it is not one that needs a way. */
export function portOf(candidate: string, local: string): number | null {
  const [, , protocol, , address, port, , type] = candidate.split(' ');
  return protocol?.toLowerCase() === 'udp' && type === 'host' && address === local && Number(port) > 0 ? Number(port) : null;
}
export const candidateOf = (way: { ip: string; port: number }): string =>
  `candidate:7070 1 udp 1694498815 ${way.ip} ${way.port} typ srflx raddr 0.0.0.0 rport 0 generation 0`;

async function read(url: string, init: RequestInit = {}): Promise<string> {
  const r = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(ASK_MS) });
  const text = await r.text();
  if (!r.ok) throw new Error(/<errorCode>(\d+)</.exec(text)?.[1] ?? `http ${r.status}`);
  return text.slice(0, MAX_BYTES);
}

function ask(r: Router, action: string, values: Record<string, string | number> = {}): Promise<string> {
  const body = Object.entries(values).map(([k, v]) => `<${k}>${v}</${k}>`).join('');
  return read(r.control, {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${r.service}#${action}"` },
    body: `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${r.service}">${body}</u:${action}></s:Body></s:Envelope>`,
  });
}

/** Asks on one network card. */
function search(local: string): Promise<Router | null> {
  return new Promise((resolve) => {
    const socket = createSocket('udp4');
    let asked = false;
    const done = (r: Router | null) => {
      clearTimeout(timer);
      try { socket.close(); } catch { /* closed already */ }
      resolve(r);
    };
    const timer = setTimeout(() => done(null), SEARCH_MS + ASK_MS);
    socket.on('error', () => done(null));
    socket.on('message', (m, from) => {
      const at = locationOf(m.toString('latin1'), from.address);
      if (!at || asked) return;
      asked = true;
      read(at).then((xml) => {
        const s = serviceOf(xml, at);
        done(s && { ...s, local });
      }, () => done(null));
    });
    socket.bind(0, local, () => {
      try {
        socket.setMulticastInterface(local);
        socket.send(SEARCH, GROUP.port, GROUP.host, (e) => e && done(null));
      } catch { done(null); }
    });
  });
}

const cards = () => Object.values(networkInterfaces()).flat().filter((a) => a && !a.internal && a.family === 'IPv4' && isHome(a.address)).map((a) => a!.address);

/**
 * Two routers that do not let strangers in can keep two devices apart, and everything then goes through the relay of the
 * server. Most routers at home open a port when a computer asks (UPnP): the phone then reaches this computer directly.
 */
export class Gateway {
  private routers: Promise<Router[]> | null = null;
  private at = 0;

  constructor(private readonly log: (text: string) => void = () => {}, private readonly find: (local: string) => Promise<Router | null> = search, private readonly locals: () => string[] = cards) {}

  /** Looks for the router early, so that nobody waits for it. */
  ready(): Promise<Router[]> {
    if (!this.routers || Date.now() - this.at > KEEP_MS) {
      this.at = Date.now();
      this.routers = Promise.all(this.locals().map((l) => this.find(l))).then((all) => all.filter((r) => r !== null));
    }
    return this.routers;
  }

  /** For one candidate of this computer; null when the router does not help. */
  async open(candidate: string): Promise<Way | null> {
    const r = (await this.ready()).find((x) => portOf(candidate, x.local) !== null);
    if (!r) return null;
    const port = portOf(candidate, r.local)!;
    try {
      const ip = /<NewExternalIPAddress>\s*([\d.]+)\s*</.exec(await ask(r, 'GetExternalIPAddress'))?.[1] ?? '';
      if (!isOutside(ip)) return null;
      const map = () => ask(r, 'AddPortMapping', {
        NewRemoteHost: '', NewExternalPort: port, NewProtocol: 'UDP', NewInternalPort: port, NewInternalClient: r.local, NewEnabled: 1, NewPortMappingDescription: 'JRYDesk', NewLeaseDuration: LEASE_S,
      });
      await map();
      const again = setInterval(() => void map().catch(() => {}), RENEW_MS);
      again.unref();
      return {
        ip, port,
        close: () => {
          clearInterval(again);
          void ask(r, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: 'UDP' }).catch(() => {});
        },
      };
    } catch (e) {
      this.log(`gateway: ${e instanceof Error ? e.message : e}`);
      this.routers = null;
      return null;
    }
  }
}
