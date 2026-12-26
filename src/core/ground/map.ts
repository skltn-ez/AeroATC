/**
 * An airport's ground map: taxiways with their names and state, holding positions, stands. Built by a script from
 * OpenStreetMap lines and official facts (data/ground/*.json). Positions on the ground plane are metres (P2).
 */
import type { Airport } from '../airport/types';
import {
  buildTaxiGraph,
  crossesRunway,
  llToGround,
  routeNodes,
  type LatLon,
  type P2,
  type TaxiGraph,
} from './graph';

/** Open, closed for good or for now, or still being built. Only open taxiways can be used. */
export type TaxiwayStatus = 'open' | 'closed' | 'works';
/** A runway hold protects the runway; an intermediate hold is only a waiting place on a taxiway. */
export type HoldKind = 'runway' | 'intermediate';

export interface GroundMapJson {
  icao: string;
  /** The day the layout is from, ISO. */
  date: string;
  /** Shown with the building work of that day finished: how it is meant to be, not how it is. */
  finished?: boolean;
  source: string;
  licence: string;
  attribution: string;
  /** Paved centreline from end to end, thresholds or not, and its width in metres. */
  pavement: { w: number; lenM: number; pts: LatLon[] };
  /** Turning loops at the runway ends (centrelines). */
  /** Paved areas beside the runway that are no taxiway: solid shapes. */
  pads: LatLon[][];
  /** The painted lines round a turn pad. */
  padLines: LatLon[][];
  aprons: LatLon[][];
  buildings: { name: string; ring: LatLon[] }[];
  /** `measured`: scaled off a drawing, not from OpenStreetMap. `lineOnly`: a line across an apron, no pavement of its own. */
  taxiways: {
    ref?: string;
    w: number;
    pts: LatLon[];
    status: TaxiwayStatus;
    measured?: boolean;
    lineOnly?: boolean;
  }[];
  /** Example aircraft that stand on an apron but on no stand. */
  parkedBehind: { type: string; tail: LatLon; nose: LatLon }[];
  /** `line` lies across the taxiway. `eastSide`: across the runway from every stand in play. */
  holds: { id: string; kind: HoldKind; taxiway: string; line: LatLon[]; eastSide?: boolean }[];
  stands: {
    id: string;
    area: string;
    /** The way in, ending where the aircraft stops; `out` the way on from there, when it can taxi through. */
    pts: LatLon[];
    out?: LatLon[];
    /** Largest type published. */
    maxType: string;
    /** Widest wingspan the game accepts, metres. */
    maxSpan: number;
    pushback: boolean;
    /** Place, size and number made up for the game: none is published. */
    own?: boolean;
    /** On the map, but not in play. */
    unused?: boolean;
  }[];
  /** Names written on the map that are not stands. */
  areas: { name: string; note: string; p: LatLon; /** Left out when zoomed far out. */ minor?: boolean }[];
}

export interface GroundStand {
  id: string;
  area: string;
  pts: P2[];
  out: P2[];
  stop: P2;
  /** Which way a parked aircraft points, degrees. */
  headingDeg: number;
  maxType: string;
  maxSpan: number;
  pushback: boolean;
  /** Made up for the game: no bay plan is published. */
  own: boolean;
  unused: boolean;
}

export interface GroundHold {
  id: string;
  kind: HoldKind;
  taxiway: string;
  a: P2;
  b: P2;
}

export interface GroundMap {
  json: GroundMapJson;
  graph: TaxiGraph;
  stands: GroundStand[];
  holds: GroundHold[];
  /** Graph node where an aircraft on the stand stops. */
  standNode: Map<GroundStand, number>;
}

export function loadGroundMap(ap: Pick<Airport, 'lat' | 'lon'>, json: GroundMapJson): GroundMap {
  const at = (p: LatLon) => llToGround(ap, p);
  const stands = json.stands.map((s): GroundStand => {
    const pts = s.pts.map(at);
    const [p, stop] = [pts[pts.length - 2]!, pts[pts.length - 1]!];
    const headingDeg = ((Math.atan2(stop.x - p.x, p.z - stop.z) * 180) / Math.PI + 360) % 360;
    return {
      id: s.id,
      area: s.area,
      pts,
      out: (s.out ?? []).map(at),
      stop,
      headingDeg,
      maxType: s.maxType,
      maxSpan: s.maxSpan,
      pushback: s.pushback,
      own: !!s.own,
      unused: !!s.unused,
    };
  });
  const lines = json.taxiways.map((t) => ({ w: t.w, pts: t.pts, ref: t.ref, closed: t.status !== 'open' }));
  const { graph, standNode } = buildTaxiGraph(ap, lines, stands);
  const holds = json.holds.map((h) => ({
    id: h.id,
    kind: h.kind,
    taxiway: h.taxiway,
    a: at(h.line[0]!),
    b: at(h.line[h.line.length - 1]!),
  }));
  return { json, graph, stands, holds, standNode };
}

