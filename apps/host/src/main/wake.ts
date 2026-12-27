import { createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';
import type { NetworkInterfaceInfo } from 'node:os';
import { wakeProof, type WakeInfo, type WakeRecord } from '@jrydesk/protocol';
import { rankAddresses } from './network.ts';

/** A network card, and whether Windows lets it wake the computer. */
export interface WakeAdapter { name: string; mac: string; armed: boolean }
export interface WakeHardware {
  adapters: WakeAdapter[];
  /** MAC of the default gateway: computers behind the same router find the same one. */
  gateway: string | null;
}

const MAX_MACS = 4;
const MAX_BROADCASTS = 8;
/** 9 (discard) is the usual one; some cards only listen for 7 (echo). */
const PORTS = [9, 7];
const EVERYWHERE = '255.255.255.255';
/** UDP gets lost, and a sleeping card may miss the first one. */
const REPEATS = 3;
const REPEAT_MS = 100;

/** Nothing in here needs administrator rights. */
export const WAKE_QUERY = [
  '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
  '$a=@(Get-NetAdapter -Physical | Select-Object Name,InterfaceDescription,MacAddress,@{n=\'Up\';e={$_.Status -eq \'Up\'}})',
  '$g=@(Get-NetRoute -DestinationPrefix 0.0.0.0/0 -ErrorAction SilentlyContinue | Sort-Object {$_.RouteMetric+$_.InterfaceMetric} | ForEach-Object { (Get-NetNeighbor -InterfaceIndex $_.InterfaceIndex -IPAddress $_.NextHop -ErrorAction SilentlyContinue).LinkLayerAddress })',
  '$w=@(powercfg /devicequery wake_armed)',
  'ConvertTo-Json -Compress -Depth 4 @{adapters=$a;gateways=$g;armed=$w}',
].join('; ');

/** `AA-BB-…` or `aa:bb:…` → `aa:bb:…`; null for nothing and for the empty addresses of unreachable neighbours. */
function readMac(v: unknown): string | null {
  const mac = typeof v === 'string' ? v.replaceAll('-', ':').toLowerCase() : '';
  return /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac) && !/^(00:)+00$|^(ff:)+ff$/.test(mac) ? mac : null;
}

export function parseWakeHardware(json: string): WakeHardware | null {
  let o: { adapters?: unknown; gateways?: unknown; armed?: unknown } | null;
  try {
    o = JSON.parse(json) as typeof o;
  } catch {
    return null;
  }
  if (!o || !Array.isArray(o.adapters) || !Array.isArray(o.gateways) || !Array.isArray(o.armed)) return null;
  const armed = new Set(o.armed.map((x) => String(x).trim()));
  const adapters = (o.adapters as Record<string, unknown>[])
    .filter((a) => !/bluetooth|藍牙/i.test(`${a?.Name} ${a?.InterfaceDescription}`))
    .sort((a, b) => Number(b?.Up === true) - Number(a?.Up === true))
    .flatMap((a): WakeAdapter[] => {
      const mac = readMac(a?.MacAddress);
      return mac && typeof a.Name === 'string' ? [{ name: a.Name, mac, armed: armed.has(String(a.InterfaceDescription)) }] : [];
    });
  return { adapters: adapters.slice(0, MAX_MACS), gateway: o.gateways.map(readMac).find((m) => m !== null) ?? null };
}

export function broadcastOf(address: string, netmask: string): string {
  const mask = netmask.split('.').map(Number);
  return address.split('.').map((n, i) => (Number(n) & mask[i]!) | (~mask[i]! & 255)).join('.');
}

/** Directed broadcasts of the real networks; Windows sends 255.255.255.255 out through one of them only. */
export function broadcasts(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): string[] {
  const all = Object.values(interfaces).flatMap((x) => x ?? []);
  const found = rankAddresses(interfaces).filter((a) => !a.virtual).flatMap(({ address }) => {
    const mask = all.find((i) => i.address === address)?.netmask;
    // Two addresses or fewer: a point-to-point link has nobody to call.
    return mask && !/\.25[45]$/.test(mask) ? [broadcastOf(address, mask)] : [];
  });
  return [...new Set(found)].slice(0, MAX_BROADCASTS);
}

export const wakeInfo = (hw: WakeHardware, casts: string[], key: string): WakeInfo | null =>
  hw.adapters.length > 0 ? { macs: hw.adapters.map((a) => a.mac), broadcasts: casts, key } : null;

export const wakeRecord = (hw: WakeHardware, key: string): WakeRecord | null =>
  hw.adapters.length > 0 && hw.gateway
    ? { macs: hw.adapters.map((a) => a.mac), net: createHash('sha256').update(`palmdesk net ${hw.gateway}`).digest('base64url'), proof: wakeProof(key) }
    : null;

// ---------------------------------------------------------------- sending

export function magicPacket(mac: string): Uint8Array {
  const bytes = mac.split(':').map((h) => parseInt(h, 16));
  return Uint8Array.from([...Array<number>(6).fill(255), ...Array.from({ length: 16 }, () => bytes).flat()]);
}

/** Addresses that a remote computer named: only private networks, so nobody can point us at the internet. */
export const isLocalTarget = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(ip);

export type SendUdp = (packet: Uint8Array, targets: { address: string; port: number }[]) => Promise<void>;

export const sendUdp: SendUdp = (packet, targets) =>
  new Promise((resolve) => {
    const socket = createSocket('udp4');
    const done = () => {
      socket.removeAllListeners();
      socket.on('error', () => {});
      socket.close(() => resolve());
    };
    socket.on('error', done);
    socket.bind(0, () => {
      socket.setBroadcast(true);
      let left = targets.length;
      // A network that is down must not keep the packet from the others.
      for (const t of targets) socket.send(packet, t.port, t.address, () => --left === 0 && done());
    });
  });

export async function wake(macs: readonly string[], casts: readonly string[], send: SendUdp): Promise<void> {
  const targets = [...new Set([...casts, EVERYWHERE])].flatMap((address) => PORTS.map((port) => ({ address, port })));
  for (let i = 0; i < REPEATS; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, REPEAT_MS));
    for (const mac of macs) await send(magicPacket(mac), targets);
  }
}

/** Wakes neighbours when the server asks, but never as often as a server would like. */
export class WakeHelper {
  private times: number[] = [];

  constructor(private readonly send: SendUdp, private readonly casts: () => string[], private readonly now: () => number = Date.now) {}

  /** false when there were ten in the last minute. */
  async help(macs: readonly string[]): Promise<boolean> {
    this.times = this.times.filter((t) => t > this.now() - 60_000);
    if (this.times.length >= 10) return false;
    this.times.push(this.now());
    await wake(macs, this.casts(), this.send);
    return true;
  }
}
