/** One second of what WebRTC measured. */
export interface Sample {
  /** Milliseconds, only ever growing. */
  at: number;
  /** Available bandwidth; 0 while unknown. */
  estimateKbps: number;
  /** What was really sent. */
  kbps: number;
  rttMs: number;
  /** How long a packet waited in this PC before it was sent; it does when the encoder makes more than fits through. */
  sendMs?: number;
  /** Share of packets lost, 0 to 1. */
  loss: number;
  /** Frames that the screen delivered; it delivers none while nothing changes. */
  screenFps: number;
  /** Frames that were encoded. */
  fps: number;
  /** Frames that the client can take at most, see FrameCap. */
  cap?: number;
  /** How coarse the H.264 picture is, 0 to 51; null if the encoder does not say. */
  qp: number | null;
}

export interface Level {
  longSide: number;
  maxFramerate: number;
  /**
   * `text` refuses to get coarser than QP 35, so on a slow line it makes more than fits through and the picture falls
   * seconds behind. It is right for a picture that stands still, which it keeps refining.
   */
  hint: 'motion' | 'text';
}

/**
 * From best to worst, with the bandwidth that a busy desktop of 1920 pixels needs to stay readable. Pictures become fewer
 * before they become smaller: at its own size, text that scrolls is the last picture moved by a few pixels and costs next
 * to nothing, but scaled down every picture is a new one, which takes more bandwidth and looks worse.
 */
const LEVELS: readonly { size: 'all' | 'full' | 'small' | 'least'; maxFramerate: number; kbps: number }[] = [
  { size: 'all', maxFramerate: 60, kbps: 12_000 },
  { size: 'full', maxFramerate: 60, kbps: 4000 },
  { size: 'full', maxFramerate: 30, kbps: 1200 },
  { size: 'full', maxFramerate: 15, kbps: 500 },
  { size: 'small', maxFramerate: 15, kbps: 250 },
  { size: 'least', maxFramerate: 15, kbps: 0 },
];
/** The same for a film, which changes all over and is as dear at any size: there smaller pictures do save something. */
const FILM: Partial<Record<number, { longSide: number; maxFramerate: number }>> = {
  2: { longSide: 1600, maxFramerate: 30 }, 3: { longSide: 1280, maxFramerate: 30 },
};
/** Coarser than text that moves ever gets, for so many seconds. */
const FILM_QP = 42;
const FILM_SAMPLES = 3;
/** A film ends some time, and only a try at the full size can tell. */
const FILM_MS = 20_000;
const FILM_MAX_MS = 160_000;
/** Larger displays are halved, which keeps edges where they are. */
const FULL_SIDE = 2600;

/**
 * Nothing is known about the line at first. Too much would fill the queues of a mobile network, which then holds up the
 * picture for seconds, so it begins with a small picture and takes what the first measurements allow at once.
 */
const SMALL = 4;
const FIRST = SMALL;
/** A new size begins with a whole picture, which takes about so many bits for each pixel. It must not hold up others for long. */
const WHOLE_BITS = 0.35;
const WHOLE_MS = 500;
/** On a slow line the picture gets its full size after so many samples without work, and one or two more if it will take long. */
const REST_SAMPLES = 2;
/** A caret that blinks is no work. */
const REST_KBPS = 40;
/** Nor is a picture that only gets finer, second by second, or is fine already. */
const FINE_QP = 20;
const EASY_QP = 24;
const FINER_QP = 31;
const FINER_STEP = 2;
const REST_FIRST_MS = 3000;
const FIRST_MS = 12_000;
/** Two samples in a row, so within two seconds. */
const DOWN_SAMPLES = 2;
const UP_MS = 8000;
const UP_MAX_MS = 64_000;
/** So long the estimate takes to follow when more is tried. Until then only the line itself can say that it is too much. */
const TRY_MS = 3000;
/** Bandwidth that has to be there on top of the need before going up. */
const HEADROOM = 1.2;
/** From here on small text is hard to read. */
const COARSE_QP = 34;
const STILL_FPS = 5;
const MOVING_FPS = 10;
/** On a slow line a few pictures now and then are better sharp, too: moving ones would stay as coarse as they came. */
const SLOW_STILL_FPS = 10;
const SLOW_MOVING_FPS = 14;
const STILL_SAMPLES = 2;
/** More delay than the connection has by itself means that a queue is filling up. */
const QUEUE_MS = 150;
/** Packets wait so long in this PC only when there are too many. */
const SEND_MS = 100;
/** So long a slow picture is explained by a line that was too full. */
const BLAME_MS = 5000;
const HEAVY_LOSS = 0.1;

