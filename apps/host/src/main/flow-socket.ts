import type { Socket } from 'node:net';
import { TUNNEL_DATA_BYTES, TUNNEL_WINDOW } from '@jrydesk/protocol';

/** How long a program may take to accept the last bytes after the other side is done. */
const LINGER_MS = 10_000;

export interface FlowEvents {
  /** The next piece is read when this has resolved. */
  data(data: Uint8Array): Promise<void>;
  /** The program sends nothing more, but may still read. */
  end(): void;
  /** Once, also after close(). `error`: it broke off. */
  closed(error: NodeJS.ErrnoException | null): void;
}

/** A TCP connection to a program that is read no faster than the far end of the tunnel allows. Needs `allowHalfOpen`. */
export class FlowSocket {
  private budget = 0;
  private reading = false;
  private error: NodeJS.ErrnoException | null = null;

  constructor(private readonly socket: Socket, private readonly on: FlowEvents) {
    socket.setNoDelay(true);
    socket.on('readable', () => void this.read());
    socket.on('end', () => on.end());
    socket.on('error', (e) => (this.error = e));
    socket.on('close', () => on.closed(this.error));
  }

  /** The far end can take this many more bytes, though never more than one window. */
  credit(bytes: number): void {
    this.budget = Math.min(TUNNEL_WINDOW, this.budget + bytes);
    void this.read();
  }

  private async read(): Promise<void> {
    if (this.reading) return;
    this.reading = true;
    try {
      while (!this.socket.destroyed) {
        const { readableLength } = this.socket;
        const size = Math.min(readableLength, this.budget, TUNNEL_DATA_BYTES);
        if (size === 0) {
          // With nothing there, this is what makes the socket fetch more, or notice the end.
          if (readableLength === 0) this.socket.read();
          return;
        }
        this.budget -= size;
        await this.on.data(this.socket.read(size) as Buffer);
      }
    } finally {
      this.reading = false;
    }
  }

  /** Resolves when the program has taken it, and rejects when it is gone. */
  write(data: Uint8Array): Promise<void> {
    return new Promise((resolve, reject) => this.socket.write(data, (e) => (e ? reject(e) : resolve())));
  }

  /** Nothing more will be written. */
  end(): void {
    this.socket.end();
  }

  /** What was written before still arrives, if the program takes it soon. */
  close(): void {
    this.socket.removeAllListeners('readable');
    this.socket.destroySoon();
    const timer = setTimeout(() => this.socket.destroy(), LINGER_MS);
    this.socket.once('close', () => clearTimeout(timer));
  }

  destroy(): void {
    this.socket.destroy();
  }
}
