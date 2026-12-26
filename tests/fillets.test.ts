import { expect, test } from 'vitest';
import { GROUND_MAPS, VNKT, llToGround } from '../src/core';
import type { P2 } from '../src/core/ground/graph';
import { junctionFillets, type FilletLine } from '../src/render/fillets';

const seg = (...pts: [number, number][]): P2[] => pts.map(([x, z]) => ({ x, z }));

function ringArea(ring: P2[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    a += p.x * q.z - q.x * p.z;
  }
  return Math.abs(a) / 2;
}

function distToSeg(p: P2, a: P2, b: P2): number {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const l2 = abx * abx + abz * abz;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.z - a.z) * abz) / l2)) : 0;
  return Math.hypot(p.x - (a.x + abx * t), p.z - (a.z + abz * t));
}

/** Distance from p to the line's centreline polyline. */
function distToLine(p: P2, line: FilletLine): number {
  let best = Infinity;
  for (let i = 1; i < line.pts.length; i++)
    best = Math.min(best, distToSeg(p, line.pts[i - 1]!, line.pts[i]!));
  return best;
}

test('right-angle T gives exactly 2 fillets, a right-angle cross exactly 4, a straight continuation 0', () => {
  const tee: FilletLine[] = [
    { w: 20, pts: seg([-60, 0], [60, 0]) },
    { w: 20, pts: seg([0, 0], [0, 60]) },
  ];
  const t = junctionFillets(tee);
  expect(t.length).toBe(2);
  for (const ring of t) {
    expect(ring.length).toBeGreaterThanOrEqual(10); // C, 2 tangent points, >=8 arc points
    for (const p of ring) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.z)).toBe(true);
    }
  }

  const cross: FilletLine[] = [
    { w: 20, pts: seg([-60, 0], [0, 0], [60, 0]) },
    { w: 20, pts: seg([0, -60], [0, 0], [0, 60]) },
  ];
  expect(junctionFillets(cross).length).toBe(4);

  const straight: FilletLine[] = [
    { w: 20, pts: seg([0, 0], [60, 0]) },
    { w: 20, pts: seg([60, 0], [120, 0]) },
  ];
  expect(junctionFillets(straight)).toEqual([]);
});

test('T fillets stay outside both ribbons or on their edges, with area ~ r^2 (1 - pi/4)', () => {
  const lines: FilletLine[] = [
    { w: 20, pts: seg([-60, 0], [60, 0]) },
    { w: 20, pts: seg([0, 0], [0, 60]) },
  ];
  const rings = junctionFillets(lines);
  expect(rings.length).toBe(2);
  const expected = 30 * 30 * (1 - Math.PI / 4);
  for (const ring of rings) {
    expect(Math.abs(ringArea(ring) - expected) / expected).toBeLessThan(0.03);
    for (const p of ring)
      for (const l of lines) expect(distToLine(p, l)).toBeGreaterThanOrEqual(l.w / 2 - 0.05);
  }
});

test('short arms shrink the radius', () => {
  // stem usable length is 35 - 10 = 25 m, so r = min(30, 0.8 * 25 * tan(45°)) = 20 m
  const lines: FilletLine[] = [
    { w: 20, pts: seg([-60, 0], [60, 0]) },
    { w: 20, pts: seg([0, 0], [0, 35]) },
  ];
  const rings = junctionFillets(lines);
  expect(rings.length).toBe(2);
  const expected = 20 * 20 * (1 - Math.PI / 4);
  for (const ring of rings) expect(Math.abs(ringArea(ring) - expected) / expected).toBeLessThan(0.03);
});

test('degenerate input gives []', () => {
  expect(junctionFillets([])).toEqual([]);
  expect(junctionFillets([{ w: 20, pts: [] }])).toEqual([]);
  expect(junctionFillets([{ w: 20, pts: seg([0, 0]) }])).toEqual([]);
  expect(
    junctionFillets([
      { w: 20, pts: seg([0, 0], [0, 0]) },
      { w: 20, pts: seg([5, 0], [5, 10]) },
    ]),
  ).toEqual([]);
  expect(junctionFillets([{ w: 20, pts: seg([0, 0], [100, 0]) }])).toEqual([]);
  expect(
    junctionFillets([
      { w: 20, pts: seg([0, 0], [100, 0]) },
      { w: 20, pts: seg([500, 0], [600, 0]) },
    ]),
  ).toEqual([]);
});

test("Kathmandu's open taxiways give many finite rings, each under 1,500 m²", () => {
  const map = GROUND_MAPS.VNKT!;
  const lines: FilletLine[] = map.json.taxiways
    .filter((t) => t.status === 'open')
    .map((t) => ({ w: t.w, pts: t.pts.map((p) => llToGround(VNKT, p)) }));
  const rings = junctionFillets(lines);
  expect(rings.length).toBeGreaterThan(10);
  for (const ring of rings) {
    for (const p of ring) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.z)).toBe(true);
    }
    expect(ringArea(ring)).toBeLessThan(1500);
  }
});
