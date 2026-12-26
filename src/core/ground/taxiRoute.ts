/**
 * Taxi route finding: directed edges, no U-turns, named taxiways in the order asked, holds and stops.
 * Pure geometry on the ground map.
 */
import type { Runway } from '../airport/types';
import { MIN_NAMED_M, crossesRunway, pathLength, routeNodes, type P2, type TaxiGraph } from './graph';
import type { GroundHold, GroundMap, GroundStand } from './map';
import type { TaxiGoal } from './types';

export interface RouteStop {
  id: string;
  kind: 'runway' | 'intermediate' | 'taxiway';
  /** Metres along `points` where the nose must stop. */
  s: number;
}

export type TaxiRoute =
  { ok: true; points: P2[]; names: string[]; stops: RouteStop[] } | { ok: false; text: string };

interface DEdge {
  id: number;
  from: number;
  to: number;
  d: number;
  ref?: string;
  closed: boolean;
}

const OUT_OF_PLAY = new Set(['Q', 'R', 'J']);

const EPS = 1e-6;

const dist = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.z - b.z);
const headingVec = (deg: number): P2 => {
  const r = (deg * Math.PI) / 180;
  return { x: Math.sin(r), z: -Math.cos(r) };
};
const angleBetween = (a: P2, b: P2): number => {
  const la = Math.hypot(a.x, a.z);
  const lb = Math.hypot(b.x, b.z);
  if (!la || !lb) return 0;
  const c = Math.max(-1, Math.min(1, (a.x * b.x + a.z * b.z) / (la * lb)));
  return (Math.acos(c) * 180) / Math.PI;
};
const sub = (a: P2, b: P2): P2 => ({ x: a.x - b.x, z: a.z - b.z });

function nearestOnSegment(p: P2, a: P2, b: P2): { q: P2; t: number; d: number } {
  const ab = sub(b, a);
  const l2 = ab.x * ab.x + ab.z * ab.z;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * ab.x + (p.z - a.z) * ab.z) / l2)) : 0;
  const q = { x: a.x + ab.x * t, z: a.z + ab.z * t };
  return { q, t, d: dist(p, q) };
}

/** Parameter t on a→b and u on c→d where the segments cross, or null. Parallel counts only when touching? */
function crossParams(a: P2, b: P2, c: P2, d: P2): { t: number; u: number } | null {
  const r = sub(b, a);
  const s = sub(d, c);
  const den = r.x * s.z - r.z * s.x;
  const qp = sub(c, a);
  if (Math.abs(den) < 1e-9) return null;
  const t = (qp.x * s.z - qp.z * s.x) / den;
  const u = (qp.x * r.z - qp.z * r.x) / den;
  if (t < -EPS || t > 1 + EPS || u < -EPS || u > 1 + EPS) return null;
  return { t: Math.max(0, Math.min(1, t)), u: Math.max(0, Math.min(1, u)) };
}

/** Point at distance s along a polyline. */
function pointAt(pts: readonly P2[], s: number): P2 {
  let left = Math.max(0, s);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d = dist(a, b);
    if (left <= d || i === pts.length - 1) {
      const t = d ? Math.min(1, left / d) : 0;
      return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
    }
    left -= d;
  }
  return pts[pts.length - 1] ?? { x: 0, z: 0 };
}

/** The earliest distance along a polyline where it crosses a hold line, or null. */
function holdCrossing(pts: readonly P2[], hold: GroundHold): number | null {
  let best: number | null = null;
  let cum = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d = dist(a, b);
    const hit = crossParams(a, b, hold.a, hold.b);
    if (hit) {
      const s = cum + hit.t * d;
      if (best === null || s < best) best = s;
    }
    cum += d;
  }
  return best;
}

/** The earliest distance along a polyline that lies on a named taxiway or crosses it. */
function firstOnTaxiway(pts: readonly P2[], name: string, graph: TaxiGraph): number | null {
  let best: number | null = null;
  let cum = 0;
  const edges: { a: P2; b: P2 }[] = [];
  for (let i = 0; i < graph.nodes.length; i++)
    for (const e of graph.adj[i]!) {
      if (e.ref !== name || e.closed) continue;
      const b = graph.nodes[e.to]!;
      const a = graph.nodes[i]!;
      if (i < e.to) edges.push({ a, b });
    }
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d = dist(a, b);
    for (const edge of edges) {
      const hit = crossParams(a, b, edge.a, edge.b);
      if (hit) {
        const s = cum + hit.t * d;
        if (best === null || s < best) best = s;
      }
    }
    cum += d;
  }
  return best;
}

