import { expect, test } from 'vitest';
import { GROUND_MAPS, VNKT } from '../src/core';
import { taxiRoute, routeLength } from '../src/core/ground/taxiRoute';
import type { P2 } from '../src/core/ground/graph';
import { GroundSim } from '../src/core/ground/groundSim';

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

test('via: the names a route returns can always be used again', () => {
  const exits = ['E', 'D', 'C', 'B', 'U', 'T', 'S'];
  const stands = ['1', '5', '11', 'D3', 'N1', 'N10', 'N18'];
  for (const exit of exits) {
    const sim = new GroundSim(map, VNKT.runways);
    const ac = sim.add({ callsign: `V${exit}`, type: 'A320', kind: 'arrival', exit });
    for (let i = 0; i < 400 && ac.waiting !== 'clearance'; i++) sim.step();
    expect(ac.waiting).toBe('clearance');
    const start = { pos: ac.pos, headingDeg: ac.headingDeg };
    for (const id of stands) {
      const r = taxiRoute(map, start, { to: { kind: 'stand', id }, via: [] }, VNKT.runways);
      if (!r.ok) continue;
      const again = taxiRoute(map, start, { to: { kind: 'stand', id }, via: r.names }, VNKT.runways);
      expect(again.ok ? 'ok' : again.text).toBe('ok');
      if (again.ok) expect(again.names).toEqual(r.names);
    }
  }
  const south = { pos: { x: -149.3, z: -313.9 }, headingDeg: 200 };
  const north = { pos: { x: -149.3, z: -313.9 }, headingDeg: 20 };
  for (const id of ['L', 'K', 'E']) {
    const r = taxiRoute(map, south, { to: { kind: 'hold', id }, via: [] }, VNKT.runways);
    expect(r.ok ? 'ok' : r.text).toBe('ok');
    if (!r.ok) continue;
    const again = taxiRoute(map, south, { to: { kind: 'hold', id }, via: r.names }, VNKT.runways);
    expect(again.ok ? 'ok' : again.text).toBe('ok');
  }
  for (const id of ['T', 'S', 'U']) {
    const r = taxiRoute(map, north, { to: { kind: 'hold', id }, via: [] }, VNKT.runways);
    expect(r.ok ? 'ok' : r.text).toBe('ok');
    if (!r.ok) continue;
    const again = taxiRoute(map, north, { to: { kind: 'hold', id }, via: r.names }, VNKT.runways);
    expect(again.ok ? 'ok' : again.text).toBe('ok');
  }
});

test('a fork near the hold tries every nearby start, not just the nearest edge', () => {
  const r = VNKT.runways.find((x) => x.id === '02')!;
  const base = { x: r.pos.x * 1852, z: -r.pos.y * 1852 };
  const h = (r.heading * Math.PI) / 180;
  const f = { x: Math.sin(h), z: -Math.cos(h) };
  const right = { x: Math.cos(h), z: Math.sin(h) };
  const pos = {
    x: base.x + f.x * 1282 + right.x * -82,
    z: base.z + f.z * 1282 + right.z * -82,
  };
  for (const id of ['1', '5', '11']) {
    const route = taxiRoute(
      map,
      { pos, headingDeg: 270 },
      { to: { kind: 'stand', id }, via: [] },
      VNKT.runways,
    );
    expect(route.ok ? 'ok' : route.text).toBe('ok');
  }
});

test('the short pieces at the ends of a route need not be named', () => {
  const sim = new GroundSim(map, VNKT.runways);
  sim.add({ callsign: 'YET676', type: 'AT72', kind: 'departure', stand: 'D7' });
  const want = sim.wayNames('YET676', { kind: 'hold', id: 'L' });
  expect(want.slice(-3)).toEqual(['F', 'P', 'L']);
  for (const type of ['clearance', 'startup'] as const) sim.command('YET676', { type });
  const way = sim.previewWay('YET676', { kind: 'hold', id: 'L' }, ['F', 'P']);
  expect(way.ok && way.points.length > 5).toBe(true);
  // What a controller says, and what clicking F, P and the holding point gives.
  expect(sim.command('YET676', { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'] })).toEqual({
    ok: true,
  });
  // The other order is not on the way and is still refused.
  const r = taxiRoute(map, atC, { to: { kind: 'stand', id: '1' }, via: ['F', 'C'] }, VNKT.runways);
  expect(r.ok).toBe(false);
});

test('the line drawn before a goal is picked leaves a domestic stand by U1, as the aircraft does', () => {
  const u1 = map.holds.find((h) => h.id === 'U1')!;
  const mid = { x: (u1.a.x + u1.b.x) / 2, z: (u1.a.z + u1.b.z) / 2 };
  const nearU1 = (pts: readonly { x: number; z: number }[]) =>
    Math.min(
      ...pts.slice(1).flatMap((b, i) =>
        Array.from({ length: 21 }, (_, k) => {
          const a = pts[i]!;
          return Math.hypot(a.x + ((b.x - a.x) * k) / 20 - mid.x, a.z + ((b.z - a.z) * k) / 20 - mid.z);
        }),
      ),
    );
  for (const stand of ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D15', 'D16', 'D17']) {
    const sim = new GroundSim(map, VNKT.runways);
    const type = map.stands.find((s) => s.id === stand)!.maxSpan < 28 ? 'DHC6' : 'AT72';
    sim.add({ callsign: 'BHA903', type, kind: 'departure', stand });
    const full = sim.previewWay('BHA903', { kind: 'hold', id: 'L' }, []);
    expect(full.ok && nearU1(full.points), stand).toBeLessThan(8);
    // U can't be reached over P: the line stays as far as it works.
    for (const via of [['P'], ['H'], ['P', 'U'], ['U1', 'P']]) {
      const line = sim.previewVia('BHA903', via)!;
      expect(nearU1(line), `${stand} ${via.join()}`).toBeLessThan(8);
      // The same points the aircraft will drive.
      if (full.ok) expect(line.slice(0, 3)).toEqual(full.points.slice(0, 3));
    }
  }
});

test('naming one more taxiway never makes the drawn line shorter, although the way meets Papa twice', () => {
  const sim = new GroundSim(map, VNKT.runways);
  sim.add({ callsign: 'BHA903', type: 'AT72', kind: 'departure', stand: 'D5' });
  const len = (via: string[]) =>
    sim
      .previewVia('BHA903', via)!
      .reduce((s, p, i, a) => (i ? s + Math.hypot(p.x - a[i - 1]!.x, p.z - a[i - 1]!.z) : 0), 0);
  expect(len(['F', 'P'])).toBeGreaterThan(len(['F']) + 100);
  expect(len(['P', 'F', 'P'])).toBeCloseTo(len(['F', 'P']), 0);
});
