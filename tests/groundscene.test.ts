import { describe, expect, test } from 'vitest';
import { AIRPORTS, GROUND_MAPS, llToGround, sizeFor } from '../src/core';
import { unpack } from '../src/render/groundscene';
import { SIZES } from '../src/core/aircraft/size';
import { planform } from '../src/render/planform';
import { apronFrame, fitFrame, paintedHold, toPx } from '../src/render/groundmap';
import { EXAMPLE_PARKED, examplePlanes } from '../src/ui/groundRoute';
import context from '../data/ground/VNKT-context.json';
import type { GroundContext } from '../src/render/groundscene';

const ap = AIRPORTS.VNKT!;
const map = GROUND_MAPS.VNKT!;
const ctx = context as unknown as GroundContext;

function pointInRing(p: { x: number; z: number }, ring: { x: number; z: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z + 1e-12) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

describe('groundscene', () => {
  test('unpack decodes first point and half-metre steps', () => {
    expect(unpack([])).toEqual([]);
    expect(unpack([1])).toEqual([]);
    expect(unpack([100, 200])).toEqual([{ x: 50, z: 100 }]);
    expect(unpack([100, 200, 3, -2, -1, 4])).toEqual([
      { x: 50, z: 100 },
      { x: 51.5, z: 99 },
      { x: 51, z: 101 },
    ]);
  });

  test('every aircraft type has its own outline, nose forward, at its published length and span', () => {
    for (const [type, size] of Object.entries(SIZES)) {
      const all = planform(type).outline.flat();
      const xs = all.filter((_, i) => i % 2 === 0);
      const ys = all.filter((_, i) => i % 2 === 1);
      expect(Math.max(...xs), type).toBeCloseTo(size.len / 2, 1);
      expect(Math.min(...xs), type).toBeCloseTo(-size.len / 2, 1);
      expect(Math.max(...ys), type).toBeCloseTo(size.span / 2, 1);
      expect(Math.min(...ys), type).toBeCloseTo(-size.span / 2, 1);
      // the tailplane, the widest part of the last fifth, is much narrower than the wing
      const back = ys.filter((_, i) => xs[i]! < -size.len * 0.3);
      expect(Math.max(...back), type).toBeLessThan(size.span * 0.3);
    }
    expect(planform('XXXX')).toBe(planform('B738'));
    // every type has lines inside its outline, the turboprops their propellers too
    for (const type of Object.keys(SIZES)) expect(planform(type).detail.length, type).toBeGreaterThan(5);
    expect(['AT72', 'DH8D', 'DHC6', 'D228'].map((t) => planform(t).outline.length)).toEqual([3, 3, 3, 3]);
  });

  test('EXAMPLE_PARKED fits its stands, uses each stand once, none unused', () => {
    const seen = new Set<string>();
    for (const p of EXAMPLE_PARKED) {
      expect(seen.has(p.stand), `duplicate ${p.stand}`).toBe(false);
      seen.add(p.stand);
      const s = map.stands.find((st) => st.id === p.stand);
      expect(s, `stand ${p.stand}`).toBeTruthy();
      expect(s!.unused).toBe(false);
      const sz = sizeFor(p.type);
      expect(sz.span).toBeLessThanOrEqual(s!.maxSpan);
    }
    // most of the 39
    expect(EXAMPLE_PARKED.length).toBeGreaterThanOrEqual(10);
    expect(EXAMPLE_PARKED.length).toBeLessThanOrEqual(26);
    // stand 5 empty
    expect(EXAMPLE_PARKED.find((p) => p.stand === '5')).toBeUndefined();
    // at least 6 stands left empty
    const inPlay = map.stands.filter((s) => !s.unused).length;
    expect(inPlay - EXAMPLE_PARKED.length).toBeGreaterThanOrEqual(6);
    // A333 on bay 1 or 2
    const a333 = EXAMPLE_PARKED.filter((p) => p.type === 'A333');
    expect(a333.length).toBeGreaterThanOrEqual(1);
    expect(a333.every((p) => map.stands.find((s) => s.id === p.stand)!.maxSpan === 65)).toBe(true);
    // A320/B738 on other bays
    for (const p of EXAMPLE_PARKED.filter((p) => p.type === 'A320' || p.type === 'B738')) {
      expect(p.stand).toMatch(/^N?\d+$/);
    }
    // the domestic types on D stands
    for (const p of EXAMPLE_PARKED.filter((p) => ['AT72', 'DH8D', 'CRJ2', 'DHC6', 'D228'].includes(p.type))) {
      expect(p.stand.startsWith('D')).toBe(true);
    }
  });

  test('the aircraft behind the bays face the other way, on the apron, clear of every other one', () => {
    const planes = examplePlanes(ap, map);
    const behind = planes.slice(EXAMPLE_PARKED.length);
    expect(behind).toHaveLength(3);
    const bay = map.stands.find((s) => s.id === '9')!;
    const aprons = map.json.aprons.map((a) => a.map((p) => llToGround(ap, p)));
    const middle = (p: (typeof planes)[number]) => {
      const h = (p.headingDeg * Math.PI) / 180;
      const back = sizeFor(p.type).len / 2;
      return { x: p.p.x - Math.sin(h) * back, z: p.p.z + Math.cos(h) * back };
    };
    for (const b of behind) {
      expect(Math.abs(b.headingDeg - bay.headingDeg)).toBeCloseTo(180, 0);
      expect(aprons.some((a) => pointInRing(middle(b), a))).toBe(true);
      for (const o of planes.filter((o) => o !== b)) {
        const d = Math.hypot(middle(o).x - middle(b).x, middle(o).z - middle(b).z);
        expect(d).toBeGreaterThan((sizeFor(o.type).span + sizeFor(b.type).span) / 2);
      }
    }
  });

  test('no two example aircraft touch', () => {
    const shapes = examplePlanes(ap, map).map((p) => {
      const h = (p.headingDeg * Math.PI) / 180;
      const half = sizeFor(p.type).len / 2;
      const line = planform(p.type).outline[0]!;
      const ring: { x: number; z: number }[] = [];
      for (let i = 0; i < line.length; i += 2) {
        const [along, right] = [line[i]! - half, line[i + 1]!];
        ring.push({
          x: p.p.x + Math.sin(h) * along + Math.cos(h) * right,
          z: p.p.z - Math.cos(h) * along + Math.sin(h) * right,
        });
      }
      return { name: `${p.type} at ${p.p.x.toFixed(0)}, ${p.p.z.toFixed(0)}`, ring };
    });
    for (const a of shapes)
      for (const b of shapes)
        if (a !== b)
          expect(
            a.ring.some((q) => pointInRing(q, b.ring)),
            `${a.name} in ${b.name}`,
          ).toBe(false);
  });

  test('apronFrame contains every stand in play at 1200x700 and its scale is above the base scale', () => {
    const base = fitFrame(ap, map, 1200, 700);
    const f = apronFrame(ap, map, base);
    expect(f.scale).toBeGreaterThan(base.scale);
    expect(f.w).toBe(1200);
    expect(f.h).toBe(700);
    // contains every stand in play
    for (const s of map.stands) {
      if (s.unused) continue;
      for (const p of [...s.pts, ...s.out, s.stop]) {
        const px = toPx(ap, f, p);
        expect(px.x).toBeGreaterThanOrEqual(-1);
        expect(px.x).toBeLessThanOrEqual(1200 + 1);
        expect(px.y).toBeGreaterThanOrEqual(-1);
        expect(px.y).toBeLessThanOrEqual(700 + 1);
      }
    }
  });

  test('context file: every ring unpacks to finite points, all inside 6 km of the origin, and more than 10,000 buildings', () => {
    const rings = [...ctx.boundary, ...ctx.buildings, ...ctx.green, ...ctx.trees, ...ctx.water];
    const lines = [...ctx.rivers, ...ctx.fences, ...Object.values(ctx.roads).flat()];
    const all = [...rings, ...lines];
    expect(all.length).toBeGreaterThan(0);
    // counted, not expected one by one: there are over 100,000 points
    let points = 0;
    let bad = 0;
    for (const flat of all) {
      const pts = unpack(flat);
      if (!pts.length) bad++;
      points += pts.length;
      for (const p of pts) if (!(Math.hypot(p.x, p.z) <= 6000)) bad++;
    }
    expect(points).toBeGreaterThan(50_000);
    expect(bad).toBe(0);
    expect(ctx.buildings.length).toBeGreaterThan(10000);

    // the airport's four own buildings are not in it twice
    const ownRings = map.json.buildings.map((b) => b.ring.map((ll) => llToGround(ap, ll)));
    let twice = 0;
    for (const flat of ctx.buildings) {
      const pts = unpack(flat);
      const first = pts[0];
      if (!first) continue;
      if (ownRings.some((ring) => pointInRing(first, ring))) twice++;
    }
    expect(twice).toBe(0);
  });

  test('a painted hold lies on the hold line of the map and is no longer than it, and hold C is cut to the pavement', () => {
    const length = (l: { a: { x: number; z: number }; b: { x: number; z: number } }) =>
      Math.hypot(l.a.x - l.b.x, l.a.z - l.b.z);
    for (const h of map.holds) {
      const p = paintedHold(ap, map, h);
      expect(length(p), h.id).toBeGreaterThan(10);
      expect(length(p), h.id).toBeLessThanOrEqual(length(h) + 0.01);
      for (const q of [p.a, p.b]) {
        const off = (h.b.x - h.a.x) * (q.z - h.a.z) - (h.b.z - h.a.z) * (q.x - h.a.x);
        expect(Math.abs(off) / length(h), h.id).toBeLessThan(0.01);
      }
    }
    const c = map.holds.find((h) => h.id === 'C')!;
    expect(length(paintedHold(ap, map, c))).toBeLessThan(length(c) * 0.8);
  });
});
