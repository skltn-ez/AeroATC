import { expect, test } from 'vitest';
import { EHAM, project } from '../src/core';
import {
  buildTaxiGraph,
  llToGround,
  MIN_NAMED_M,
  namesAlong,
  pathLength,
  routeNodes,
  type P2,
  type TaxiLine,
} from '../src/core/ground/graph';
import { SIZES, sizeFor } from '../src/core/aircraft/size';
import { airframe, toWorld } from '../src/render/tower3d/math';

const ap = { lat: 27.7, lon: 85.36 };
const ll = (lat: number, lon: number): [number, number] => [lat, lon];

function nodeAt(g: ReturnType<typeof buildTaxiGraph>['graph'], p: P2): number {
  let best = -1;
  let bd = Infinity;
  g.nodes.forEach((n, i) => {
    const d = Math.hypot(n.x - p.x, n.z - p.z);
    if (d < bd) [best, bd] = [i, d];
  });
  return best;
}

test('names survive: order kept, unnamed skipped, <20 m stretch left out', () => {
  // A chain: F, F, X(short), (unnamed), H, P.  0.001° lon ≈ 98 m, 0.00009° lat ≈ 10 m here.
  const p0 = ll(27.7, 85.36);
  const p1 = ll(27.7, 85.361);
  const p2 = ll(27.7, 85.362);
  const p3 = ll(27.70009, 85.362); // ~10 m north of p2
  const p4 = ll(27.70009, 85.363);
  const p5 = ll(27.70009, 85.364);
  const p6 = ll(27.70009, 85.365);
  const taxiways: TaxiLine[] = [
    { w: 10, pts: [p0, p1, p2], ref: 'F' },
    { w: 10, pts: [p2, p3], ref: 'X' }, // short (~10 m): crossing, not using
    { w: 10, pts: [p3, p4] }, // unnamed connector
    { w: 10, pts: [p4, p5], ref: 'H' },
    { w: 10, pts: [p5, p6], ref: 'P' },
  ];
  const { graph: g } = buildTaxiGraph(ap, taxiways, []);
  const start = nodeAt(g, llToGround(ap, p0));
  const end = nodeAt(g, llToGround(ap, p6));
  const nodes = routeNodes(g, start, end)!;
  expect(nodes).not.toBeNull();
  expect(namesAlong(g, nodes)).toEqual(['F', 'H', 'P']);
  expect(MIN_NAMED_M).toBe(20);
  expect(pathLength(g, nodes)).toBeGreaterThan(300);
});

test('closed line: blocked by default, allowed with { closed: true }; stand split keeps name on both halves', () => {
  const p0 = ll(27.7, 85.36);
  const p1 = ll(27.7, 85.361);
  const p2 = ll(27.7, 85.362);
  const taxiways: TaxiLine[] = [
    { w: 10, pts: [p0, p1], ref: 'A' },
    { w: 10, pts: [p1, p2], ref: 'B', closed: true },
  ];
  const { graph: g } = buildTaxiGraph(ap, taxiways, []);
  const a = nodeAt(g, llToGround(ap, p0));
  const c = nodeAt(g, llToGround(ap, p2));
  expect(routeNodes(g, a, c)).toBeNull();
  const open = routeNodes(g, a, c, { closed: true });
  expect(open).not.toBeNull();
  expect(namesAlong(g, open!)).toEqual(['A', 'B']);

  // A stand joined to the middle of a named line splits it; both halves keep the name.
  const q0 = ll(27.701, 85.36);
  const q2 = ll(27.701, 85.362);
  const mid = llToGround(ap, ll(27.701, 85.361));
  const stand = {
    pts: [
      { x: mid.x, z: mid.z - 15 }, // entry ~15 m north of the line middle (within STAND_SNAP_M)
      { x: mid.x, z: mid.z - 40 }, // stop
    ],
  };
  const { graph: g2, standEntry } = buildTaxiGraph(ap, [{ w: 10, pts: [q0, q2], ref: 'C' }], [stand]);
  const s = nodeAt(g2, llToGround(ap, q0));
  const e = nodeAt(g2, llToGround(ap, q2));
  const nodes = routeNodes(g2, s, e)!;
  expect(namesAlong(g2, nodes)).toEqual(['C']);
  // the edge from the stand entry to the split point is a joining link with no ref; the line halves keep C
  const entry = standEntry.get(stand)!;
  const joinEdges = g2.adj[entry]!;
  expect(joinEdges.length).toBeGreaterThan(0);
  // every named edge incident to the split node (other than the join link) is C
  const stop = nodeAt(g2, stand.pts[1]!);
  const splitNode = joinEdges.find((ed) => ed.to !== stop)!.to;
  const named = g2.adj[splitNode]!.filter((ed) => ed.ref);
  expect(named.length).toBeGreaterThanOrEqual(2);
  expect(named.every((ed) => ed.ref === 'C')).toBe(true);
});

test('llToGround equals toWorld(project(...)) for three points at EHAM (to 6 decimals)', () => {
  const points: [number, number][] = [
    [EHAM.lat, EHAM.lon],
    [52.308, 4.764],
    [52.29, 4.8],
  ];
  for (const [lat, lon] of points) {
    const a = llToGround(EHAM, [lat, lon]);
    const w = toWorld(project(lat, lon, EHAM.lat, EHAM.lon));
    expect(a.x).toBeCloseTo(w.x, 6);
    expect(a.z).toBeCloseTo(w.z, 6);
  }
});

test('sizeFor gives AT72/DH8D and falls back to B738; airframe len matches SIZES', () => {
  expect(sizeFor('AT72')).toEqual({ len: 27.2, span: 27.1 });
  expect(sizeFor('DH8D')).toEqual({ len: 32.8, span: 28.4 });
  expect(sizeFor('ZZZZ')).toEqual(sizeFor('B738'));
  for (const type of Object.keys(SIZES)) {
    expect(airframe(type).len).toBe(sizeFor(type).len);
    expect(airframe(type).span).toBe(sizeFor(type).span);
  }
});
