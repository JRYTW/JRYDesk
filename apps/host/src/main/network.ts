import { execFile } from 'node:child_process';
import type { NetworkInterfaceInfo } from 'node:os';
import type { LanInfo } from '@jrydesk/protocol';

export type NetworkCategory = 'Public' | 'Private' | 'DomainAuthenticated';

export interface LanAddress {
  address: string;
  adapter: string;
  virtual: boolean;
  category: NetworkCategory | null;
  /** The adapter reaches the internet, so it is most likely the one the phone shares. */
  online: boolean;
}

export interface Profile { adapter: string; category: NetworkCategory; online: boolean }

const VIRTUAL =
  /vethernet|hyper-v|virtualbox|vmware|vmnet|wsl|docker|tailscale|zerotier|wireguard|openvpn|vpn|tap-|\btun\b|wintun|hamachi|radmin|npcap|loopback|bluetooth|藍牙|虛擬/i;
/** Address blocks that VirtualBox and carrier-grade NAT overlays (Tailscale) use. */
const VIRTUAL_IP = /^(192\.168\.56\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;

export function rankAddresses(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
  profiles: readonly Profile[] = [],
): LanAddress[] {
  const out: LanAddress[] = [];
  for (const [adapter, infos] of Object.entries(interfaces)) {
    for (const i of infos ?? []) {
      if (i.family !== 'IPv4' || i.internal || i.address.startsWith('169.254.')) continue;
      const p = profiles.find((x) => x.adapter === adapter);
      out.push({
        address: i.address,
        adapter,
        virtual: VIRTUAL.test(adapter) || VIRTUAL_IP.test(i.address),
        category: p?.category ?? null,
        online: p?.online ?? false,
      });
    }
  }
  return out.sort((a, b) => Number(a.virtual) - Number(b.virtual) || Number(b.online) - Number(a.online));
}

/** The first address of another computer that is on a network of this one, and is not this one. Tests have only one computer. */
export function doorOf(lan: LanInfo, interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>, test = false): { url: string; key: string } | null {
  const own = Object.values(interfaces).flatMap((x) => x ?? []).filter((i) => i.family === 'IPv4' && !i.internal);
  const net = (address: string, mask: string) => {
    const m = mask.split('.').map(Number);
    return address.split('.').map((n, i) => Number(n) & m[i]!).join('.');
  };
  const there = lan.addresses.find((a) => own.some((i) => (test || i.address !== a) && net(i.address, i.netmask) === net(a, i.netmask)));
  return there ? { url: `ws://${there}:${lan.port}/ws`, key: lan.key } : null;
}

const POWERSHELL = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;

/** Starting PowerShell alone can take seconds on a PC that has just booted. */
export const powershell = (script: string, ms: number): Promise<string | null> =>
  new Promise((resolve) => {
    execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: ms, windowsHide: true }, (err, out) => resolve(err ? null : out));
  });

export const PROFILE_QUERY =
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8; ConvertTo-Json -Compress @(Get-NetConnectionProfile | Select-Object InterfaceAlias,@{n='Category';e={[string]$_.NetworkCategory}},@{n='Online';e={[string]$_.IPv4Connectivity -eq 'Internet'}})";

export function parseProfiles(json: string): Profile[] {
  try {
    const v: unknown = JSON.parse(json);
    if (!Array.isArray(v)) return [];
    return v.flatMap((p: Record<string, unknown>) => {
      const category = p?.Category;
      return typeof p?.InterfaceAlias === 'string' && (category === 'Public' || category === 'Private' || category === 'DomainAuthenticated')
        ? [{ adapter: p.InterfaceAlias, category, online: p.Online === true }]
        : [];
    });
  } catch {
    return [];
  }
}