const side = (a: P2, b: P2, p: P2) => (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
/** Whether the segments a–b and c–d cross. */
export const segmentsCross = (a: P2, b: P2, c: P2, d: P2): boolean =>
  side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0;

/** The holds a path crosses, in order. */
export function holdsAlong(map: Pick<GroundMap, 'graph' | 'holds'>, nodes: readonly number[]): GroundHold[] {
  const out: GroundHold[] = [];
  for (let i = 1; i < nodes.length; i++) {
    const [a, b] = [map.graph.nodes[nodes[i - 1]!]!, map.graph.nodes[nodes[i]!]!];
    const hit = map.holds
      .filter((h) => segmentsCross(a, b, h.a, h.b) && out[out.length - 1] !== h)
      .map((h) => ({ h, d: Math.abs(side(h.a, h.b, a)) / Math.hypot(h.b.x - h.a.x, h.b.z - h.a.z) }))
      .sort((p, q) => p.d - q.d);
    out.push(...hit.map(({ h }) => h));
  }
  return out;
}

/**
 * What is wrong with a map, as sentences; empty when it can be played. Every stand in play must be reachable from
 * every runway entry over open taxiways without using the runway, and every way onto the runway must have a hold.
 */
export function checkGroundMap(ap: Airport, map: GroundMap): string[] {
  const bad: string[] = [];
  const { graph } = map;
  const ids = map.stands.map((s) => s.id);
  for (const id of new Set(ids))
    if (ids.filter((x) => x === id).length > 1) bad.push(`Stand ${id} is there twice.`);
  const holdIds = map.holds.map((h) => h.id);
  for (const id of new Set(holdIds))
    if (holdIds.filter((x) => x === id).length > 1) bad.push(`Hold ${id} is there twice.`);

  const open = new Set(map.json.taxiways.filter((t) => t.status === 'open' && t.ref).map((t) => t.ref!));
  for (const h of map.holds)
    if (!open.has(h.taxiway)) bad.push(`Hold ${h.id} is on ${h.taxiway}, which is not open.`);

  // nodes on the runway that an open taxiway leads to
  const onRunway = graph.nodes
    .map((_, i) => i)
    .filter((i) => {
      const p = graph.nodes[i]!;
      return (
        graph.adj[i]!.some((e) => !e.closed) && crossesRunway([p, { x: p.x + 0.01, z: p.z }], ap.runways)
      );
    });
  const used = map.stands.filter((s) => !s.unused);
  const reached = new Map<string, number>();
  for (const s of used) {
    const from = map.standNode.get(s)!;
    let entries = 0;
    for (const to of onRunway) {
      const path = routeNodes(graph, from, to);
      if (!path) continue;
      entries++;
      const holds = holdsAlong(map, path).filter((h) => h.kind === 'runway');
      if (!holds.length) bad.push(`From stand ${s.id} the runway can be reached without passing a hold.`);
      for (const h of holds) reached.set(h.id, (reached.get(h.id) ?? 0) + 1);
    }
    if (!entries) bad.push(`Stand ${s.id} has no open way to the runway.`);
  }
  const east = new Set(map.json.holds.filter((h) => h.eastSide).map((h) => h.id));
  for (const h of map.holds.filter((x) => !east.has(x.id)))
    if (h.kind === 'runway' && reached.get(h.id) !== undefined && reached.get(h.id)! < used.length)
      bad.push(`Hold ${h.id} cannot be reached from every stand.`);
    else if (h.kind === 'runway' && !reached.has(h.id)) bad.push(`No stand has a way to hold ${h.id}.`);
  return [...new Set(bad)];
}

export type StandSize = 'S' | 'M' | 'L' | 'XL';

/** The game's own four sizes of stand, by the widest wingspan it takes, with what fits. */
export const STAND_SIZES: { size: StandSize; below: number; fits: string }[] = [
  { size: 'S', below: 24, fits: 'Twin Otter' },
  { size: 'M', below: 36, fits: 'ATR 72, Dash 8, CRJ-200' },
  { size: 'L', below: 52, fits: 'A320, 737' },
  { size: 'XL', below: Infinity, fits: 'A330' },
];

export const standSize = (s: { maxSpan: number }): StandSize =>
  STAND_SIZES.find((c) => s.maxSpan < c.below)!.size;
