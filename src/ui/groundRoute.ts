/**
 * Route check for the Kathmandu ground map: find the shortest open path between a stand and a runway hold.
 * DOM-free so it can be tested.
 */
import { llToGround, type Airport } from '../core';
import { namesAlong, nearestNode, pathLength, routeNodes, type P2 } from '../core/ground/graph';
import type { GroundMap } from '../core/ground/map';

export interface RouteInfo {
  /** The path as ground points. */
  points: P2[];
  /** Taxiway names in order. */
  names: string[];
  /** Path length in metres. */
  metres: number;
}

/** The graph node for a stand (its stop) or null if unknown. */
export function standNode(map: GroundMap, standId: string): number | null {
  const s = map.stands.find((x) => x.id === standId);
  if (!s) return null;
  return map.standNode.get(s) ?? null;
}

/** The graph node nearest the middle of a hold line, or null if unknown. */
export function holdNode(map: GroundMap, holdId: string): number | null {
  const h = map.holds.find((x) => x.id === holdId);
  if (!h) return null;
  const mid = { x: (h.a.x + h.b.x) / 2, z: (h.a.z + h.b.z) / 2 };
  return nearestNode(map.graph, mid);
}

/**
 * Shortest open route between a stand and a runway hold.
 * When `toStand` is false the route goes from stand to hold; when true it goes from hold to stand.
 */
export function routeInfo(
  map: GroundMap,
  standId: string,
  holdId: string,
  toStand: boolean,
): RouteInfo | null {
  const a = standNode(map, standId);
  const b = holdNode(map, holdId);
  if (a === null || b === null) return null;
  const from = toStand ? b : a;
  const to = toStand ? a : b;
  const nodes = routeNodes(map.graph, from, to);
  if (!nodes) return null;
  return {
    points: nodes.map((n) => map.graph.nodes[n]!),
    names: namesAlong(map.graph, nodes),
    metres: pathLength(map.graph, nodes),
  };
}

/** Format a route as "Via F, H, P · 1,240 m" or "No open route." */
export function formatRoute(info: RouteInfo | null): string {
  if (!info) return 'No open route.';
  const names = info.names.length > 0 ? info.names.join(', ') : 'a direct route';
  const m = Math.round(info.metres).toLocaleString('en-US');
  return `Via ${names} · ${m} m`;
}

/** Example parked aircraft for the map preview (true size, not live traffic). */
export const EXAMPLE_PARKED: { stand: string; type: string }[] = [
  { stand: '1', type: 'A333' },
  { stand: '3', type: 'A320' },
  { stand: '4', type: 'B738' },
  { stand: '6', type: 'B738' },
  { stand: '7', type: 'A320' },
  { stand: '8', type: 'B738' },
  { stand: '9', type: 'A320' },
  { stand: '10', type: 'B738' },
  { stand: '11', type: 'A320' },
  { stand: 'D1', type: 'AT72' },
  { stand: 'D2', type: 'DH8D' },
  { stand: 'D3', type: 'AT72' },
  { stand: 'D4', type: 'CRJ2' },
  { stand: 'D5', type: 'DH8D' },
  { stand: 'D6', type: 'CRJ2' },
  { stand: 'D15', type: 'DHC6' },
  { stand: 'D16', type: 'D228' },
  { stand: 'D17', type: 'DHC6' },
  { stand: 'N2', type: 'A333' },
  { stand: 'N5', type: 'A320' },
  { stand: 'N6', type: 'B738' },
  { stand: 'N9', type: 'A320' },
  { stand: 'N11', type: 'B738' },
  { stand: 'N14', type: 'A320' },
  { stand: 'N17', type: 'A333' },
];

export interface ParkedPlane {
  /** The nose. */
  p: P2;
  headingDeg: number;
  type: string;
}

/** Every example aircraft: those on stands, and those kept behind the international bays, facing the runway. */
export function examplePlanes(ap: Airport, map: GroundMap): ParkedPlane[] {
  const onStands = EXAMPLE_PARKED.flatMap(({ stand, type }) => {
    const s = map.stands.find((st) => st.id === stand);
    return s ? [{ p: s.stop, headingDeg: s.headingDeg, type }] : [];
  });
  const behind = map.json.parkedBehind.map(({ type, tail, nose }) => {
    const [t, p] = [llToGround(ap, tail), llToGround(ap, nose)];
    return { p, headingDeg: ((Math.atan2(p.x - t.x, t.z - p.z) * 180) / Math.PI + 360) % 360, type };
  });
  return [...onStands, ...behind];
}
