import { describe, expect, test } from 'vitest';
import { GROUND_MAPS, VNKT } from '../src/core';
import type { P2 } from '../src/core/ground/graph';
import type { GroundMap } from '../src/core/ground/map';
import { apronFrame, fitFrame, fromPx, type MapFrame, panFrame } from '../src/render/groundmap';
import { inEdgeBox } from '../src/render/groundtraffic';
import { edgeLabel, frameBoth, inView, type EdgeDir, type Insets } from '../src/render/groundview';

const AP = VNKT;
const MAP: GroundMap = GROUND_MAPS.VNKT!;

const SIZES: [number, number][] = [
  [1000, 700],
  [412, 500],
  [560, 300],
];

const INSETS: { name: string; value: Insets }[] = [
  { name: 'none', value: { top: 0, right: 0, bottom: 0, left: 0 } },
  { name: 'phone', value: { top: 8, right: 0, bottom: 60, left: 0 } },
  { name: 'desktop', value: { top: 0, right: 0, bottom: 32, left: 0 } },
];

const standPos = (id: string): P2 => {
  const s = MAP.stands.find((x) => x.id === id);
  if (!s) throw new Error(`no stand ${id}`);
  return s.stop;
};

const holdPos = (id: string): P2 => {
  const h = MAP.holds.find((x) => x.id === id);
  if (!h) throw new Error(`no hold ${id}`);
  return { x: (h.a.x + h.b.x) / 2, z: (h.a.z + h.b.z) / 2 };
};

const free = (f: MapFrame, insets: Insets) => ({
  left: insets.left,
  top: insets.top,
  right: f.w - insets.right,
  bottom: f.h - insets.bottom,
});

describe('inView', () => {
  test('follows the inset free part and its margin', () => {
    const f = fitFrame(AP, MAP, 1000, 700);
    const p = fromPx(AP, f, 500, 350);
    expect(inView(AP, f, p, { top: 0, right: 0, bottom: 0, left: 0 })).toBe(true);
    expect(inView(AP, f, p, { top: 350, right: 0, bottom: 0, left: 0 }, 40)).toBe(false);
    const near = fromPx(AP, f, 20, 350);
    expect(inView(AP, f, near, { top: 0, right: 0, bottom: 0, left: 0 }, 40)).toBe(false);
    expect(inView(AP, f, near, { top: 0, right: 0, bottom: 0, left: 0 }, 10)).toBe(true);
  });
});

describe('frameBoth', () => {
  const pairs: { ac: string; pos: P2; goal: string; to: P2 }[] = [
    { ac: 'AT72 D1', pos: standPos('D1'), goal: 'L', to: holdPos('L') },
    { ac: 'AT72 D2', pos: standPos('D2'), goal: 'L', to: holdPos('L') },
    { ac: 'AT72 D7', pos: standPos('D7'), goal: 'L', to: holdPos('L') },
    { ac: 'A330 stand 5', pos: standPos('5'), goal: 'L', to: holdPos('L') },
  ];

  for (const [w, h] of SIZES) {
    for (const insets of INSETS) {
      test(`shows the aircraft and hold at ${w}x${h} with ${insets.name} insets`, () => {
        const base = fitFrame(AP, MAP, w, h);
        const start = apronFrame(AP, MAP, base);
        for (const pair of pairs) {
          const moved = frameBoth(AP, base, start, pair.pos, pair.to, insets.value);
          expect(inView(AP, moved, pair.pos, insets.value), `${pair.ac} aircraft`).toBe(true);
          expect(inView(AP, moved, pair.to, insets.value), `${pair.ac} goal ${pair.goal}`).toBe(true);
          expect(moved.scale).toBeGreaterThanOrEqual(base.scale);
          const again = frameBoth(AP, base, moved, pair.pos, pair.to, insets.value);
          expect(again).toBe(moved);
        }
      });
    }
  }

  test('keeps the frame when both are already in view', () => {
    const base = fitFrame(AP, MAP, 1000, 700);
    const insets = { top: 0, right: 0, bottom: 0, left: 0 };
    const f = apronFrame(AP, MAP, base);
    const a = fromPx(AP, f, f.w / 2, f.h / 2);
    const b = fromPx(AP, f, f.w / 2 + 20, f.h / 2);
    expect(frameBoth(AP, base, f, a, b, insets)).toBe(f);
    const moved = frameBoth(AP, base, f, a, holdPos('L'), insets);
    expect(frameBoth(AP, base, moved, a, holdPos('L'), insets)).toBe(moved);
  });
});

describe('edgeLabel', () => {
  const dirs: [EdgeDir, number][] = [
    ['→', 0],
    ['↘', Math.PI / 4],
    ['↓', Math.PI / 2],
    ['↙', (3 * Math.PI) / 4],
    ['←', Math.PI],
    ['↖', (-3 * Math.PI) / 4],
    ['↑', -Math.PI / 2],
    ['↗', -Math.PI / 4],
  ];

  for (const [w, h] of SIZES) {
    for (const insets of INSETS) {
      test(`labels all 8 directions inside the free part at ${w}x${h} with ${insets.name} insets`, () => {
        const f = fitFrame(AP, MAP, w, h);
        const r = free(f, insets.value);
        const cx = (r.left + r.right) / 2;
        const cy = (r.top + r.bottom) / 2;
        const reach = Math.hypot(f.w, f.h) * 2;
        const size = { w: 80, h: 18 };
        for (const [dir, angle] of dirs) {
          const p = fromPx(AP, f, cx + Math.cos(angle) * reach, cy + Math.sin(angle) * reach);
          const box = edgeLabel(AP, f, p, insets.value, size);
          expect(box, dir).not.toBeNull();
          expect(box!.dir).toBe(dir);
          expect(box!.x).toBeGreaterThanOrEqual(r.left);
          expect(box!.y).toBeGreaterThanOrEqual(r.top);
          expect(box!.x + size.w).toBeLessThanOrEqual(r.right);
          expect(box!.y + size.h).toBeLessThanOrEqual(r.bottom);
        }
      });
    }
  }

  test('is null for a point in view', () => {
    const f = fitFrame(AP, MAP, 1000, 700);
    const insets = { top: 0, right: 0, bottom: 0, left: 0 };
    expect(edgeLabel(AP, f, fromPx(AP, f, 500, 350), insets, { w: 80, h: 18 })).toBeNull();
    expect(edgeLabel(AP, f, fromPx(AP, f, 10, 350), insets, { w: 80, h: 18 })).not.toBeNull();
  });
});

test('after the map was moved for the player, a drag starts where the map is', () => {
  const base = fitFrame(AP, MAP, 1000, 700);
  const outside = { ...base, cx: base.cx + 200, cy: base.cy - 90 };
  expect(panFrame(base, outside, 0, 0)).toEqual(outside);
  // further out is refused, back in is followed
  expect(panFrame(base, outside, -50, 0).cx).toBe(outside.cx);
  expect(panFrame(base, outside, 50, 0).cx).toBeCloseTo(outside.cx - 50 / base.scale);
  // from inside it stops at the edge, as always
  expect(panFrame(base, base, -50, 0).cx).toBe(base.cx);
});

test('a finger gets 44 px around the edge label, a mouse only the label', () => {
  const box = { id: 'L', x: 10, y: 100, w: 80, h: 18 };
  expect(inEdgeBox(box, 50, 109, false)).toBe(true);
  expect(inEdgeBox(box, 50, 125, false)).toBe(false);
  expect(inEdgeBox(box, 50, 130, true)).toBe(true);
  expect(inEdgeBox(box, 50, 135, true)).toBe(false);
});