/** Names of a path from edges and how far along each was used. Mirrors namesAlong. */
function namesFromEdges(edges: readonly { ref?: string; len: number }[]): string[] {
  const out: string[] = [];
  let cur: string | undefined;
  let curM = 0;
  const flush = (end = false) => {
    if (cur && (end || curM >= MIN_NAMED_M) && out[out.length - 1] !== cur) out.push(cur);
    cur = undefined;
    curM = 0;
  };
  for (const e of edges) {
    if (!e.ref) {
      flush();
      continue;
    }
    if (e.ref !== cur) {
      flush();
      cur = e.ref;
      curM = e.len;
    } else curM += e.len;
  }
  flush(true);
  return out;
}

function buildEdges(g: TaxiGraph): { edges: DEdge[]; byFrom: DEdge[][] } {
  const edges: DEdge[] = [];
  const byFrom: DEdge[][] = g.nodes.map(() => []);
  for (let i = 0; i < g.nodes.length; i++)
    for (const e of g.adj[i]!) {
      const de: DEdge = { id: edges.length, from: i, to: e.to, d: e.d, ref: e.ref, closed: !!e.closed };
      edges.push(de);
      byFrom[i]!.push(de);
    }
  return { edges, byFrom };
}

function playable(edge: DEdge): boolean {
  return !edge.closed && !(edge.ref && OUT_OF_PLAY.has(edge.ref));
}

interface SearchResult {
  points: P2[];
  edges: { ref?: string; len: number }[];
  endCrossS: number;
}

/**
 * Dijkstra over (directed edge, names matched). `goalHold` makes the route end where it first crosses the line.
 * `ignoreHeading` is used to tell "that is behind us" from "no way".
 */
