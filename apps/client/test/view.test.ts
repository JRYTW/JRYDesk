import { describe, expect, it } from 'vitest';
import { ViewTransform } from '../src/input/view.ts';

const none = { top: 0, right: 0, bottom: 0, left: 0 };
const make = (w = 400, h = 800, safe = none, kb = 0) => {
  const v = new ViewTransform();
  v.setStage(w, h, safe, kb);
  v.setVideo(1600, 900);
  return v;
};

describe('coordinate mapping', () => {
  it('letterboxes and centres', () => {
    const v = make();
    expect([v.contentWidth, v.contentHeight, v.left, v.top]).toEqual([400, 225, 0, 287.5]);
    expect(v.toNorm(200, 400)).toEqual({ x: 0.5, y: 0.5 });
    expect(v.toNorm(0, 287.5)).toEqual({ x: 0, y: 0 });
    expect(v.toNorm(100, 0)).toEqual({ x: 0.25, y: 0 });
    expect(v.toNorm(999, 999)).toEqual({ x: 1, y: 1 });
    expect(v.contains(100, 280, 24)).toBe(true);
    expect(v.contains(100, 100, 24)).toBe(false);
  });
  it('is safe before the first frame', () => {
    const v = new ViewTransform();
    expect(v.toNorm(5, 5)).toEqual({ x: 0, y: 0 });
    expect(v.contains(5, 5)).toBe(false);
    expect(v.pannable).toBe(false);
  });
  it('keeps the point under the pinch centre', () => {
    const v = make(800, 450);
    const before = v.toNorm(120, 350);
    v.zoomAt(120, 350, 4);
    const after = v.toNorm(120, 350);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });
  it('limits zoom to 1..6 and returns to the centred picture', () => {
    const v = make();
    v.zoomAt(100, 300, 100);
    expect(v.zoom).toBe(6);
    v.zoomAt(100, 300, 0.001);
    expect([v.zoom, v.left, v.top]).toEqual([1, 0, 287.5]);
  });
  it('clamps panning to the picture', () => {
    const v = make();
    v.zoomAt(200, 400, 2);
    v.panBy(5000, 0);
    expect(v.left).toBe(0);
    v.panBy(-5000, 0);
    expect(v.left).toBe(-400);
    expect(v.toNorm(400, 400).x).toBe(1);
  });
  it('avoids safe areas', () => {
    const v = make(844, 390, { top: 0, right: 47, bottom: 21, left: 47 });
    expect(v.contentHeight).toBeCloseTo(369);
    v.zoomAt(422, 180, 3);
    v.panBy(9999, 9999);
    expect([v.left, v.top]).toEqual([47, 0]);
  });
  it('makes the hidden part reachable above the keyboard without shrinking the picture', () => {
    const v = make(844, 390, none, 300);
    expect(v.contentHeight).toBe(390);
    expect(v.pannable).toBe(true);
    v.reveal(0.5, 1);
    expect(v.top + v.contentHeight).toBe(90);
  });
  it('follows the cursor only as far as needed', () => {
    const v = make(800, 450);
    v.zoomAt(400, 225, 3);
    const left = v.left;
    v.reveal(0.5, 0.5);
    expect(v.left).toBe(left);
    v.reveal(0.9, 0.5);
    expect(v.left + 0.9 * v.contentWidth).toBeCloseTo(640);
  });
  it('survives rotation and resolution changes', () => {
    const v = make();
    v.zoomAt(200, 400, 3);
    v.setVideo(1280, 720);
    expect(v.zoom).toBe(3);
    const c = v.toNorm(200, 400);
    v.setStage(800, 400, none, 0);
    expect(v.toNorm(400, 200).x).toBeCloseTo(c.x);
    v.setVideo(1080, 1920);
    expect(v.zoom).toBe(1);
  });
  it('shows real pixels, scrolls when they do not fit, and goes back to fitting', () => {
    const v = make(800, 450);
    v.setActual(1600);
    expect([v.contentWidth, v.contentHeight, v.pannable]).toEqual([1600, 900, true]);
    v.panBy(-9999, -9999);
    expect([v.left, v.top]).toEqual([-800, -450]);
    expect(v.toNorm(800, 450)).toEqual({ x: 1, y: 1 });
    v.setActual(400);
    expect([v.left, v.top, v.contentWidth]).toEqual([200, 112.5, 400]);
    v.setActual(null);
    expect([v.contentWidth, v.left]).toEqual([800, 0]);
  });
});
