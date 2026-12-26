import { expect, test } from 'vitest';
import { GROUND_MAPS, VNKT } from '../src/core';
import { taxiRoute, routeLength } from '../src/core/ground/taxiRoute';
import type { P2 } from '../src/core/ground/graph';

const map = GROUND_MAPS.VNKT!;
const cHold = map.holds.find((h) => h.id === 'C')!;

/** Just past the C hold, heading west away from the runway. */
const atC: { pos: P2; headingDeg: number } = { pos: { x: -112, z: -332 }, headingDeg: 270 };

test('a named route comes back in order and ends at the stand', () => {
  const r = taxiRoute(map, atC, { to: { kind: 'stand', id: '1' }, via: [] }, VNKT.runways);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.names).toEqual(['C', 'F']);
  expect(r.points.length).toBeGreaterThan(3);
  expect(r.stops.filter((s) => s.kind === 'runway')).toEqual([]);
  const stand = map.stands.find((s) => s.id === '1')!;
  const end = r.points[r.points.length - 1]!;
  expect(Math.hypot(end.x - stand.stop.x, end.z - stand.stop.z)).toBeLessThan(1);
});

test('via names are used in order and the airport route is longer, not shorter', () => {
  const direct = taxiRoute(map, atC, { to: { kind: 'stand', id: 'N1' }, via: [] }, VNKT.runways);
  const named = taxiRoute(
    map,
    atC,
    { to: { kind: 'stand', id: 'N1' }, via: ['F', 'H', 'P', 'T'] },
    VNKT.runways,
  );
  expect(direct.ok).toBe(true);
  expect(named.ok ? 'ok' : named.text).toBe('ok');
  if (!direct.ok || !named.ok) return;
  expect(named.names).toEqual(['C', 'F', 'H', 'P', 'T']);
  expect(routeLength(named.points)).toBeLessThanOrEqual(routeLength(direct.points) + 1);
});

test('wrong taxiway names are refused with the pilot text', () => {
  const unknown = taxiRoute(map, atC, { to: { kind: 'stand', id: '5' }, via: ['ZZ'] }, VNKT.runways);
  expect(unknown).toEqual({ ok: false, text: 'unable, there is no taxiway ZZ' });
  const q = taxiRoute(map, atC, { to: { kind: 'stand', id: '5' }, via: ['Q'] }, VNKT.runways);
  expect(q).toEqual({ ok: false, text: 'unable, there is no taxiway Q' });

  const impossible = taxiRoute(map, atC, { to: { kind: 'stand', id: '5' }, via: ['B', 'F'] }, VNKT.runways);
  expect(impossible.ok).toBe(false);
  if (!impossible.ok) expect(impossible.text).toMatch(/^unable, .+ does not lead to .+$/);

  const hold = taxiRoute(map, atC, { to: { kind: 'stand', id: '5' }, via: [], holdShort: 'K' }, VNKT.runways);
  expect(hold).toEqual({ ok: false, text: 'unable, K is not on our route' });
});

test('a route that would start by turning round is refused', () => {
  const r = taxiRoute(
    map,
    { pos: atC.pos, headingDeg: 90 },
    { to: { kind: 'stand', id: '5' }, via: [] },
    VNKT.runways,
  );
  expect(r).toEqual({ ok: false, text: 'unable, that is behind us' });
});

test('intermediate and runway holds come back as stops, the nose 3 m before the line', () => {
  const r = taxiRoute(map, atC, { to: { kind: 'hold', id: 'P1' }, via: [] }, VNKT.runways);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  const stop = r.stops.find((s) => s.id === 'P1');
  expect(stop).toBeDefined();
  expect(stop!.kind).toBe('intermediate');
  expect(routeLength(r.points) - stop!.s).toBeCloseTo(3, 1);
  expect(r.names).toContain('P');
});

test('holdShort inserts a stop 30 m before a taxiway and 3 m before an intermediate hold', () => {
  const r = taxiRoute(map, atC, { to: { kind: 'stand', id: 'N1' }, via: [], holdShort: 'P2' }, VNKT.runways);
  expect(r.ok ? 'ok' : r.text).toBe('ok');
  if (!r.ok) return;
  const stop = r.stops.find((s) => s.id === 'P2');
  expect(stop).toBeDefined();
  expect(stop!.kind).toBe('intermediate');
  expect(stop!.s).toBeGreaterThan(30);
  const ordered = [...r.stops].sort((a, b) => a.s - b.s);
  expect(ordered.map((s) => s.s)).toEqual(r.stops.map((s) => s.s));
});

test('the runway hold is a stop on the way to the runway hold goal', () => {
  const d1 = map.stands.find((s) => s.id === 'D1')!;
  const start = { pos: d1.stop, headingDeg: (d1.headingDeg + 180) % 360 };
  const r = taxiRoute(map, start, { to: { kind: 'hold', id: 'C' }, via: [] }, VNKT.runways);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  const stop = r.stops.find((s) => s.id === 'C');
  expect(stop).toBeDefined();
  expect(stop!.kind).toBe('runway');
  expect(routeLength(r.points) - stop!.s).toBeCloseTo(3, 0);
  expect(cHold.kind).toBe('runway');
});