function search(
  map: GroundMap,
  dEdges: { edges: DEdge[]; byFrom: DEdge[][] },
  start: { pos: P2; headingDeg: number },
  cmd: { to: TaxiGoal; via: readonly string[]; holdShort?: string },
  runways: Runway[],
  goalHold: GroundHold | null,
  goalStand: { stand: GroundStand; stop: number; prev: number } | null,
  ignoreHeading: boolean,
): SearchResult | 'rejected' | null {
  const { graph } = map;
  const allowedHeads = ignoreHeading
    ? [start.headingDeg, (start.headingDeg + 180) % 360]
    : [start.headingDeg];
  const dirs = allowedHeads.map(headingVec);
  const startRefs = new Set<string>();
  const candidates: { edge: DEdge; posDist: number; angle: number; headAhead: boolean }[] = [];
  for (const e of dEdges.edges) {
    if (!playable(e)) continue;
    const a = graph.nodes[e.from]!;
    const b = graph.nodes[e.to]!;
    const near = nearestOnSegment(start.pos, a, b);
    if (near.d > 25) continue;
    const v = sub(b, a);
    let bestAngle = Infinity;
    for (const d of dirs) bestAngle = Math.min(bestAngle, angleBetween(v, d));
    const headAhead = (b.x - start.pos.x) * v.x + (b.z - start.pos.z) * v.z > 0;
    if (bestAngle <= 75 && headAhead)
      candidates.push({ edge: e, posDist: near.d, angle: bestAngle, headAhead });
  }
  if (!candidates.length) return null;
  candidates.sort((p, q) => p.posDist - q.posDist || p.angle - q.angle || p.edge.id - q.edge.id);
  const within8 = candidates.filter((c) => c.posDist <= 8);
  const starts = within8.length ? within8 : [candidates[0]!];

  const via = cmd.via;
  for (const c of starts) if (c.edge.ref) startRefs.add(c.edge.ref);
  const goalHoldName = goalHold?.taxiway;
  const exempt = new Set<string>(startRefs);
  if (goalHoldName) exempt.add(goalHoldName);
  const viaLen = via.length;
  const OFF_BUCKETS = 41;

  interface State {
    edge: DEdge;
    k: number;
    off: number;
    len: number; // how much of this edge was actually travelled
    phys: number;
    cost: number;
    prevKey: number;
    key: number;
  }
  const keyOf = (edgeId: number, k: number, off: number) =>
    (edgeId * (viaLen + 1) + k) * OFF_BUCKETS + Math.min(OFF_BUCKETS - 1, Math.ceil(off - 1e-9));

  const states = new Map<number, State>();
  const heap: { cost: number; key: number }[] = [];
  const push = (item: { cost: number; key: number }) => {
    heap.push(item);
    for (let i = heap.length - 1; i > 0;) {
      const p = (i - 1) >> 1;
      if (heap[p]!.cost <= heap[i]!.cost) break;
      [heap[p], heap[i]] = [heap[i]!, heap[p]!];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l]!.cost < heap[m]!.cost) m = l;
        if (r < heap.length && heap[r]!.cost < heap[m]!.cost) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i]!, heap[m]!];
        i = m;
      }
    }
    return top;
  };

  const nodeOnRef = (node: number, ref: string): boolean =>
    dEdges.byFrom[node]!.some((e) => playable(e) && e.ref === ref);

  for (const cand of starts) {
    const initEdge = cand.edge;
    const initHead = graph.nodes[initEdge.to]!;
    const initLen = dist(start.pos, initHead);
    let k0 = 0;
    let off0 = 0;
    if (viaLen > 0) {
      if (initEdge.ref && via[0] === initEdge.ref) k0 = 1;
      else if (!initEdge.ref && nodeOnRef(initEdge.to, via[0]!)) k0 = 1;
      else if (initEdge.ref && !exempt.has(initEdge.ref)) off0 = Math.min(40, initLen);
    }
    const initKey = keyOf(initEdge.id, k0, off0);
    const initCost = initLen + 3 * cand.posDist;
    const old = states.get(initKey);
    if (old && old.cost <= initCost + 1e-7) continue;
    states.set(initKey, {
      edge: initEdge,
      k: k0,
      off: off0,
      len: initLen,
      phys: initLen,
      cost: initCost,
      prevKey: -1,
      key: initKey,
    });
    push({ cost: initCost, key: initKey });
  }

  let best: { state: State; endCrossS: number; crossPoint: P2 | null } | null = null;

  const tryGoal = (st: State): { endCrossS: number; crossPoint: P2 | null } | null => {
    if (st.k !== viaLen) return null;
    if (goalHold) {
      const a = graph.nodes[st.edge.from]!;
      const b = graph.nodes[st.edge.to]!;
      const hit = crossParams(a, b, goalHold.a, goalHold.b);
      if (!hit) return null;
      if (hit.t * st.edge.d > st.len + 0.5) return null;
      const crossS = st.phys - st.len + hit.t * st.len;
      const q = { x: a.x + (b.x - a.x) * hit.t, z: a.z + (b.z - a.z) * hit.t };
      return { endCrossS: Math.max(0, crossS), crossPoint: q };
    }
    if (goalStand) {
      if (st.edge.to === goalStand.stop && st.edge.from === goalStand.prev) {
        return { endCrossS: st.phys, crossPoint: null };
      }
    }
    return null;
  };

  while (heap.length) {
    const { cost, key } = pop();
    const st = states.get(key)!;
    if (Math.abs(cost - st.cost) > 1e-7) continue;
    const hit = tryGoal(st);
    if (hit) {
      best = { state: st, endCrossS: hit.endCrossS, crossPoint: hit.crossPoint };
      break;
    }
    const u = st.edge.to;
    // Joins of a few centimetres have no direction of their own: look at the edge before them.
    let from: State | undefined = st;
    while (from && from.edge.d < 1.5) from = from.prevKey >= 0 ? states.get(from.prevKey) : undefined;
    const inVec = from
      ? sub(graph.nodes[from.edge.to]!, graph.nodes[from.edge.from]!)
      : headingVec(start.headingDeg);
    for (const e of dEdges.byFrom[u]!) {
      if (!playable(e)) continue;
      const outVec = sub(graph.nodes[e.to]!, graph.nodes[e.from]!);
      if (e.d >= 1.5 && angleBetween(inVec, outVec) > 100) continue;
      if (crossesRunway([graph.nodes[e.from]!, graph.nodes[e.to]!], runways)) continue;
      let k = st.k;
      let off = st.off;
      if (viaLen > 0) {
        if (k < viaLen && e.ref && e.ref === via[k]) k++;
        else if (k < viaLen && !e.ref && nodeOnRef(e.to, via[k]!)) k++;
        else if (e.ref && !exempt.has(e.ref) && !via.slice(0, k).includes(e.ref)) off += e.d;
        if (off > 40 + 1e-6) continue;
      }
      const newCost = st.cost + e.d;
      const nk = keyOf(e.id, k, off);
      const old = states.get(nk);
      if (old && old.cost <= newCost + 1e-7) continue;
      const ns: State = {
        edge: e,
        k,
        off,
        len: e.d,
        phys: st.phys + e.d,
        cost: newCost,
        prevKey: st.key,
        key: nk,
      };
      states.set(nk, ns);
      push({ cost: newCost, key: nk });
    }
  }

  if (!best) return null;
  const chain: State[] = [];
  for (
    let cur: State | undefined = best.state;
    cur;
    cur = cur.prevKey >= 0 ? states.get(cur.prevKey) : undefined
  )
    chain.push(cur);
  chain.reverse();
  const usedNamed = new Set<string>();
  for (const st of chain) {
    if (!st.edge.ref) continue;
    const key = st.edge.from < st.edge.to ? `${st.edge.from}-${st.edge.to}` : `${st.edge.to}-${st.edge.from}`;
    if (usedNamed.has(key)) return 'rejected';
    usedNamed.add(key);
  }
  if (chain.length) {
    const fromNode = chain[0]!.edge.to;
    const toNode = chain[chain.length - 1]!.edge.to;
    if (fromNode !== toNode) {
      const shortest = routeNodes(graph, fromNode, toNode);
      if (shortest) {
        const shortLen = pathLength(graph, shortest);
        if (shortLen > 1 && best.endCrossS > 3 * shortLen + 1) return 'rejected';
      }
    }
  }
  const points: P2[] = [start.pos];
  const edges: { ref?: string; len: number }[] = [];
  for (let i = 0; i < chain.length; i++) {
    const st = chain[i]!;
    const isLast = i === chain.length - 1;
    const head = graph.nodes[st.edge.to]!;
    if (isLast && best.crossPoint) points.push(best.crossPoint);
    else points.push(head);
    edges.push({ ref: st.edge.ref, len: st.len });
  }
  if (best.crossPoint) {
    const st = chain[chain.length - 1]!;
    const total = dist(graph.nodes[st.edge.from]!, graph.nodes[st.edge.to]!);
    const t = total > 0 ? dist(graph.nodes[st.edge.from]!, best.crossPoint) / total : 0;
    edges[edges.length - 1] = { ref: st.edge.ref, len: t * total };
  }
  return { points, edges, endCrossS: best.endCrossS };
}

