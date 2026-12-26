import { describe, expect, test } from 'vitest';
import { GROUND_MAPS, VNKT, llToGround, type LatLon, type P2 } from '../src/core';
import { fitFrame, toPx, zoomFrame, type MapFrame } from '../src/render/groundmap';
import { groundInfoAt } from '../src/ui/groundInfo';

const ap = VNKT;
const map = GROUND_MAPS.VNKT!;

function polylineMidground(pts: readonly LatLon[]): P2 {
  const gpts = pts.map((pt) => llToGround(ap, pt));
  let total = 0;
  for (let i = 1; i < gpts.length; i++) {
    total += Math.hypot(gpts[i]!.x - gpts[i - 1]!.x, gpts[i]!.z - gpts[i - 1]!.z);
  }
  let target = total / 2;
  for (let i = 1; i < gpts.length; i++) {
    const a = gpts[i - 1]!;
    const b = gpts[i]!;
    const seg = Math.hypot(b.x - a.x, b.z - a.z);
    if (seg >= target || i === gpts.length - 1) {
      const r = seg ? target / seg : 0;
      return { x: a.x + (b.x - a.x) * r, z: a.z + (b.z - a.z) * r };
    }
    target -= seg;
  }
  return gpts[0]!;
}

function atBothZooms(base: MapFrame, groundPt: P2, check: (frame: MapFrame, x: number, y: number) => void) {
  const p0 = toPx(ap, base, groundPt);
  check(base, p0.x, p0.y);
  const zoomed = zoomFrame(base, base, 6, p0.x, p0.y);
  const p1 = toPx(ap, zoomed, groundPt);
  check(zoomed, p1.x, p1.y);
}

describe('groundInfoAt', () => {
  const base = fitFrame(ap, map, 1200, 700);

  test('stand 5', () => {
    const stand5 = map.stands.find((s) => s.id === '5')!;
    atBothZooms(base, stand5.stop, (frame, x, y) => {
      const info = groundInfoAt(ap, map, frame, x, y);
      expect(info).toEqual({
        title: `Stand ${stand5.id}`,
        lines: [
          stand5.area,
          `Largest type ${stand5.maxType}, wingspan up to ${stand5.maxSpan} m`,
          stand5.pushback ? 'Needs a pushback' : 'Taxis in and out',
        ],
      });
    });
  });

  test('unused stand R1 says it is not used', () => {
    const r1 = map.stands.find((s) => s.id === 'R1')!;
    expect(r1.unused).toBe(true);
    atBothZooms(base, r1.stop, (frame, x, y) => {
      const info = groundInfoAt(ap, map, frame, x, y);
      expect(info).not.toBeNull();
      expect(info!.title).toBe(`Stand ${r1.id}`);
      expect(info!.lines).toContain('Not used in the game');
    });
  });

  test('hold E is a runway hold', () => {
    const holdE = map.holds.find((h) => h.id === 'E')!;
    const mid = { x: (holdE.a.x + holdE.b.x) / 2, z: (holdE.a.z + holdE.b.z) / 2 };
    atBothZooms(base, mid, (frame, x, y) => {
      const info = groundInfoAt(ap, map, frame, x, y);
      expect(info).toEqual({
        title: `Hold ${holdE.id}`,
        lines: [`Taxiway ${holdE.taxiway}`, 'Runway hold: stop here until cleared'],
      });
    });
  });

  test('P1 is a waiting place', () => {
    const p1 = map.holds.find((h) => h.id === 'P1')!;
    const mid = { x: (p1.a.x + p1.b.x) / 2, z: (p1.a.z + p1.b.z) / 2 };
    atBothZooms(base, mid, (frame, x, y) => {
      const info = groundInfoAt(ap, map, frame, x, y);
      expect(info).toEqual({
        title: p1.id,
        lines: [`Taxiway ${p1.taxiway}`, 'Waiting place, not the runway'],
      });
    });
  });

  test('the runway at its middle', () => {
    const { pavement } = map.json;
    const mid = polylineMidground(pavement.pts);
    const gpts = pavement.pts.map((pt) => llToGround(ap, pt));
    let lenM = 0;
    for (let i = 1; i < gpts.length; i++) {
      lenM += Math.hypot(gpts[i]!.x - gpts[i - 1]!.x, gpts[i]!.z - gpts[i - 1]!.z);
    }
    const lenStr = (Math.round(lenM / 10) * 10).toLocaleString('en-US');
    const widthStr = Math.round(pavement.w).toLocaleString('en-US');
    const expectedIds = ap.runways
      .map((r) => r.id)
      .sort()
      .join('/');

    atBothZooms(base, mid, (frame, x, y) => {
      const info = groundInfoAt(ap, map, frame, x, y);
      expect(info).toEqual({
        title: `Runway ${expectedIds}`,
        lines: [`${lenStr} m × ${widthStr} m paved`],
      });
    });
  });

  test('a point 1000 px outside gives null', () => {
    expect(groundInfoAt(ap, map, base, -1000, -1000)).toBeNull();
    const zoomed = zoomFrame(base, base, 6, -1000, -1000);
    expect(groundInfoAt(ap, map, zoomed, -1000, -1000)).toBeNull();
  });

  test('every open taxiway with a ref has a line midpoint returning Taxiway, Hold, Stand or P', () => {
    const refs = [
      ...new Set(map.json.taxiways.filter((t) => t.status === 'open' && t.ref).map((t) => t.ref!)),
    ];
    expect(refs.length).toBeGreaterThan(0);

    for (const ref of refs) {
      const lines = map.json.taxiways.filter((t) => t.status === 'open' && t.ref === ref);
      const midpoints = lines.map((t) => polylineMidground(t.pts));

      const matchedBase = midpoints.some((m) => {
        const p = toPx(ap, base, m);
        const info = groundInfoAt(ap, map, base, p.x, p.y);
        return info !== null && /^(Taxiway|Hold|Stand|P)/.test(info.title);
      });
      expect(matchedBase).toBe(true);

      const matchedZoomed = midpoints.some((m) => {
        const p0 = toPx(ap, base, m);
        const zoomed = zoomFrame(base, base, 6, p0.x, p0.y);
        const p1 = toPx(ap, zoomed, m);
        const info = groundInfoAt(ap, map, zoomed, p1.x, p1.y);
        return info !== null && /^(Taxiway|Hold|Stand|P)/.test(info.title);
      });
      expect(matchedZoomed).toBe(true);
    }
  });
});