/** Chooses size and frame rate for `auto` (spec 2.14): down fast, up slowly, and sharp when nothing moves. */
export class AutoQuality {
  private index = FIRST;
  /** Until when the first measurements count more; 0 before there were any. */
  private firstUntil = 0;
  private jammedAt = -Infinity;
  private bad = 0;
  private quiet = 0;
  private still = false;
  private rest = 0;
  private lastQp = 0;
  /** Too slow for a whole picture in full size between two others. */
  private slow = true;
  /** Since when the picture has its full size only because nothing happens. */
  private restSince: number | null = null;
  private bestRtt = Infinity;
  /** Since when the bandwidth is enough for more, and for which level it was enough all that time. */
  private enough: { since: number; index: number } | null = null;
  /** Since when the present level is no effort. */
  private easySince: number | null = null;
  private wait = UP_MS;
  private triedAt = -Infinity;
  private film = false;
  private coarse = 0;
  private filmSince = -Infinity;
  private filmWait = FILM_MS;

  /** `screen` is the long side of the display. */
  constructor(private readonly screen: () => number) {}

  get level(): Level {
    const { full } = this;
    const film = this.film && FILM[this.index];
    if (film && !this.still) return { ...film, longSide: Math.min(film.longSide, full), hint: 'motion' };
    const { size, maxFramerate } = LEVELS[this.index]!;
    const longSide = { all: Infinity, full, small: Math.min(1280, full / 1.5), least: Math.min(960, full / 2) }[size];
    // One sharp picture costs little when no other follows.
    const sharp = this.still && (!this.slow || this.restSince !== null);
    return { longSide: sharp ? Infinity : longSide, maxFramerate, hint: this.still ? 'text' : 'motion' };
  }

  /** The line itself was too full a moment ago, whatever a client says about its own speed. */
  jammed(at: number): boolean {
    return at - this.jammedAt < BLAME_MS;
  }

  add(s: Sample): Level {
    this.firstUntil ||= s.at + FIRST_MS;
    this.quiet = s.screenFps <= (this.slow ? SLOW_STILL_FPS : STILL_FPS) ? this.quiet + 1 : 0;
    if (this.quiet >= STILL_SAMPLES) this.still = true;
    else if (s.screenFps > (this.slow ? SLOW_MOVING_FPS : MOVING_FPS)) this.still = false;
    if (s.rttMs > 0) this.bestRtt = Math.min(this.bestRtt, s.rttMs);

    const pixels = this.full ** 2 * (9 / 16);
    const wholeMs = s.estimateKbps > 0 ? (pixels * WHOLE_BITS) / s.estimateKbps : Infinity;
    if (s.estimateKbps > 0) this.slow = wholeMs > WHOLE_MS;
    // A low estimate alone says nothing: it does not grow while little is sent, and most desktops need little.
    const { maxFramerate } = this.level;
    const poor = s.qp === null || s.qp > COARSE_QP || s.fps < Math.min(s.screenFps, maxFramerate, s.cap ?? Infinity) * 0.7;
    const trying = s.at - this.triedAt <= TRY_MS;
    const strained = !trying && poor && s.kbps > s.estimateKbps * 0.7;
    this.watchFilm(s, strained);
    // A single picture after a click always waits a little.
    const congested = s.loss > HEAVY_LOSS || s.rttMs > this.bestRtt + QUEUE_MS || (!this.still && !trying && (s.sendMs ?? 0) > SEND_MS);
    if (congested || strained) this.jammedAt = s.at;
    this.pause(s, congested, wholeMs);
    const fits = this.fitting(s.estimateKbps);
    if (s.estimateKbps > 0 && ((strained && fits > this.index) || congested)) this.worse(s, congested ? Math.max(fits, this.index + 1) : fits);
    else {
      this.bad = 0;
      this.better(s, strained);
    }
    return this.level;
  }

  /** While someone works, the picture stays small on a slow line; it gets its full size once nothing happens. */
  private pause(s: Sample, congested: boolean, wholeMs: number): void {
    const finer = s.qp !== null && (s.qp <= FINE_QP || (s.qp <= FINER_QP && this.lastQp - s.qp >= FINER_STEP));
    this.lastQp = s.qp ?? 0;
    this.rest = this.still && (s.kbps < REST_KBPS || finer) && !congested ? this.rest + 1 : 0;
    if (this.restSince !== null) {
      // The first seconds are the whole picture itself.
      if (this.still && (this.rest > 0 || s.at - this.restSince < REST_FIRST_MS + wholeMs)) return;
      this.restSince = null;
      this.rest = 0;
      // The whole picture is there already, and it did no harm. So what moves now may keep its size.
      if (!this.still && !congested && this.index >= SMALL) {
        this.index = SMALL - 1;
        this.triedAt = s.at;
      }
    }
    if (!this.slow || !this.still) return;
    // What has its full size already may keep it until there is something to do.
    if (this.rest > (this.index < SMALL ? 0 : REST_SAMPLES + Math.min(2, wholeMs / 1000))) this.restSince = s.at;
    else if (this.rest === 0) this.index = Math.max(this.index, SMALL);
  }

