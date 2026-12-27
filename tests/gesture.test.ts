import { describe, expect, test } from 'vitest';
import { GROUND_MAPS, VNKT, type P2 } from '../src/core';
import { MapGesture } from '../src/render/gesture';
import { hitTest, zoomView, type HitMap, type View } from '../src/render/common';
import { fitFrame, fromPx, panFrame, zoomFrame, type MapFrame } from '../src/render/groundmap';
import { pickPlace } from '../src/ui/groundBuild';

const map = GROUND_MAPS.VNKT!;

function awayFromStand(id: string, m: number): P2 {
  const s = map.stands.find((x) => x.id === id)!;
  let other = map.stands.find((x) => x !== s)!.stop;
  let bd = Infinity;
  for (const x of map.stands) {
    if (x === s) continue;
    const d = Math.hypot(x.stop.x - s.stop.x, x.stop.z - s.stop.z);
    if (d < bd) [bd, other] = [d, x.stop];
  }
  const len = Math.hypot(other.x - s.stop.x, other.z - s.stop.z);
  const u = { x: (s.stop.x - other.x) / len, z: (s.stop.z - other.z) / len };
  return { x: s.stop.x + u.x * m, z: s.stop.z + u.z * m };
}

describe('MapGesture', () => {
  test('mouse pan waits for 4 px, then pans the whole way', () => {
    const g = new MapGesture();
    g.down(1, 100, 100, false);
    expect(g.move(1, 103, 100)).toBeNull();
    const m = g.move(1, 106, 102);
    expect(m).toEqual({ dx: 6, dy: 2, k: 1, px: 106, py: 102 });
    const n = g.move(1, 110, 105);
    expect(n).toEqual({ dx: 4, dy: 3, k: 1, px: 110, py: 105 });
  });

  test('touch pan waits for 10 px', () => {
    const g = new MapGesture();
    g.down(1, 100, 100, true);
    expect(g.move(1, 108, 100)).toBeNull();
    const m = g.move(1, 112, 100);
    expect(m).not.toBeNull();
    expect(m!.dx).toBe(12);
    expect(m!.dy).toBe(0);
  });

  test('a mouse tap returns true only when it did not move', () => {
    const g = new MapGesture();
    g.down(1, 10, 10, false);
    expect(g.up(1)).toBe(true);

    const g2 = new MapGesture();
    g2.down(1, 10, 10, false);
    g2.move(1, 20, 10);
    expect(g2.up(1)).toBe(false);
  });

  test('pinch in and out give the right zoom factor', () => {
    const g = new MapGesture();
    g.down(1, 100, 100, true);
    g.down(2, 200, 100, true);
    // Move fingers apart: distance 100 -> 150.
    const out = g.move(2, 250, 100);
    expect(out).not.toBeNull();
    expect(out!.k).toBeCloseTo(1.5, 5);
    expect(out!.px).toBeCloseTo(175, 5);
    expect(out!.py).toBeCloseTo(100, 5);
    expect(out!.dx).toBeCloseTo(25, 5);
    expect(out!.dy).toBeCloseTo(0, 5);

    // Move back in: distance 150 -> 100.
    const inn = g.move(2, 200, 100);
    expect(inn).not.toBeNull();
    expect(inn!.k).toBeCloseTo(100 / 150, 5);
    expect(inn!.px).toBeCloseTo(150, 5);
  });

  test('the world point under the midpoint stays put with a View', () => {
    const g = new MapGesture();
    const v: View = { cx: 5, cy: -3, scale: 10, w: 800, h: 600 };
    const p1 = { x: 300, y: 250 };
    const p2 = { x: 500, y: 250 };
    g.down(1, p1.x, p1.y, true);
    g.down(2, p2.x, p2.y, true);

    const mid = { x: 400, y: 250 };
    const worldBefore = { x: v.cx + (mid.x - v.w / 2) / v.scale, y: v.cy - (mid.y - v.h / 2) / v.scale };

    // Pinch out and pan a bit.
    const m = g.move(2, 560, 270);
    expect(m).not.toBeNull();
    v.cx -= m!.dx / v.scale;
    v.cy += m!.dy / v.scale;
    zoomView(v, m!.k, m!.px, m!.py, 2.5, 60);

    const worldAfter = { x: v.cx + (m!.px - v.w / 2) / v.scale, y: v.cy - (m!.py - v.h / 2) / v.scale };
    expect(worldAfter.x).toBeCloseTo(worldBefore.x, 4);
    expect(worldAfter.y).toBeCloseTo(worldBefore.y, 4);
  });

  test('the world point under the midpoint stays put with a MapFrame', () => {
    const base = fitFrame(VNKT, map, 1200, 700);
    // Zoom in enough that panning and zooming will not hit the edges.
    let frame: MapFrame = zoomFrame(base, base, 3, 600, 350);

    const g = new MapGesture();
    const p1 = { x: 500, y: 300 };
    const p2 = { x: 700, y: 300 };
    g.down(1, p1.x, p1.y, true);
    g.down(2, p2.x, p2.y, true);

    const mid = { x: 600, y: 300 };
    const before = fromPx(VNKT, frame, mid.x, mid.y);

    // Pan and zoom in one gesture.
    const m = g.move(2, 760, 340);
    expect(m).not.toBeNull();
    frame = panFrame(base, frame, m!.dx, m!.dy);
    frame = zoomFrame(base, frame, m!.k, m!.px, m!.py);

    const after = fromPx(VNKT, frame, m!.px, m!.py);
    expect(after.x).toBeCloseTo(before.x, 2);
    expect(after.z).toBeCloseTo(before.z, 2);
  });

  test('adding a second finger does not make the map jump', () => {
    const g = new MapGesture();
    g.down(1, 100, 100, true);
    g.move(1, 115, 100); // past threshold
    // Second finger lands.
    g.down(2, 200, 100, true);
    // Tiny move of the midpoint: no big jump.
    const m = g.move(2, 201, 100);
    expect(m).not.toBeNull();
    expect(Math.abs(m!.dx)).toBeLessThan(2);
    expect(Math.abs(m!.dy)).toBeLessThan(2);
  });

  test('lifting one of two fingers does not make the map jump', () => {
    const g = new MapGesture();
    g.down(1, 100, 100, true);
    g.down(2, 200, 100, true);
    g.move(2, 220, 100); // pinch out a bit
    // Lift finger 2, finger 1 stays where it is.
    g.up(2);
    const m = g.move(1, 101, 100);
    expect(m).not.toBeNull();
    expect(m!.dx).toBeCloseTo(1, 5);
    expect(m!.dy).toBeCloseTo(0, 5);
    expect(m!.k).toBe(1);
  });

  test('after a pinch the remaining finger pans at once', () => {
    const g = new MapGesture();
    g.down(1, 100, 100, true);
    g.down(2, 200, 100, true);
    g.up(2);
    // No threshold: a 2 px move is enough.
    const m = g.move(1, 102, 100);
    expect(m).not.toBeNull();
    expect(m!.dx).toBeCloseTo(2, 5);
  });

  test('no tap after a pinch', () => {
    const g = new MapGesture();
    g.down(1, 100, 100, true);
    g.down(2, 200, 100, true);
    g.up(2);
    expect(g.up(1)).toBe(false);
  });

  test('lifting fingers after a pinch is never a tap, even without moving', () => {
    const g = new MapGesture();
    g.down(1, 100, 100, true);
    g.down(2, 200, 100, true);
    expect(g.up(1)).toBe(false);
    expect(g.up(2)).toBe(false);
  });

  test('a third finger is ignored, but can take over without a jump', () => {
    const g = new MapGesture();
    g.down(1, 100, 100, true);
    g.down(2, 200, 100, true);
    g.down(3, 300, 300, true);
    // Third finger moves: no movement reported.
    expect(g.move(3, 350, 350)).toBeNull();

    // Lift finger 1, finger 3 takes its place next to finger 2.
    g.up(1);
    // No jump from the new pair (2 at 200,100 and 3 at 300,300).
    const m = g.move(2, 201, 100);
    expect(m).not.toBeNull();
    expect(Math.abs(m!.dx)).toBeLessThan(2);
    expect(Math.abs(m!.dy)).toBeLessThan(2);
  });

  test('cancel stops the gesture and no later pointer is a tap', () => {
    const g = new MapGesture();
    g.down(1, 100, 100, true);
    g.cancel(1);
    expect(g.active).toBe(false);
    // New gesture after cancel works normally.
    g.down(1, 100, 100, false);
    expect(g.up(1)).toBe(true);
  });

  test('cancel during a pinch means no tap later', () => {
    const g = new MapGesture();
    g.down(1, 100, 100, true);
    g.down(2, 200, 100, true);
    g.cancel(1);
    // Finger 2 is still down but this gesture is cancelled.
    expect(g.up(2)).toBe(false);
  });

  test('the same id twice replaces the pointer', () => {
    const g = new MapGesture();
    g.down(1, 100, 100, false);
    g.down(1, 100, 100, false); // replace
    // Still behaves like one pointer.
    const m = g.move(1, 110, 100);
    expect(m).not.toBeNull();
    expect(m!.dx).toBe(10);
  });

  test('unknown ids are ignored', () => {
    const g = new MapGesture();
    expect(g.move(9, 0, 0)).toBeNull();
    expect(g.up(9)).toBe(false);
    g.cancel(9);
    expect(g.active).toBe(false);
  });
});

