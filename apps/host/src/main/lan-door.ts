import { rm } from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import { randomToken, type LanInfo, type PeerFromHost, type SessionEndReason } from '@jrydesk/protocol';
import type { RunningServer } from '@jrydesk/server';
import { listenLocally } from './lan-server.ts';
import { SignalingClient, type SignalingEvents } from './signaling-client.ts';

/** Not in base64url, so no session of the internet server can have it. */
const MARK = '~';
const MAX_ADDRESSES = 4;

export const isLanSession = (id: string): boolean => id.startsWith(MARK);

export interface DoorDeps {
  hostName: string;
  key(): Promise<string>;
  events: Pick<SignalingEvents, 'sessionNew' | 'relay' | 'sessionEnd'> & {
    /** Sessions that were still on their way in are lost. */
    lost(): void;
  };
  changed(): void;
}

/**
 * A second way in, for devices on the same network: they reach this computer directly, even while the internet or the
 * server is down. It knows this one computer, under the id that the internet server gave it.
 */
export class LanDoor {
  private server: RunningServer | null = null;
  private client: SignalingClient | null = null;
  private key = '';
  private hostId: string | null = null;
  private ready = false;
  private work: Promise<void> = Promise.resolve();

  constructor(private readonly d: DoorDeps) {}

  /** null: closed. */
  set(hostId: string | null): Promise<void> {
    this.work = this.work.then(async () => {
      if (hostId === this.hostId) return;
      await this.shut();
      if (hostId) await this.open(hostId);
    }).catch(() => {
      // The internet server still leads here.
    }).finally(() => this.d.changed());
    return this.work;
  }

  private async open(hostId: string): Promise<void> {
    this.key = await this.d.key();
    // Its register of hosts has only this one, whose secret is a new one each time.
    const dataDir = path.join(app.getPath('userData'), 'door');
    await rm(dataDir, { recursive: true, force: true });
    const serverKey = randomToken(32);
    // Computers on one network need neither STUN nor a relay.
    const server = await listenLocally(false, { dataDir, serverKey, lanKey: this.key, stunUrls: [] });
    if (!server) return;
    this.server = server;
    this.hostId = hostId;
    const { events } = this.d;
    this.client = new SignalingClient(`ws://127.0.0.1:${server.port}/ws`, this.d.hostName, { hostId, hostSecret: randomToken(32) }, {
      online: () => this.setReady(true),
      plan: () => {},
      offline: () => {
        this.setReady(false);
        events.lost();
      },
      replaced: () => {},
      sessionNew: (id, ip, ice) => events.sessionNew(MARK + id, ip, ice),
      relay: (id, data) => events.relay(MARK + id, data),
      sessionEnd: (id, reason) => events.sessionEnd(MARK + id, reason),
      problem: () => {},
      wake: () => {},
    }, serverKey);
    this.client.start();
  }

  private async shut(): Promise<void> {
    this.client?.stop();
    this.client = null;
    const { server } = this;
    this.server = null;
    this.hostId = null;
    this.ready = false;
    await server?.close().catch(() => {});
  }

  private setReady(on: boolean): void {
    this.ready = on;
    this.d.changed();
  }

  get port(): number | null {
    return this.ready ? this.server!.port : null;
  }

  /** What clients should know. Null before the first time it opened. */
  info(addresses: readonly string[]): LanInfo | null {
    if (!this.key) return null;
    const { port } = this;
    return { addresses: port === null ? [] : addresses.slice(0, MAX_ADDRESSES), port: port ?? 1, key: this.key };
  }

  relay(id: string, data: PeerFromHost): void {
    this.client?.relay(id.slice(MARK.length), data);
  }

  endSession(id: string, reason: SessionEndReason): void {
    this.client?.endSession(id.slice(MARK.length), reason);
  }
}