interface Connectivity {
  graph: TaxiGraph;
  refs: Map<string, number[]>;
}

function connectivity(graph: TaxiGraph): Connectivity {
  const refs = new Map<string, number[]>();
  for (let i = 0; i < graph.nodes.length; i++)
    for (const e of graph.adj[i]!) {
      if (e.closed || !e.ref || OUT_OF_PLAY.has(e.ref)) continue;
      if (!refs.has(e.ref)) refs.set(e.ref, []);
      refs.get(e.ref)!.push(i, e.to);
    }
  return { graph, refs };
}

function refsConnected(c: Connectivity, a: string, b: string): boolean {
  const starts = c.refs.get(a);
  const goals = new Set(c.refs.get(b) ?? []);
  if (!starts || !goals.size) return false;
  const seen = new Uint8Array(c.graph.nodes.length);
  const q: number[] = [];
  for (const n of starts) {
    if (!seen[n]) {
      seen[n] = 1;
      q.push(n);
    }
  }
  for (let qi = 0; qi < q.length; qi++) {
    const u = q[qi]!;
    if (goals.has(u)) return true;
    for (const e of c.graph.adj[u]!) {
      if (e.closed || (e.ref && OUT_OF_PLAY.has(e.ref))) continue;
      if (!seen[e.to]) {
        seen[e.to] = 1;
        q.push(e.to);
      }
    }
  }
  return false;
}

