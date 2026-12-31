import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { Gateway, candidateOf, isOutside, locationOf, portOf, serviceOf } from '../src/main/gateway.ts';

const XML = `<root><service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><controlURL>/l3</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL></service></root>`;
const mine = 'candidate:1 1 udp 2122260223 192.168.0.5 51000 typ host generation 0 ufrag x network-id 1';

let server: Server | undefined;
afterEach(() => void server?.close());
async function router(outside: string, refuse = '') {
  const asked: string[] = [];
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      const action = String(req.headers.soapaction).split('#')[1]!.slice(0, -1);
      asked.push(action === 'GetExternalIPAddress' ? action : `${action} ${/<NewExternalPort>(\d+)/.exec(body)?.[1]} ${/<NewInternalClient>([\d.]+)/.exec(body)?.[1] ?? ''}`.trim());
      if (action === refuse) return res.writeHead(500).end('<errorCode>725</errorCode>');
      res.end(`<NewExternalIPAddress>${outside}</NewExternalIPAddress>`);
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const control = `http://127.0.0.1:${(server.address() as AddressInfo).port}/ctl`;
  const lines: string[] = [];
  return { asked, lines, gateway: new Gateway((l) => lines.push(l), async (local) => ({ control, service: 'urn:schemas-upnp-org:service:WANIPConnection:1', local }), () => ['192.168.0.5']) };
}

it('believes only a router that speaks for itself', () => {
  expect(locationOf('HTTP/1.1 200 OK\r\nLOCATION: http://192.168.0.1:5000/a.xml\r\n\r\n', '192.168.0.1')).toBe('http://192.168.0.1:5000/a.xml');
  for (const [at, from] of [['http://192.168.0.9/a', '192.168.0.1'], ['https://192.168.0.1/a', '192.168.0.1'], ['http://8.8.8.8/a', '8.8.8.8'], ['nonsense', '192.168.0.1']]) expect(locationOf(`location: ${at}\r\n`, from!)).toBeNull();
  expect(serviceOf(XML, 'http://192.168.0.1:5000/a.xml')).toEqual({ service: 'urn:schemas-upnp-org:service:WANIPConnection:1', control: 'http://192.168.0.1:5000/ctl/IPConn' });
  expect(serviceOf(XML.replace('/ctl/IPConn', 'http://192.168.0.7/x'), 'http://192.168.0.1:5000/a.xml')).toBeNull();
});

it('opens a port only for the own address on the network at home', () => {
  expect(portOf(mine, '192.168.0.5')).toBe(51000);
  for (const c of [mine.replace('udp', 'tcp'), mine.replace('typ host', 'typ srflx'), mine.replace('0.5', '0.6'), '']) expect(portOf(c, '192.168.0.5')).toBeNull();
  expect(['8.8.8.8', '100.63.0.1'].every(isOutside)).toBe(true);
  expect(['192.168.1.1', '10.0.0.1', '172.20.0.1', '100.64.0.1', '100.127.9.9', '169.254.1.1', '0.0.0.0', 'x'].some(isOutside)).toBe(false);
});

it('opens a way and closes it again', async () => {
  const r = await router('203.0.113.7');
  const way = await r.gateway.open(mine);
  expect(way && candidateOf(way)).toBe('candidate:7070 1 udp 1694498815 203.0.113.7 51000 typ srflx raddr 0.0.0.0 rport 0 generation 0');
  way!.close();
  await expect.poll(() => r.asked).toEqual(['GetExternalIPAddress', 'AddPortMapping 51000 192.168.0.5', 'DeletePortMapping 51000']);
});

it('leaves it when the router is not the last one, or refuses', async () => {
  const shared = await router('100.70.1.1');
  expect(await shared.gateway.open(mine)).toBeNull();
  expect(shared.asked).toEqual(['GetExternalIPAddress']);
  server!.close();
  const strict = await router('203.0.113.7', 'AddPortMapping');
  expect(await strict.gateway.open(mine)).toBeNull();
  expect(strict.lines).toEqual(['gateway: 725']);
});
