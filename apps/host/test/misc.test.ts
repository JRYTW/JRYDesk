import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { doorOf, parseProfiles, rankAddresses } from '../src/main/network.ts';
import { SYSTEM_COMMANDS } from '../src/main/system-actions.ts';

const v4 = (address: string, internal = false) => [{ address, family: 'IPv4', internal } as NetworkInterfaceInfo];

describe('network', () => {
  it('puts real adapters first and the one with internet before the rest', () => {
    const list = rankAddresses(
      {
        'vEthernet (WSL)': v4('172.20.0.1'), 'VirtualBox Host-Only Network': v4('192.168.56.1'), Tailscale: v4('100.100.1.2'),
        乙太網路: v4('10.1.1.5'), 'Wi-Fi': v4('192.168.1.20'), 'Ethernet 3': v4('169.254.3.3'), 'Loopback Pseudo-Interface 1': v4('127.0.0.1', true),
      },
      [{ adapter: 'Wi-Fi', category: 'Public', online: true }],
    );
    expect(list.map((a) => a.address)).toEqual(['192.168.1.20', '10.1.1.5', '172.20.0.1', '192.168.56.1', '100.100.1.2']);
    expect(list[0]).toMatchObject({ category: 'Public', virtual: false });
  });

  it('finds another computer only on its own network', () => {
    const own = { 'Wi-Fi': [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false } as NetworkInterfaceInfo] };
    const at = (...addresses: string[]) => doorOf({ addresses, port: 8471, key: 'k' }, own)?.url;
    expect(at('10.0.0.5', '192.168.1.9')).toBe('ws://192.168.1.9:8471/ws');
    expect([at('192.168.2.9'), at('192.168.1.20'), at()]).toEqual([undefined, undefined, undefined]);
  });

  it('tolerates odd PowerShell output', () => {
    expect(parseProfiles('')).toEqual([]);
    expect(parseProfiles('[{"InterfaceAlias":"Wi-Fi","Category":"Private","Online":true},{"x":1},null]')).toEqual([
      { adapter: 'Wi-Fi', category: 'Private', online: true },
    ]);
  });
});

describe('system commands', () => {
  it('are fixed and use absolute paths', () => {
    expect(Object.keys(SYSTEM_COMMANDS).sort()).toEqual(['lock', 'restart', 'shutdown', 'sleep']);
    for (const c of Object.values(SYSTEM_COMMANDS)) expect(c.file).toMatch(/^[A-Z]:\\.*\\System32\\.*\.exe$/i);
    expect(SYSTEM_COMMANDS.lock.args).toEqual(['user32.dll,LockWorkStation']);
    expect(SYSTEM_COMMANDS.restart.args).toEqual(['/r', '/t', '0']);
    expect(SYSTEM_COMMANDS.shutdown.args).toEqual(['/s', '/t', '0']);
    expect(SYSTEM_COMMANDS.sleep.args.at(-1)).toContain("SetSuspendState('Suspend'");
  });
});