describe('hitTest reach', () => {
  const hit: HitMap = {
    targets: [{ id: 1, x: 100, y: 100 }],
    labels: [{ id: 2, rect: { x: 200, y: 200, w: 40, h: 12 } }],
  };

  test('default reach stays at 16 px', () => {
    expect(hitTest(hit, 114, 100)).toBe(1);
    expect(hitTest(hit, 118, 100)).toBeNull();
  });

  test('a larger reach hits a farther target', () => {
    expect(hitTest(hit, 125, 100, 30)).toBe(1);
    expect(hitTest(hit, 135, 100, 30)).toBeNull();
  });

  test('a larger reach finds a nearby label when nothing was hit', () => {
    // 10 px below the label box: within reach/2 (15) but not inside the box.
    expect(hitTest(hit, 210, 220, 30)).toBe(2);
    // Too far even for the larger reach.
    expect(hitTest(hit, 210, 240, 30)).toBeNull();
  });
});

describe('pickPlace reach', () => {
  test('a larger reach picks a stand farther away', () => {
    const far = awayFromStand('5', 19);
    // Default reach at 2.5 m/px: 10 px = 25 m, so 19 m is inside.
    expect(pickPlace(map, far, 2.5)).toEqual({ kind: 'stand', id: '5' });
    // At 1 m/px the 18 m around every stand counts, so 19 m is outside.
    expect(pickPlace(map, far, 1)).not.toEqual({ kind: 'stand', id: '5' });
    // Reach factor 2 makes the px limit 20 px = 20 m at 1 m/px.
    expect(pickPlace(map, far, 1, 2)).toEqual({ kind: 'stand', id: '5' });
  });
});
