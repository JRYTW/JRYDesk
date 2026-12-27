import { createSocket } from 'node:dgram';
import type { NetworkInterfaceInfo } from 'node:os';
import { wakeProof } from '@jrydesk/protocol';
import { describe, expect, it } from 'vitest';
import { broadcastOf, broadcasts, isLocalTarget, magicPacket, parseWakeHardware, sendUdp, wake, WakeHelper, wakeInfo, wakeRecord } from '../src/main/wake.ts';

const net = (address: string, netmask: string) => [{ address, netmask, family: 'IPv4', internal: false } as NetworkInterfaceInfo];
const HARDWARE = JSON.stringify({
  adapters: [
    { Name: '乙太網路', InterfaceDescription: 'Realtek PCIe GbE', MacAddress: '10-FF-E0-00-00-01', Up: false },
    { Name: 'Wi-Fi', InterfaceDescription: 'Intel Wi-Fi 6', MacAddress: 'AC-F2-3C-00-00-02', Up: true },
    { Name: '藍牙網路連線', InterfaceDescription: 'Bluetooth Device (Personal Area Network)', MacAddress: 'AC-F2-3C-00-00-03', Up: false },
    { Name: 'Broken', InterfaceDescription: 'x', MacAddress: null, Up: true },
  ],
  gateways: [null, '00-00-00-00-00-00', 'B4-2A-0E-00-00-09'],
  armed: ['USB4 根目錄路由器 (1.0)', 'Realtek PCIe GbE', ''],
});

describe('what the PC knows about itself', () => {
  it('real network cards, the one in use first, and the gateway that answers', () => {
    expect(parseWakeHardware(HARDWARE)).toEqual({
      adapters: [{ name: 'Wi-Fi', mac: 'ac:f2:3c:00:00:02', armed: false }, { name: '乙太網路', mac: '10:ff:e0:00:00:01', armed: true }],
      gateway: 'b4:2a:0e:00:00:09',
    });
    for (const bad of ['', 'null', '[]', '{}', '{"adapters":[],"gateways":null,"armed":[]}']) expect(parseWakeHardware(bad)).toBeNull();
    expect(parseWakeHardware('{"adapters":[null,1,"x"],"gateways":[{}],"armed":[null]}')).toEqual({ adapters: [], gateway: null });
  });

  it('directed broadcasts of real networks', () => {
    expect(broadcastOf('192.168.1.20', '255.255.255.0')).toBe('192.168.1.255');
    expect(broadcastOf('10.20.30.40', '255.255.240.0')).toBe('10.20.31.255');
    expect(broadcasts({
      'Wi-Fi': net('192.168.1.20', '255.255.255.0'), 'vEthernet (WSL)': net('172.20.0.1', '255.255.240.0'),
      Tunnel: net('10.8.0.2', '255.255.255.254'), 乙太網路: net('192.168.1.21', '255.255.255.0'),
    })).toEqual(['192.168.1.255']);
  });

  it('tells clients the key and the server only a proof of it', () => {
    const hw = parseWakeHardware(HARDWARE)!;
    const key = 'k'.repeat(43);
    expect(wakeInfo(hw, ['192.168.1.255'], key)).toMatchObject({ broadcasts: ['192.168.1.255'], key });
    const record = wakeRecord(hw, key)!;
    expect(record.proof).toBe(wakeProof(key));
    expect(record.net).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(record)).not.toContain(key);
    expect(wakeRecord({ ...hw, gateway: null }, key)).toBeNull();
    expect(wakeInfo({ ...hw, adapters: [] }, [], key)).toBeNull();
  });
});

describe('magic packets', () => {
  it('have six times ff and sixteen times the address, and arrive', async () => {
    const p = magicPacket('01:23:45:67:89:ab');
    expect(p.length).toBe(102);
    expect([...p.slice(0, 6)]).toEqual(Array(6).fill(255));
    for (let i = 0; i < 16; i++) expect([...p.slice(6 + i * 6, 12 + i * 6)]).toEqual([1, 0x23, 0x45, 0x67, 0x89, 0xab]);
    const socket = createSocket('udp4');
    await new Promise<void>((r) => socket.bind(0, '127.0.0.1', r));
    const got = new Promise<Buffer>((r) => socket.once('message', r));
    await sendUdp(p, [{ address: '127.0.0.1', port: socket.address().port }]);
    expect(new Uint8Array(await got)).toEqual(p);
    socket.close();
  });

  it('go to every network, on both ports, more than once', async () => {
    const sent: string[] = [];
    await wake(['01:23:45:67:89:ab'], ['192.168.1.255', '255.255.255.255'], async (_p, to) => void sent.push(to.map((t) => `${t.address}:${t.port}`).join()));
    expect(sent).toEqual(Array(3).fill('192.168.1.255:9,192.168.1.255:7,255.255.255.255:9,255.255.255.255:7'));
  });

  it('a remote computer cannot point at the internet', () => {
    expect(['10.0.0.255', '192.168.1.255', '172.31.255.255', '169.254.255.255'].every(isLocalTarget)).toBe(true);
    expect(['8.8.8.8', '172.32.0.1', '11.0.0.1', '127.0.0.1', '255.255.255.255', '192.169.0.1'].some(isLocalTarget)).toBe(false);
  });

  it('a server gets at most ten a minute out of a helper', async () => {
    let now = 0;
    let packets = 0;
    const helper = new WakeHelper(async () => void packets++, () => [], () => now);
    const all = await Promise.all(Array.from({ length: 12 }, () => helper.help(['01:23:45:67:89:ab'])));
    expect(all.filter(Boolean).length).toBe(10);
    expect(packets).toBe(30);
    now = 60_001;
    expect(await helper.help(['01:23:45:67:89:ab'])).toBe(true);
  });
});
