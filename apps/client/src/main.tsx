import { Line, Ways, type IceServer } from '@jrydesk/protocol';
import { mount } from './mount.tsx';

const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
const ways = new Ways(() => new WebSocket(url), () => new Line(''));

mount({
  openSocket: () => ways.open(),
  createPeer: (iceServers: IceServer[]) => new RTCPeerConnection({ iceServers }),
});
