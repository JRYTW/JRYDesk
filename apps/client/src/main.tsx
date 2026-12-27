import type { IceServer } from '@jrydesk/protocol';
import { mount } from './mount.tsx';

const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

mount({
  openSocket: () => new WebSocket(url),
  createPeer: (iceServers: IceServer[]) => new RTCPeerConnection({ iceServers }),
});
