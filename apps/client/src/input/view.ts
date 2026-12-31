/** Maps between stage pixels (CSS) and the remote display, through letterboxing, zoom and pan. */

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 6;

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ViewState {
  zoom: number;
  left: number;
  top: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function place(pos: number, size: number, lo: number, hi: number): number {
  const room = hi - lo;
  return size <= room ? lo + (room - size) / 2 : clamp(pos, hi - size, lo);
}

export class ViewTransform {
  width = 0;
  height = 0;
  videoWidth = 0;
  videoHeight = 0;
  zoom = 1;
  left = 0;
  top = 0;
  onChange: (() => void) | null = null;
  private safe: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  private keyboard = 0;
  private actual: number | null = null;

  /** Width of the picture at zoom 1 in CSS pixels, for a picture that is not fitted to the stage; null fits it. */
  setActual(width: number | null): void {
    if (width === this.actual) return;
    this.actual = width;
    this.zoom = 1;
    this.settle();
  }

  get state(): ViewState {
    return { zoom: this.zoom, left: this.left, top: this.top };
  }
  restore(s: ViewState): void {
    Object.assign(this, s);
    this.settle();
  }

  /** Scale at zoom 1. The keyboard does not shrink the picture; it only limits what is visible. */
  get fit(): number {
    if (!this.videoWidth || !this.videoHeight || !this.width || !this.height) return 0;
    if (this.actual) return this.actual / this.videoWidth;
    return Math.max(
      0,
      Math.min(
        (this.width - this.safe.left - this.safe.right) / this.videoWidth,
        (this.height - this.safe.top - this.safe.bottom) / this.videoHeight,
      ),
    );
  }
  get contentWidth(): number {
    return this.videoWidth * this.fit * this.zoom;
  }
  get contentHeight(): number {
    return this.videoHeight * this.fit * this.zoom;
  }
  private get area() {
    return {
      x0: this.safe.left,
      x1: this.width - this.safe.right,
      y0: this.safe.top,
      y1: this.height - Math.max(this.safe.bottom, this.keyboard),
    };
  }
  /** True when part of the picture is out of sight, so dragging should pan. */
  get pannable(): boolean {
    const a = this.area;
    return this.contentWidth > a.x1 - a.x0 + 1 || this.contentHeight > a.y1 - a.y0 + 1;
  }

  setStage(width: number, height: number, safe: Insets, keyboard: number): void {
    const centre = this.fit ? this.toNorm(this.width / 2, this.height / 2) : null;
    const resized = width !== this.width || height !== this.height;
    this.width = width;
    this.height = height;
    this.safe = safe;
    this.keyboard = keyboard;
    if (resized && centre) {
      this.left = width / 2 - centre.x * this.contentWidth;
      this.top = height / 2 - centre.y * this.contentHeight;
    }
    this.settle();
  }

  setVideo(width: number, height: number): void {
    if (width === this.videoWidth && height === this.videoHeight) return;
    const aspect = this.videoHeight ? this.videoWidth / this.videoHeight : 0;
    this.videoWidth = width;
    this.videoHeight = height;
    // The encoder changes resolution under load; only another shape means another display.
    if (Math.abs(aspect - width / height) > 0.02) this.zoom = 1;
    this.settle();
  }

  /** Stage point to 0..1 of the remote display, clamped to its edges. */
  toNorm(x: number, y: number): { x: number; y: number } {
    const w = this.contentWidth;
    const h = this.contentHeight;
    if (!w || !h) return { x: 0, y: 0 };
    return { x: clamp((x - this.left) / w, 0, 1), y: clamp((y - this.top) / h, 0, 1) };
  }

  /** Whether a stage point is on the picture, give or take `margin` px. */
  contains(x: number, y: number, margin = 0): boolean {
    return (
      this.fit > 0 &&
      x >= this.left - margin &&
      y >= this.top - margin &&
      x <= this.left + this.contentWidth + margin &&
      y <= this.top + this.contentHeight + margin
    );
  }

  zoomAt(x: number, y: number, factor: number): void {
    const next = clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    const k = next / this.zoom;
    this.zoom = next;
    this.left = x - (x - this.left) * k;
    this.top = y - (y - this.top) * k;
    this.settle();
  }

  panBy(dx: number, dy: number): void {
    this.left += dx;
    this.top += dy;
    this.settle();
  }

  /** Pans as little as needed to keep a remote point away from the edges of the visible area. */
  reveal(nx: number, ny: number): void {
    if (!this.pannable) return;
    const a = this.area;
    const mx = (a.x1 - a.x0) * 0.2;
    const my = (a.y1 - a.y0) * 0.2;
    const px = this.left + nx * this.contentWidth;
    const py = this.top + ny * this.contentHeight;
    const dx = clamp(px, a.x0 + mx, a.x1 - mx) - px;
    const dy = clamp(py, a.y0 + my, a.y1 - my) - py;
    if (dx || dy) this.panBy(dx, dy);
  }

  private settle(): void {
    const a = this.area;
    this.left = place(this.left, this.contentWidth, a.x0, a.x1);
    this.top = place(this.top, this.contentHeight, a.y0, a.y1);
    this.onChange?.();
  }
}
