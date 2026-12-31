/** Stand-ins for the WebRTC objects of a browser. */
export class FakeChannel {
  readyState = 'open';
  bufferedAmount = 0;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  sent: Record<string, unknown>[] = [];
  readonly label: string;
  constructor(label: string) {
    this.label = label;
  }
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  deliver(m: object) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
}

export class FakePeer {
  static all: FakePeer[] = [];
  log: string[] = [];
  connectionState = 'new';
  localDescription: { sdp: string } | null = null;
  ondatachannel: ((e: { channel: FakeChannel }) => void) | null = null;
  ontrack: ((e: object) => void) | null = null;
  onicecandidate: ((e: { candidate: { candidate: string; sdpMid: string; sdpMLineIndex: number } | null }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  control = new FakeChannel('control');
  input = new FakeChannel('input');
  constructor() {
    FakePeer.all.push(this);
  }
  async setRemoteDescription(d: { sdp: string }) {
    await new Promise((r) => setTimeout(r, 5));
    this.log.push(`remote ${d.sdp}`);
  }
  async createAnswer() {
    return { type: 'answer', sdp: 'answer-sdp' };
  }
  async setLocalDescription(d: { sdp: string }) {
    this.localDescription = d;
    this.onicecandidate?.({ candidate: { candidate: 'local', sdpMid: '0', sdpMLineIndex: 0 } });
  }
  async addIceCandidate(c?: { candidate: string }) {
    this.log.push(`ice ${c?.candidate}`);
  }
  close() {
    this.connectionState = 'closed';
    this.log.push('close');
  }
  /** Without `more` this is a PC of 2.0. */
  open(more: object = {}) {
    this.ondatachannel?.({ channel: this.input });
    this.ondatachannel?.({ channel: this.control });
    this.control.deliver({
      t: 'welcome', hostName: '書房電腦', quality: 'balanced', activeDisplayId: 'a',
      permissions: { input: true, clipboard: true, files: true, audio: true, system: true },
      displays: [{ id: 'a', name: '1', width: 1920, height: 1080, primary: true }], ...more,
    });
  }
}
