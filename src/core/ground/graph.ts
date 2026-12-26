/**
 * Taxi network graph: pure geometry on the ground plane, no DOM/WebGL.
 * Used by the tower view (scenery taxiing) and by the sim core (ground control).
 */
import { project } from '../geo';
import type { Runway } from '../airport/types';

export const M_PER_NM = 1852;

export type LatLon = [number, number];
export interface P2 {
  x: number;
  z: number;
}

/** A taxiway centreline: width in metres and lat/lon points. */
export interface TaxiLine {
  w: number;
  pts: LatLon[];
  ref?: string;
  /** Closed taxiway (not used for normal routing). */
  closed?: boolean;
}

/** Core position (NM east/north) → ground metres (x east, z south). */
const toGround = (v: { x: number; y: number }): P2 => ({ x: v.x * M_PER_NM, z: -v.y * M_PER_NM });

export const llToGround = (ap: { lat: number; lon: number }, [lat, lon]: LatLon): P2 => {
  const p = project(lat, lon, ap.lat, ap.lon);
  return { x: p.x * M_PER_NM, z: -p.y * M_PER_NM };
};

export interface TaxiGraph {
  nodes: P2[];
  adj: { to: number; d: number; ref?: string; closed?: boolean }[][];
}

/** Line ends this close to another line are joined to it (m): OSM taxiways mostly share nodes, a few just miss. */
const SNAP_M = 15;
/** Stand lines often stop short of the taxilane: their entry end may be this far from it (m). */
const STAND_SNAP_M = 80;

const d2 = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.z - b.z);

function nearestOnSegment(p: P2, a: P2, b: P2): { q: P2; t: number } {
  const ab = { x: b.x - a.x, z: b.z - a.z };
  const l2 = ab.x * ab.x + ab.z * ab.z;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * ab.x + (p.z - a.z) * ab.z) / l2)) : 0;
  return { q: { x: a.x + ab.x * t, z: a.z + ab.z * t }, t };
}

/**
 * Build the network: every line vertex is a node (shared OSM nodes merge), consecutive vertices are edges.
 * Dangling ends of taxiways, and the entry end of every stand line, are joined to the nearest other edge.
 * Returns the graph and, per stand, the node of its stop mark.
 */
export function buildTaxiGraph<S extends { pts: P2[] }>(
  ap: { lat: number; lon: number },
  taxiways: TaxiLine[],
  stands: S[],
): { graph: TaxiGraph; standNode: Map<S, number>; standEntry: Map<S, number> } {
  const nodes: P2[] = [];
  const index = new Map<string, number>();
  const edges = new Set<string>();
  const adj: { to: number; d: number; ref?: string; closed?: boolean }[][] = [];
  const node = (p: P2) => {
    const k = `${Math.round(p.x * 2)},${Math.round(p.z * 2)}`;
    let i = index.get(k);
    if (i === undefined) {
      index.set(k, (i = nodes.length));
      nodes.push(p);
      adj.push([]);
    }
    return i;
  };
  const link = (a: number, b: number, ref?: string, closed?: boolean) => {
    if (a === b) return;
    const key = `${a},${b}`;
    if (edges.has(key)) {
      // merge: an open line wins over a closed one, and a named one over an unnamed one
      const merge = (list: { to: number; d: number; ref?: string; closed?: boolean }[], toNode: number) => {
        const e = list.find((x) => x.to === toNode);
        if (!e) return;
        if (ref && !e.ref) e.ref = ref;
        if (e.closed && !closed) e.closed = undefined; // open wins
      };
      merge(adj[a]!, b);
      merge(adj[b]!, a);
      return;
    }
    edges.add(key).add(`${b},${a}`);
    const d = d2(nodes[a]!, nodes[b]!);
    const meta = { ...(ref ? { ref } : {}), ...(closed ? { closed } : {}) };
    adj[a]!.push({ to: b, d, ...meta });
    adj[b]!.push({ to: a, d, ...meta });
  };
  const lines: number[][] = [];
  type Seg = { a: number; b: number; ref?: string; closed?: boolean };
  const segs: Seg[] = [];
  for (const t of taxiways) {
    const ids = t.pts.map((p) => node(llToGround(ap, p)));
    ids.slice(1).forEach((b, i) => {
      link(ids[i]!, b, t.ref, t.closed);
      segs.push({ a: ids[i]!, b, ref: t.ref, closed: t.closed });
    });
    lines.push(ids);
  }
  /** Join node n to the nearest segment within `max` m that it isn't on, splitting the segment there. */
  const join = (n: number, max: number) => {
    let best: { s: number; q: P2; t: number; d: number } | null = null;
    segs.forEach((seg, s) => {
      const { a, b } = seg;
      if (a === n || b === n) return;
      const { q, t } = nearestOnSegment(nodes[n]!, nodes[a]!, nodes[b]!);
      const d = d2(q, nodes[n]!);
      if (d < max && (!best || d < best.d)) best = { s, q, t, d };
    });
    if (!best) return;
    const { s, q, t } = best as { s: number; q: P2; t: number };
    const { a, b, ref, closed } = segs[s]!;
    if (t < 0.02) return link(n, a); // joining link has no ref
    if (t > 0.98) return link(n, b);
    const m = node(q);
    link(a, m, ref, closed);
    link(m, b, ref, closed);
    segs.splice(s, 1, { a, b: m, ref, closed }, { a: m, b, ref, closed });
    link(n, m); // joining link has no ref
  };
  for (const ids of lines)
    for (const end of [ids[0]!, ids[ids.length - 1]!]) if (adj[end]!.length <= 1) join(end, SNAP_M);

  const standNode = new Map<S, number>();
  const standEntry = new Map<S, number>();
  for (const s of stands) {
    const ids = s.pts.map(node);
    ids.slice(1).forEach((b, i) => link(ids[i]!, b));
    join(ids[0]!, STAND_SNAP_M);
    standNode.set(s, ids[ids.length - 1]!);
    standEntry.set(s, ids[0]!);
  }
  return { graph: { nodes, adj }, standNode, standEntry };
}