  private watchFilm(s: Sample, strained: boolean): void {
    if (this.film) {
      if (!this.still && this.index > 1 && s.at - this.filmSince < this.filmWait) return;
      // What comes after a pause is something else.
      if (this.still) this.filmWait = FILM_MS;
      this.film = false;
      this.filmSince = s.at;
      this.coarse = 0;
      return;
    }
    this.coarse = strained && (s.qp ?? 0) > FILM_QP && FILM[this.index] ? this.coarse + 1 : 0;
    if (this.coarse < FILM_SAMPLES) return;
    this.filmWait = s.at - this.filmSince < FILM_MS ? Math.min(this.filmWait * 2, FILM_MAX_MS) : FILM_MS;
    this.film = true;
    this.filmSince = s.at;
  }

  private fitting(kbps: number): number {
    return Math.max(this.top, LEVELS.findIndex((l) => l.kbps <= kbps / Math.max(1, this.full / 1920) ** 2));
  }

  private get full(): number {
    return this.screen() / Math.max(1, Math.ceil(this.screen() / FULL_SIDE));
  }

  /** The first level that makes a difference on this display. */
  private get top(): number {
    return this.screen() > this.full ? 0 : 1;
  }

  private worse(s: Sample, index: number): void {
    this.enough = this.easySince = null;
    const first = s.at < this.firstUntil;
    if (++this.bad < (first ? 1 : DOWN_SAMPLES)) return;
    this.bad = 0;
    // It was tried and is too much: try less often.
    this.wait = s.at - this.triedAt < UP_MS * 2 ? Math.min(this.wait * 2, UP_MAX_MS) : UP_MS;
    this.index = Math.min(index, LEVELS.length - 1);
  }

  private better(s: Sample, strained: boolean): void {
    let fits = this.fitting(s.estimateKbps / HEADROOM);
    // The estimate does not grow while little is sent, so a picture that is fine without any effort is reason enough for a try.
    const bound = this.slow && this.index >= SMALL && (s.qp === null || s.qp > EASY_QP);
    if (this.slow && this.index >= SMALL) fits = Math.max(fits, SMALL);
    if (s.at < this.firstUntil && s.estimateKbps > 0 && !strained && fits < this.index && !this.jammed(s.at)) {
      this.index = fits;
      this.enough = this.easySince = null;
      return;
    }
    this.enough = fits < this.index ? { since: this.enough?.since ?? s.at, index: Math.max(this.enough?.index ?? 0, fits) } : null;
    this.easySince = strained ? null : (this.easySince ?? s.at);
    if (this.enough && s.at - this.enough.since >= UP_MS) this.index = this.enough.index;
    else if (this.easySince !== null && s.at - this.easySince >= this.wait && this.index > (bound ? SMALL : this.top)) {
      this.index--;
      this.triedAt = s.at;
    } else return;
    this.enough = this.easySince = null;
  }
}

const CAP_MIN = 5;
const CAP_FULL = 60;
/** So long the client still speaks of what was sent before. */
const CAP_SETTLE_MS = 3000;
/** Before more is tried. A phone is slowest while it opens the screen, so its first word is not the last. */
const CAP_MS = 4000;
/** Trouble so soon after trying more comes from that. */
const CAP_TRIED_MS = 15_000;
const CAP_MAX_MS = 240_000;
/** Between two whole pictures. They are large: on a slow line they would be the trouble, so what does not help comes less often. */
const FRESH_MS = 1500;
const FRESH_MAX_MS = 48_000;
const FRESH_HELPED_MS = 10_000;

/**
 * The frame rate that a client can decode. WebRTC does not notice when it is too slow: the frames wait there, and the
 * picture falls ever further behind.
 */
export class FrameCap {
  /** Infinity as long as the client keeps up. */
  value = Infinity;
  private loweredAt = -Infinity;
  private raisedAt = -Infinity;
  private wait = CAP_MS;
  private freshAt = -Infinity;
  private freshWait = FRESH_MS;

  /** The client decodes `fps` frames per second, and more are waiting. True when it should get a whole picture now. */
  behind(fps: number, at: number): boolean {
    this.lower(fps, at);
    const since = at - this.freshAt;
    if (since < this.freshWait) return false;
    this.freshWait = since < Math.max(FRESH_HELPED_MS, this.freshWait * 2) ? Math.min(this.freshWait * 2, FRESH_MAX_MS) : FRESH_MS;
    this.freshAt = at;
    return true;
  }

  private lower(fps: number, at: number): void {
    if (at - this.loweredAt < CAP_SETTLE_MS) return;
    // It was tried and is too much: try less often.
    this.wait = at - this.raisedAt < CAP_TRIED_MS ? Math.min(this.wait * 2, CAP_MAX_MS) : CAP_MS;
    this.value = Math.max(CAP_MIN, Math.floor(Math.min(fps, this.value, CAP_FULL) * 0.8));
    this.loweredAt = at;
  }

  /** Now and then it may have become faster. True when `value` has changed. */
  tick(at: number): boolean {
    if (this.value === Infinity || at - Math.max(this.loweredAt, this.raisedAt) < this.wait) return false;
    this.value = Math.round(this.value * 2);
    if (this.value >= CAP_FULL) this.value = Infinity;
    this.raisedAt = at;
    return true;
  }
}
