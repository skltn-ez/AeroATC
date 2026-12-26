import { expect, test } from 'vitest';
import {
  GROUND_MAPS,
  VNKT,
  checkGroundMap,
  crossesRunway,
  holdsAlong,
  loadGroundMap,
  namesAlong,
  nearestNode,
  routeNodes,
  type GroundMapJson,
} from '../src/core';
import { sizeFor } from '../src/core/aircraft/size';
import { standSize } from '../src/core/ground/map';

const map = GROUND_MAPS.VNKT!;
const json = map.json;
const copy = () => JSON.parse(JSON.stringify(json)) as GroundMapJson;
const stand = (id: string) => map.standNode.get(map.stands.find((s) => s.id === id)!)!;
const hold = (id: string) => {
  const h = map.holds.find((x) => x.id === id)!;
  return nearestNode(map.graph, { x: (h.a.x + h.b.x) / 2, z: (h.a.z + h.b.z) / 2 });
};
const via = (from: string, to: string) =>
  namesAlong(map.graph, routeNodes(map.graph, stand(from), hold(to))!);

test('Kathmandu ground map: every stand in play reaches every runway entry, always past a hold', () => {
  expect(checkGroundMap(VNKT, map)).toEqual([]);
  expect(map.stands.filter((s) => !s.unused)).toHaveLength(39);
});

test('the published runway 20 route comes out of the map: F, H, P, then T or S', () => {
  expect(via('5', 'T')).toEqual(['F', 'H', 'P', 'T']);
  expect(via('5', 'S')).toEqual(['F', 'H', 'P', 'S']);
});

test('runway 02: F south to E', () => {
  expect(via('5', 'E')).toEqual(['F', 'E']);
});

test('the finished airport: nothing closed or being built, A gone, P on to the runway 02 end', () => {
  expect(json.finished).toBe(true);
  expect(json.taxiways.filter((t) => t.status !== 'open')).toEqual([]);
  const names = new Set(json.taxiways.map((t) => t.ref));
  expect(names.has('A')).toBe(false);
  for (const n of ['K', 'L', 'Q', 'R', 'U']) expect(names.has(n), n).toBe(true);
  expect(via('5', 'L')).toEqual(['F', 'P', 'L']);
  expect(via('5', 'K')).toEqual(['F', 'P', 'K']);
  expect(via('N1', 'T')).toEqual(['T']);
});

test("north apron: 18 bays marked as the game's own, apart from each other", () => {
  const bays = map.stands.filter((s) => s.area === 'North apron');
  expect(bays).toHaveLength(18);
  expect(bays.every((b) => b.own)).toBe(true);
  expect(map.stands.filter((s) => s.own)).toHaveLength(18);
  // the middles of two parked aircraft are further apart than half their spans together
  const mid = (b: (typeof bays)[number]) => {
    const len = b.maxSpan > 40 ? 64 : 38;
    const h = (b.headingDeg * Math.PI) / 180;
    return { x: b.stop.x - (Math.sin(h) * len) / 2, z: b.stop.z + (Math.cos(h) * len) / 2 };
  };
  for (const a of bays)
    for (const b of bays)
      if (a.id < b.id)
        expect(Math.hypot(mid(a).x - mid(b).x, mid(a).z - mid(b).z), `${a.id} ${b.id}`).toBeGreaterThan(
          (a.maxSpan + b.maxSpan) / 2 + 4,
        );
});

test('no route between a stand and a hold uses the runway or a taxiway across it', () => {
  const shut = new Set(['A', 'J', 'Q', 'R']);
  for (const s of map.stands.filter((x) => !x.unused))
    for (const id of ['B', 'C', 'D', 'E', 'K', 'L', 'S', 'T', 'U']) {
      const nodes = routeNodes(map.graph, map.standNode.get(s)!, hold(id))!;
      expect(nodes, `${s.id} to ${id}`).not.toBeNull();
      expect(namesAlong(map.graph, nodes).filter((n) => shut.has(n))).toEqual([]);
      const pts = nodes.map((n) => map.graph.nodes[n]!);
      expect(crossesRunway(pts, VNKT.runways), `${s.id} to ${id}`).toBe(false);
    }
});

test('runway holds and intermediate holds are told apart, and P has its three', () => {
  const kind = (k: string) =>
    map.holds
      .filter((h) => h.kind === k)
      .map((h) => h.id)
      .sort();
  expect(kind('runway')).toEqual(['B', 'C', 'D', 'E', 'K', 'L', 'Q', 'R', 'S', 'T', 'U']);
  expect(kind('intermediate')).toEqual(['P1', 'P2', 'P3', 'S1', 'T1', 'U1']);
  const passed = holdsAlong(map, routeNodes(map.graph, stand('5'), hold('S'))!).map((h) => h.id);
  expect(passed.filter((id) => id.startsWith('P'))).toEqual(['P3', 'P2', 'P1']);
});

test('jet bays: nose to the terminal (west), wide-bodies only where they fit', () => {
  const bays = map.stands.filter((s) => s.area === 'International');
  expect(bays).toHaveLength(11);
  // all square to the runway, so all the same way
  for (const b of bays) expect(b.headingDeg, b.id).toBeCloseTo(bays[0]!.headingDeg, 0);
  for (const b of bays) expect(Math.abs(b.headingDeg - 292)).toBeLessThan(6);
  expect(bays.filter((b) => b.maxSpan >= 60).map((b) => b.id)).toEqual(['1', '2', '3', '4', '5']);
});

test('the check finds a missing hold, a closed way out and a duplicate stand', () => {
  const noHold = copy();
  noHold.holds = noHold.holds.filter((h) => h.id !== 'E');
  expect(checkGroundMap(VNKT, loadGroundMap(VNKT, noHold)).join()).toContain('without passing a hold');

  const shut = copy();
  for (const t of shut.taxiways) if (t.ref === 'E') t.status = 'closed';
  expect(checkGroundMap(VNKT, loadGroundMap(VNKT, shut)).join()).toContain(
    'Hold E is on E, which is not open',
  );

  const twice = copy();
  twice.stands.push(twice.stands[0]!);
  expect(checkGroundMap(VNKT, loadGroundMap(VNKT, twice))).toContain('Stand 1 is there twice.');
});

test('stand sizes: every stand has one, and a bigger one never takes less', () => {
  const ids = (size: string) => map.stands.filter((s) => !s.unused && standSize(s) === size).map((s) => s.id);
  expect(ids('S')).toEqual(['D15', 'D16', 'D17']);
  expect(ids('M')).toEqual(['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7']);
  expect(ids('L').slice(0, 6)).toEqual(['6', '7', '8', '9', '10', '11']);
  expect(ids('XL').slice(0, 5)).toEqual(['1', '2', '3', '4', '5']);
  // what the key promises for a size fits every stand of that size
  const fits = {
    S: ['DHC6', 'D228'],
    M: ['AT72', 'DH8D', 'CRJ2'],
    L: ['A320', 'B738'],
    XL: ['A333'],
  } as const;
  for (const [size, types] of Object.entries(fits))
    for (const s of map.stands.filter((s) => !s.unused && standSize(s) === size))
      for (const t of types) expect(sizeFor(t).span, `${t} on ${s.id}`).toBeLessThanOrEqual(s.maxSpan);
});