export function nearestNode(g: TaxiGraph, p: P2): number {
  let best = -1;
  let bd = Infinity;
  g.nodes.forEach((n, i) => {
    const d = d2(n, p);
    if (d < bd && g.adj[i]!.length) [best, bd] = [i, d];
  });
  return best;
}

/** Shortest path between two nodes as node indexes (Dijkstra), or null when they aren't connected. */
export function routeNodes(
  g: TaxiGraph,
  from: number,
  to: number,
  opts?: { closed?: boolean },
): number[] | null {
  if (from === to) return [from];
  const dist = new Float64Array(g.nodes.length).fill(Infinity);
  const prev = new Int32Array(g.nodes.length).fill(-1);
  const done = new Uint8Array(g.nodes.length);
  dist[from] = 0;
  // binary heap of [dist, node]
  const heap: [number, number][] = [[0, from]];
  const push = (e: [number, number]) => {
    heap.push(e);
    for (let i = heap.length - 1; i > 0;) {
      const p = (i - 1) >> 1;
      if (heap[p]![0] <= heap[i]![0]) break;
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
        if (l < heap.length && heap[l]![0] < heap[m]![0]) m = l;
        if (r < heap.length && heap[r]![0] < heap[m]![0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i]!, heap[m]!];
        i = m;
      }
    }
    return top;
  };
  const allowClosed = opts?.closed === true;
  while (heap.length) {
    const [, u] = pop();
    if (done[u]) continue;
    done[u] = 1;
    if (u === to) break;
    for (const { to: v, d, closed } of g.adj[u]!) {
      if (closed && !allowClosed) continue;
      const nd = dist[u]! + d;
      if (nd < dist[v]!) {
        dist[v] = nd;
        prev[v] = u;
        push([nd, v]);
      }
    }
  }
  if (!done[to]) return null;
  const out: number[] = [];
  for (let n = to; n !== -1; n = prev[n]!) out.push(n);
  return out.reverse();
}

/** Shortest path between two nodes as points (Dijkstra), or null when they aren't connected. */
export function route(g: TaxiGraph, from: number, to: number): P2[] | null {
  const nodes = routeNodes(g, from, to);
  return nodes ? nodes.map((n) => g.nodes[n]!) : null;
}

/** A name used by less than this in one stretch is left out: crossing, not using. The last one always counts. */
export const MIN_NAMED_M = 20;

/** The taxiway names a path uses in order, without repeats in a row and without unnamed edges. */
export function namesAlong(g: TaxiGraph, nodes: readonly number[]): string[] {
  const out: string[] = [];
  let cur: string | undefined;
  let curM = 0;
  const flush = (end = false) => {
    if (cur && (end || curM >= MIN_NAMED_M) && out[out.length - 1] !== cur) out.push(cur);
    cur = undefined;
    curM = 0;
  };
  for (let i = 1; i < nodes.length; i++) {
    const a = nodes[i - 1]!;
    const b = nodes[i]!;
    const edge = g.adj[a]?.find((e) => e.to === b);
    const ref = edge?.ref;
    const len = edge?.d ?? d2(g.nodes[a]!, g.nodes[b]!);
    if (!ref) {
      flush();
      continue;
    }
    if (ref !== cur) {
      flush();
      cur = ref;
      curM = len;
    } else {
      curM += len;
    }
  }
  flush(true);
  return out;
}

/** Total path length in metres. */
export function pathLength(g: TaxiGraph, nodes: readonly number[]): number {
  let sum = 0;
  for (let i = 1; i < nodes.length; i++) {
    const a = nodes[i - 1]!;
    const b = nodes[i]!;
    const edge = g.adj[a]?.find((e) => e.to === b);
    sum += edge?.d ?? d2(g.nodes[a]!, g.nodes[b]!);
  }
  return sum;
}

/** Whether a path runs over any of the runways (their paved width, ends included), checked every few metres. */
export function crossesRunway(pts: P2[], runways: Runway[]): boolean {
  const boxes = runways.map((r) => {
    const a = toGround(r.pos);
    const h = (r.heading * Math.PI) / 180;
    return {
      a,
      f: { x: Math.sin(h), z: -Math.cos(h) },
      len: r.lengthFt * 0.3048,
      half: (r.widthFt * 0.3048) / 2,
    };
  });
  const on = (p: P2) =>
    boxes.some(({ a, f, len, half }) => {
      const d = { x: p.x - a.x, z: p.z - a.z };
      const along = d.x * f.x + d.z * f.z;
      return along > -60 && along < len + 60 && Math.abs(d.x * f.z - d.z * f.x) < half;
    });
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1]!, pts[i]!];
    const n = Math.ceil(d2(a, b) / 5);
    for (let k = 0; k < n; k++)
      if (on({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n })) return true;
  }
  return false;
}
