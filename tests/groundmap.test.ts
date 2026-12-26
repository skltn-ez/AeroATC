import { describe, expect, test } from 'vitest';
import { GROUND_MAPS, VNKT, llToGround } from '../src/core';
import {
  detailAt,
  fitFrame,
  fromPx,
  pickStandOrHold,
  placeLabels,
  standGroups,
  toPx,
  zoomFrame,
} from '../src/render/groundmap';
import { routeInfo } from '../src/ui/groundRoute';
import { menuTabs } from '../src/ui/overlays';
import { scenariosFor } from '../src/game/scenarios';

const ap = VNKT;
const map = GROUND_MAPS.VNKT!;

describe('ground map', () => {
  test('fromPx(toPx(p)) = p', () => {
    const frame = fitFrame(ap, map, 1200, 700);
    const points = [
      { x: 0, z: 0 },
      { x: 500, z: -200 },
      map.stands.find((s) => s.id === '5')!.stop,
      map.graph.nodes[0]!,
    ];
    for (const p of points) {
      const px = toPx(ap, frame, p);
      const back = fromPx(ap, frame, px.x, px.y);
      expect(back.x).toBeCloseTo(p.x, 3);
      expect(back.z).toBeCloseTo(p.z, 3);
    }
  });

  test('fitted frame: 02 is left of 20, bay 5 is above the runway, everything inside the canvas at 1200x700', () => {
    const w = 1200;
    const h = 700;
    const frame = fitFrame(ap, map, w, h);
    const r02 = ap.runways.find((r) => r.id === '02')!;
    const r20 = ap.runways.find((r) => r.id === '20')!;
    const p02 = toPx(ap, frame, { x: r02.pos.x * 1852, z: -r02.pos.y * 1852 });
    const p20 = toPx(ap, frame, { x: r20.pos.x * 1852, z: -r20.pos.y * 1852 });
    expect(p02.x).toBeLessThan(p20.x);

    const bay5 = map.stands.find((s) => s.id === '5')!;
    const bay5px = toPx(ap, frame, bay5.stop);
    const midRunway = toPx(ap, frame, {
      x: (r02.pos.x + r20.pos.x) * 0.5 * 1852,
      z: -(r02.pos.y + r20.pos.y) * 0.5 * 1852,
    });
    expect(bay5px.y).toBeLessThan(midRunway.y); // above = smaller y

    // everything inside the canvas
    const checkInside = (p: { x: number; z: number }) => {
      const px = toPx(ap, frame, p);
      expect(px.x).toBeGreaterThanOrEqual(-1);
      expect(px.x).toBeLessThanOrEqual(w + 1);
      expect(px.y).toBeGreaterThanOrEqual(-1);
      expect(px.y).toBeLessThanOrEqual(h + 1);
    };
    for (const pt of map.json.pavement.pts) checkInside(llToGround(ap, pt));
    for (const t of map.json.taxiways) for (const pt of t.pts) checkInside(llToGround(ap, pt));
    for (const s of map.stands) for (const p of s.pts) checkInside(p);
    for (const b of map.json.buildings) for (const pt of b.ring) checkInside(llToGround(ap, pt));
    for (const pad of map.json.pads) for (const pt of pad) checkInside(llToGround(ap, pt));
    for (const apron of map.json.aprons) for (const pt of apron) checkInside(llToGround(ap, pt));
  });

  test('zoom keeps the point under the pointer', () => {
    const base = fitFrame(ap, map, 1200, 700);
    const px = 400;
    const py = 300;
    const before = fromPx(ap, base, px, py);
    const zoomed = zoomFrame(base, base, 2, px, py);
    const after = fromPx(ap, zoomed, px, py);
    expect(after.x).toBeCloseTo(before.x, 3);
    expect(after.z).toBeCloseTo(before.z, 3);
    expect(zoomed.scale).toBeCloseTo(base.scale * 2, 6);
  });

  test('placeLabels never returns overlapping boxes and keeps the first item', () => {
    const items = [
      { id: 'a', x: 10, y: 10, w: 40, h: 12 },
      { id: 'b', x: 10, y: 10, w: 40, h: 12 }, // overlaps a at same pos
      { id: 'c', x: 200, y: 200, w: 30, h: 12 },
    ];
    const placed = placeLabels(items);
    expect(placed.find((p) => p.id === 'a')).toBeTruthy();
    // no overlaps
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i]!;
        const b = placed[j]!;
        const overlap =
          a.x < b.x + b.w + 2 && b.x < a.x + a.w + 2 && a.y < b.y + b.h + 2 && b.y < a.y + a.h + 2;
        expect(overlap).toBe(false);
      }
    }
    // b should still be placed (moved) since there are free positions
    expect(placed.find((p) => p.id === 'b')).toBeTruthy();
    expect(placed.find((p) => p.id === 'c')).toBeTruthy();
  });

  test('pickStandOrHold finds stand 5 and hold E at their own pixels, and never an unused stand or P1', () => {
    const frame = fitFrame(ap, map, 1200, 700);
    const stand5 = map.stands.find((s) => s.id === '5')!;
    const p5 = toPx(ap, frame, stand5.stop);
    expect(pickStandOrHold(ap, map, frame, p5.x, p5.y)).toEqual({ kind: 'stand', id: '5' });

    const holdE = map.holds.find((h) => h.id === 'E')!;
    const midE = toPx(ap, frame, { x: (holdE.a.x + holdE.b.x) / 2, z: (holdE.a.z + holdE.b.z) / 2 });
    expect(pickStandOrHold(ap, map, frame, midE.x, midE.y)).toEqual({ kind: 'hold', id: 'E' });

    // unused stand (R1)
    const r1 = map.stands.find((s) => s.id === 'R1')!;
    const pr1 = toPx(ap, frame, r1.stop);
    expect(pickStandOrHold(ap, map, frame, pr1.x, pr1.y)).not.toEqual({ kind: 'stand', id: 'R1' });

    // intermediate hold P1
    const p1 = map.holds.find((h) => h.id === 'P1')!;
    const midP1 = toPx(ap, frame, { x: (p1.a.x + p1.b.x) / 2, z: (p1.a.z + p1.b.z) / 2 });
    expect(pickStandOrHold(ap, map, frame, midP1.x, midP1.y)).not.toEqual({ kind: 'hold', id: 'P1' });
  });

  test("routeInfo('5', 'T', false) gives names F, H, P, T and swapping gives them reversed; routeInfo('5', 'E', false) gives F, E", () => {
    const fwd = routeInfo(map, '5', 'T', false);
    expect(fwd).not.toBeNull();
    expect(fwd!.names).toEqual(['F', 'H', 'P', 'T']);
    const rev = routeInfo(map, '5', 'T', true);
    expect(rev).not.toBeNull();
    expect(rev!.names).toEqual(['T', 'P', 'H', 'F']);
    expect(routeInfo(map, '5', 'E', false)!.names).toEqual(['F', 'E']);
  });

  test("menuTabs shows 'ground' only with the flag", () => {
    const list = scenariosFor(ap);
    const ids = (ground: boolean) => menuTabs(list, ground).map((t) => t.id);
    expect(ids(false)).not.toContain('ground');
    expect(ids(true)).toContain('ground');
    // ground appears after tower
    const withGround = ids(true);
    expect(withGround.indexOf('ground')).toBe(withGround.indexOf('tower') + 1);
  });

  test('zoomed out the map says less: one name per group of stands', () => {
    expect(detailAt(fitFrame(ap, map, 1200, 700).scale)).toBe('far');
    expect([0.6, 1.2].map(detailAt)).toEqual(['mid', 'near']);
    expect(standGroups(map).map((g) => g.text)).toEqual(['Bays 1–11', 'D stands', 'N1–N18']);
  });
});
