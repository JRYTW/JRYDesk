import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import type { PrivacyNews, PrivacyRefusal } from './protocol.ts';
import type { ServiceLink } from './service-link.ts';

/** Windows 10 2004; older versions would show the black windows to the remote side as well. */
const FIRST_BUILD = 19041;
const CHILD_MS = 10_000;
/** Shorter, because the program of the user is tried next. */
const SERVICE_MS = 5_000;
const MAX_LINE = 4096;

export const privacySupported = (release = os.release()): boolean => {
  const [major = 0, , build = 0] = release.split('.').map(Number);
  return major > 10 || (major === 10 && build >= FIRST_BUILD);
};

export class PrivacyError extends Error {
  readonly reason: PrivacyRefusal;
  constructor(reason: PrivacyRefusal) {
    super(`privacy screen refused: ${reason}`);
    this.reason = reason;
  }
}

/**
 * above: also covers Start, flyouts and programs with administrator rights, and blocks local input for those programs.
 * touch: touch and pen input is blocked, not only mouse and keyboard. Both need the system service.
 */
export interface PrivacyStrength { above: boolean; touch: boolean }

/** `exit`: someone at the computer held Esc for 3 s; end every session. `gone`: the screen went away by itself. */
export interface PrivacyEvents { exit: []; gone: [] }

type Start = (file: string, args: string[]) => ChildProcess;
const start: Start = (file, args) => spawn(file, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });

interface Listener {
  on(strength: PrivacyStrength): void;
  exit(): void;
  /** Not black, or no longer. */
  end(reason: PrivacyRefusal): void;
}
/** One way of making the screens black. */
interface Cover {
  timeout: number;
  show(names: readonly string[]): void;
  end(): void;
}
interface Attempt { cover: Cover; cancel(): void }

/**
 * Black windows over every monitor of this computer, and no local input. The system service does it when this host is in
 * charge of one, otherwise a program of its own. Either way all of this ends as soon as JRYDesk does, also by a crash.
 */
export class PrivacyScreen extends EventEmitter<PrivacyEvents> {
  private readonly exe: string;
  private readonly link: ServiceLink | null;
  private readonly run: Start;
  private showing: Promise<void> | null = null;
  private current: Attempt | null = null;
  private names: readonly string[] = [];
  private how: PrivacyStrength | null = null;

  constructor(exe: string, link: ServiceLink | null = null, run: Start = start) {
    super();
    this.exe = exe;
    this.link = link;
    this.run = run;
  }

  /** Black, or about to be. */
  get active(): boolean {
    return this.showing !== null;
  }

  /** What is blocked; null until the screens are black. */
  get strength(): PrivacyStrength | null {
    return this.how;
  }

  /** Resolves once the screens are black. With new names while it is on, only the text changes. Rejects with PrivacyError. */
  show(names: readonly string[]): Promise<void> {
    this.names = names;
    if (this.showing) {
      this.current?.cover.show(names);
      return this.showing;
    }
    const showing: Promise<void> = this.open((): boolean => this.showing === showing).catch((e: unknown) => {
      if (this.showing === showing) this.showing = null;
      throw e;
    });
    this.showing = showing;
    return showing;
  }

  /** The screens are visible again a moment later, which this does not wait for. */
  hide(): void {
    const attempt = this.current;
    this.current = this.showing = this.how = null;
    attempt?.cancel();
  }

  private async open(wanted: () => boolean): Promise<void> {
    const { link } = this;
    if (link?.mode === 'active') {
      try {
        return await this.attempt((l) => serviceCover(link, l));
      } catch (e) {
        if (!wanted() || !(e instanceof PrivacyError) || e.reason !== 'start') throw e;
      }
    }
    return this.attempt((l) => programCover(this.run(this.exe, ['privacy']), l));
  }

  private attempt(make: (listener: Listener) => Cover): Promise<void> {
    return new Promise((resolve, reject) => {
      let on = false;
      const stop = (reason: PrivacyRefusal) => {
        clearTimeout(timer);
        reject(new PrivacyError(reason));
        cover.end();
      };
      const attempt: Attempt = { cancel: () => stop('start'), cover: make({
        on: (strength) => {
          if (this.current !== attempt) return;
          on = true;
          this.how = strength;
          clearTimeout(timer);
          resolve();
        },
        exit: () => {
          if (this.current === attempt) this.emit('exit');
        },
        end: (reason) => {
          if (this.current !== attempt) return;
          this.current = this.how = null;
          stop(reason);
          if (!on) return;
          this.showing = null;
          this.emit('gone');
        },
      }) };
      const { cover } = attempt;
      const timer = setTimeout(() => {
        if (this.current === attempt) this.current = null;
        stop('start');
      }, cover.timeout);
      this.current = attempt;
      cover.show(this.names);
    });
  }
}

/** The program ends, and with it the black screens, as soon as its stdin closes. */
function programCover(child: ChildProcess, listener: Listener): Cover {
  let buffer = '';
  child.once('error', () => listener.end('start'));
  child.once('exit', () => listener.end('start'));
  child.stdin?.on('error', () => undefined);
  child.stdout?.setEncoding('utf8').on('data', (part: string) => {
    buffer += part;
    if (buffer.length > MAX_LINE) return listener.end('start');
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const l of lines) {
      const m = parse(l);
      if (m?.t === 'on') listener.on({ above: m.above === true, touch: m.touch === true });
      else if (m?.t === 'exit') listener.exit();
      else if (m?.t === 'refused') listener.end(m.reason === 'unsupported' || m.reason === 'capture' || m.reason === 'input' ? m.reason : 'start');
    }
  });
  return {
    timeout: CHILD_MS,
    show: (names) => void child.stdin?.write(`${JSON.stringify({ t: 'show', names })}\n`),
    end: () => {
      // Without its input it ends by itself and shows the pointer again.
      child.stdin?.end();
      setTimeout(() => child.kill(), 500).unref();
    },
  };
}

/** Different for each cover, so that late news of the one before are told apart. */
let lastId = 0;

/** The black screens end with the connection to the service. */
function serviceCover(link: ServiceLink, listener: Listener): Cover {
  const id = ++lastId;
  const news = (n: PrivacyNews) => {
    if (n.id !== id) return;
    if (n.what === 'on') listener.on({ above: n.above, touch: n.touch });
    else if (n.what === 'exit') listener.exit();
    else listener.end(n.what === 'refused' ? n.reason : 'start');
  };
  const mode = () => listener.end('start');
  link.on('privacy', news);
  link.on('mode', mode);
  return {
    timeout: SERVICE_MS,
    show: (names) => {
      if (!link.privacy(id, names)) listener.end('start');
    },
    end: () => {
      link.off('privacy', news);
      link.off('mode', mode);
      link.privacy(id, null);
    },
  };
}

function parse(line: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(line);
    return typeof v === 'object' ? (v as Record<string, unknown> | null) : null;
  } catch {
    return null;
  }
}
