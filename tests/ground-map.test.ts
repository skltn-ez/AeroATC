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
  expect(map.stands.filter((s) => !s.unused)).toHaveLength(21);
});

test('the published runway 20 route comes out of the map: F, H, P, then T or S', () => {
  expect(via('5', 'T')).toEqual(['F', 'H', 'P', 'T']);
  expect(via('5', 'S')).toEqual(['F', 'H', 'P', 'S']);
});

test('runway 02: F south to E', () => {
  expect(via('5', 'E')).toEqual(['F', 'E']);
});

test('no route between a stand and a hold uses the runway or a closed taxiway', () => {
  const shut = new Set(['A', 'U', 'K', 'L']);
  for (const s of map.stands.filter((x) => !x.unused))
    for (const id of ['B', 'C', 'D', 'E', 'S', 'T']) {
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
  expect(kind('runway')).toEqual(['B', 'C', 'D', 'E', 'S', 'T']);
  expect(kind('intermediate')).toEqual(['P1', 'P2', 'P3', 'S1', 'T1', 'U1']);
  const passed = holdsAlong(map, routeNodes(map.graph, stand('5'), hold('S'))!).map((h) => h.id);
  expect(passed.filter((id) => id.startsWith('P'))).toEqual(['P3', 'P2', 'P1']);
});

test('jet bays: nose to the terminal (west), wide-bodies only where they fit', () => {
  const bays = map.stands.filter((s) => s.area === 'International');
  expect(bays).toHaveLength(11);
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