export function taxiRoute(
  map: GroundMap,
  start: { pos: P2; headingDeg: number },
  cmd: { to: TaxiGoal; via: readonly string[]; holdShort?: string },
  runways: Runway[],
): TaxiRoute {
  const conn = connectivity(map.graph);
  for (const name of cmd.via)
    if (!conn.refs.has(name)) return { ok: false, text: `unable, there is no taxiway ${name}` };

  let goalHold: GroundHold | null = null;
  let goalStand: { stand: GroundStand; stop: number; prev: number } | null = null;
  if (cmd.to.kind === 'hold') {
    goalHold = map.holds.find((h) => h.id === cmd.to.id) ?? null;
    if (!goalHold) return { ok: false, text: `unable, there is no hold ${cmd.to.id}` };
  } else {
    const stand = map.stands.find((s) => s.id === cmd.to.id && !s.unused);
    if (!stand) return { ok: false, text: `unable, there is no stand ${cmd.to.id}` };
    const stop = map.standNode.get(stand)!;
    const prevPt = stand.pts[stand.pts.length - 2]!;
    let prev = -1;
    let bd = Infinity;
    // Only its neighbours: other nodes can lie on the very same spot.
    for (const { to: i } of map.graph.adj[stop]!) {
      const d = dist(map.graph.nodes[i]!, prevPt);
      if (d < bd) [bd, prev] = [d, i];
    }
    goalStand = { stand, stop, prev };
  }

  if (cmd.holdShort !== undefined) {
    const isHold = map.holds.some((h) => h.id === cmd.holdShort);
    const isTaxiway = conn.refs.has(cmd.holdShort);
    if (!isHold && !isTaxiway) {
      return { ok: false, text: `unable, there is no taxiway ${cmd.holdShort}` };
    }
  }

  const dEdges = buildEdges(map.graph);
  const result = search(map, dEdges, start, cmd, runways, goalHold, goalStand, false);
  // "To holding point L via F, P" leaves out the short pieces at either end: when the shortest way
  // follows the names given in their order, that is the way meant.
  if ((!result || result === 'rejected') && cmd.via.length > 0) {
    const plain = taxiRoute(map, start, { ...cmd, via: [] }, runways);
    if (plain.ok) {
      let i = 0;
      for (const n of plain.names) if (n === cmd.via[i]) i++;
      if (i === cmd.via.length) return plain;
    }
  }
  if (result === 'rejected') return { ok: false, text: 'unable, that is behind us' };
  if (!result) {
    const behind = search(map, dEdges, start, cmd, runways, goalHold, goalStand, true);
    if (behind === 'rejected') return { ok: false, text: 'unable, that is behind us' };
    if (behind) return { ok: false, text: 'unable, that is behind us' };
    if (cmd.via.length >= 2) {
      for (let i = 0; i + 1 < cmd.via.length; i++) {
        const a = cmd.via[i]!;
        const b = cmd.via[i + 1]!;
        if (!refsConnected(conn, a, b)) return { ok: false, text: `unable, ${a} does not lead to ${b}` };
      }
    }
    const a = cmd.via[cmd.via.length - 1];
    if (a) return { ok: false, text: `unable, ${a} does not lead to ${cmd.to.id}` };
    return { ok: false, text: 'unable, there is no way there' };
  }

  const points = result.points;
  const names = namesFromEdges(result.edges);
  const stops: RouteStop[] = [];

  for (const hold of map.holds) {
    if (hold.kind !== 'runway') continue;
    const s = holdCrossing(points, hold);
    if (s !== null && s > 0.75) stops.push({ id: hold.id, kind: 'runway', s: Math.max(0, s - 3) });
  }

  if (cmd.to.kind === 'hold') {
    const hold = goalHold!;
    stops.push({ id: hold.id, kind: hold.kind, s: Math.max(0, result.endCrossS - 3) });
  }

  if (cmd.holdShort !== undefined) {
    const hs = cmd.holdShort;
    const hold = map.holds.find((h) => h.id === hs);
    if (hold) {
      const s = hs === cmd.to.id && cmd.to.kind === 'hold' ? result.endCrossS : holdCrossing(points, hold);
      if (s === null) return { ok: false, text: `unable, ${hs} is not on our route` };
      stops.push({ id: hold.id, kind: hold.kind, s: Math.max(0, s - 3) });
    } else {
      const at = firstOnTaxiway(points, hs, map.graph);
      if (at === null) return { ok: false, text: `unable, ${hs} is not on our route` };
      stops.push({ id: hs, kind: 'taxiway', s: Math.max(0, at - 30) });
    }
  }

  // The goal hold is returned once, and runway holds always come back as runway stops.
  const seen = new Set<string>();
  const unique: RouteStop[] = [];
  for (const s of stops.sort((p, q) => p.s - q.s || p.id.localeCompare(q.id))) {
    const key = `${s.kind}:${s.id}:${Math.round(s.s * 10)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(s);
  }
  return { ok: true, points, names, stops: unique };
}

/** The length of a polyline in metres. */
export function routeLength(pts: readonly P2[]): number {
  let sum = 0;
  for (let i = 1; i < pts.length; i++) sum += dist(pts[i - 1]!, pts[i]!);
  return sum;
}

/** The point at a distance along a polyline (exported for the simulation). */
export { pointAt };
