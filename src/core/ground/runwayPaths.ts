/**
 * Pushback and runway paths for ground control: pure geometry on the ground map.
 * The sim moves aircraft along these paths; nothing here keeps state or uses the DOM.
 */
import type { Runway } from '../airport/types';
import { M_PER_NM, type P2, type TaxiGraph } from './graph';
import type { GroundHold, GroundMap, GroundStand } from './map';

const EPS = 1e-6;
const FT = 0.3048;

const sub = (a: P2, b: P2): P2 => ({ x: a.x - b.x, z: a.z - b.z });
const add = (a: P2, b: P2): P2 => ({ x: a.x + b.x, z: a.z + b.z });
const mul = (a: P2, k: number): P2 => ({ x: a.x * k, z: a.z * k });
const dot = (a: P2, b: P2) => a.x * b.x + a.z * b.z;
const cross = (a: P2, b: P2) => a.x * b.z - a.z * b.x;
const dist = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.z - b.z);
const lerp = (a: P2, b: P2, t: number): P2 => ({
  x: a.x + (b.x - a.x) * t,
  z: a.z + (b.z - a.z) * t,
});
const unit = (v: P2): P2 => {
  const l = Math.hypot(v.x, v.z);
  return l < EPS ? { x: 0, z: 0 } : { x: v.x / l, z: v.z / l };
};
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const angleBetween = (a: P2, b: P2) => Math.acos(clamp(dot(unit(a), unit(b)), -1, 1));

interface Frame {
  thr: P2;
  along: P2;
  right: P2;
}

const toGround = (p: { x: number; y: number }): P2 => ({
  x: p.x * M_PER_NM,
  z: -p.y * M_PER_NM,
});

function frame(runway: Runway): Frame {
  const h = (runway.heading * Math.PI) / 180;
  return {
    thr: toGround(runway.pos),
    along: { x: Math.sin(h), z: -Math.cos(h) },
    right: { x: Math.cos(h), z: Math.sin(h) },
  };
}

/** Metres along the runway from its threshold, and to the right of the centreline. */
export function alongRunway(runway: Runway, p: P2): { along: number; across: number } {
  const f = frame(runway);
  const d = sub(p, f.thr);
  return { along: dot(d, f.along), across: dot(d, f.right) };
}

/** The runway axis through the hold midpoints, pointed towards the 20 (north) end. */
function runwayAxis(map: GroundMap): P2 {
  const pts = map.holds.filter((h) => h.kind === 'runway').map((h) => mul(add(h.a, h.b), 0.5));
  if (pts.length < 2) return { x: 0, z: -1 };
  const mx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const mz = pts.reduce((s, p) => s + p.z, 0) / pts.length;
  let cxx = 0;
  let czz = 0;
  let cxz = 0;
  for (const p of pts) {
    const dx = p.x - mx;
    const dz = p.z - mz;
    cxx += dx * dx;
    czz += dz * dz;
    cxz += dx * dz;
  }
  const phi = 0.5 * Math.atan2(2 * cxz, cxx - czz);
  const axis = { x: Math.cos(phi), z: Math.sin(phi) };
  // P2 z points south: the 20 end is the end with the smaller z.
  return axis.z > 0 ? { x: -axis.x, z: -axis.z } : axis;
}

/** Higher means more the way a pushed tail should go: 'south' nose = tail north. */
function tailScore(dir: P2, facing: 'north' | 'south', axis: P2): number {
  const along = dot(dir, axis);
  // Within 15 degrees of square to the runway, use west for north and east for south.
  if (Math.abs(along) <= 0.2588) return facing === 'south' ? -dir.x : dir.x;
  return facing === 'south' ? along : -along;
}

function nearestNode(g: TaxiGraph, p: P2, maxD = 2): number {
  let best = -1;
  let bd = maxD;
  g.nodes.forEach((n, i) => {
    if (!g.adj[i]!.length) return;
    const d = dist(n, p);
    if (d <= bd) [best, bd] = [i, d];
  });
  return best;
}

/** Stand line nodes from the entry end to the stop mark. */
function standNodes(map: GroundMap, stand: GroundStand): number[] | null {
  const nodes = stand.pts.map((p) => nearestNode(map.graph, p, 2));
  if (nodes.some((n) => n < 0)) return null;
  const stop = map.standNode.get(stand);
  if (stop !== undefined && nodes[nodes.length - 1] !== stop) {
    if (dist(map.graph.nodes[stop]!, stand.stop) < 2) nodes[nodes.length - 1] = stop;
    else return null;
  }
  return nodes;
}

/**
 * The point lenM behind the stop, walking the stand line back towards the entry.
 * If the line is too short the tail is let run on straight past the entry.
 */
function tailStart(stand: GroundStand, lenM: number): { p: P2; toEntry: P2[] } {
  const pts = stand.pts;
  let left = lenM;
  for (let i = pts.length - 1; i > 0; i--) {
    const a = pts[i]!;
    const b = pts[i - 1]!;
    const d = dist(a, b);
    if (left <= d + EPS) {
      const p = lerp(a, b, d ? left / d : 0);
      return { p, toEntry: [p, ...pts.slice(0, i).reverse()] };
    }
    left -= d;
  }
  const back = unit(sub(pts[0]!, pts[1] ?? pts[0]!));
  return { p: add(pts[0]!, mul(back, left)), toEntry: [add(pts[0]!, mul(back, left)), pts[0]!] };
}

/** From the stand entry, through unnamed joins, to the node where a named taxiway starts. */
function connectorToNamed(map: GroundMap, entry: number, keepOut: ReadonlySet<number>): number[] | null {
  const g = map.graph;
  const hasNamed = (n: number) => g.adj[n]!.some((e) => !e.closed && e.ref);
  if (hasNamed(entry)) return [entry];
  const distF = new Map<number, number>([[entry, 0]]);
  const prev = new Map<number, number>();
  const done = new Set<number>();
  const TURN_W = 25;
  for (;;) {
    let u = -1;
    let du = Infinity;
    for (const [n, d] of distF) if (!done.has(n) && d < du) [u, du] = [n, d];
    if (u < 0) return null;
    if (hasNamed(u) && u !== entry) {
      const out = [u];
      for (let n = prev.get(u)!; n !== undefined && n !== entry; n = prev.get(n)!) out.push(n);
      out.push(entry);
      return out.reverse();
    }
    done.add(u);
    const pu = prev.get(u);
    const inDir = pu === undefined ? null : unit(sub(g.nodes[u]!, g.nodes[pu]!));
    for (const e of g.adj[u]!) {
      if (e.closed || e.ref || keepOut.has(e.to) || done.has(e.to)) continue;
      const outDir = unit(sub(g.nodes[e.to]!, g.nodes[u]!));
      const turn = inDir ? angleBetween(inDir, outDir) : 0;
      const nd = du + e.d + TURN_W * turn;
      if (nd < (distF.get(e.to) ?? Infinity)) {
        distF.set(e.to, nd);
        prev.set(e.to, u);
      }
    }
  }
}

function edgeLen(g: TaxiGraph, u: number, v: number): number {
  return g.adj[u]!.find((e) => e.to === v)?.d ?? dist(g.nodes[u]!, g.nodes[v]!);
}

/** Follow one named taxiway in the pushed-tail direction for `need` metres. */
function followTaxiway(
  g: TaxiGraph,
  corner: number,
  first: number,
  need: number,
  facing: 'north' | 'south',
  axis: P2,
): { pts: P2[]; ref: string } | null {
  const firstEdge = g.adj[corner]!.find((e) => e.to === first && !e.closed && e.ref);
  if (!firstEdge?.ref) return null;
  const ref = firstEdge.ref;
  const pts = [g.nodes[corner]!];
  let distSoFar = 0;
  let prev = corner;
  let cur = corner;

  const step = (to: number, d: number) => {
    if (distSoFar + d >= need - EPS) {
      const t = need > distSoFar ? (need - distSoFar) / d : 0;
      pts.push(lerp(g.nodes[cur]!, g.nodes[to]!, clamp(t, 0, 1)));
      return true;
    }
    distSoFar += d;
    pts.push(g.nodes[to]!);
    prev = cur;
    cur = to;
    return false;
  };

  if (step(first, firstEdge.d)) return { pts, ref };
  while (distSoFar < need - EPS) {
    let best: { to: number; d: number; score: number } | null = null;
    for (const e of g.adj[cur]!) {
      if (e.closed || e.to === prev || e.ref !== ref) continue;
      const dir = unit(sub(g.nodes[e.to]!, g.nodes[cur]!));
      const score = tailScore(dir, facing, axis);
      if (!best || score > best.score || (score === best.score && e.d < best.d))
        best = { to: e.to, d: e.d, score };
    }
    if (!best || best.score <= EPS) return null;
    if (step(best.to, best.d)) return { pts, ref };
  }
  return { pts, ref };
}

function pushUnique(path: P2[], p: P2) {
  const last = path[path.length - 1];
  if (!last || dist(last, p) > EPS) path.push(p);
}

function pointBefore(path: P2[], idx: number, len: number): { p: P2; seg: number } {
  let left = len;
  for (let i = idx - 1; i >= 0; i--) {
    const d = dist(path[i]!, path[i + 1]!);
    if (left <= d + EPS) return { p: lerp(path[i]!, path[i + 1]!, d ? left / d : 0), seg: i };
    left -= d;
  }
  return { p: path[0]!, seg: 0 };
}

function pointAfter(path: P2[], idx: number, len: number): { p: P2; seg: number } {
  let left = len;
  for (let i = idx; i < path.length - 1; i++) {
    const d = dist(path[i]!, path[i + 1]!);
    if (left <= d + EPS) return { p: lerp(path[i]!, path[i + 1]!, d ? left / d : 0), seg: i };
    left -= d;
  }
  return { p: path[path.length - 1]!, seg: path.length - 2 };
}

/** Round the corner at path[idx]; returns the cut points when an arc was made. */
function filletAt(path: P2[], idx: number, radius: number): { path: P2[]; t1?: P2; t2?: P2 } {
  if (idx <= 0 || idx >= path.length - 1) return { path };
  const c = path[idx]!;
  const u = unit(sub(c, path[idx - 1]!));
  const v = unit(sub(path[idx + 1]!, c));
  if (dist(u, { x: 0, z: 0 }) < EPS || dist(v, { x: 0, z: 0 }) < EPS) return { path };
  const theta = angleBetween(u, v);
  if (theta < 0.02) return { path };

  const before = new Array<number>(path.length).fill(0);
  for (let i = idx - 1; i >= 0; i--) before[i] = before[i + 1]! + dist(path[i]!, path[i + 1]!);
  const after = new Array<number>(path.length).fill(0);
  for (let i = idx + 1; i < path.length; i++) after[i] = after[i - 1]! + dist(path[i - 1]!, path[i]!);

  let L = radius / Math.tan(theta / 2);
  L = Math.min(L, before[0]!, after[path.length - 1]!);
  if (L < 1) return { path };
  const r = L * Math.tan(theta / 2);

  const a = pointBefore(path, idx, L);
  const b = pointAfter(path, idx, L);
  const side = cross(u, v) >= 0 ? { x: -u.z, z: u.x } : { x: u.z, z: -u.x };
  const centre = add(a.p, mul(side, r));
  const av = sub(a.p, centre);
  const bv = sub(b.p, centre);
  const start = Math.atan2(av.z, av.x);
  const delta = Math.atan2(cross(av, bv), dot(av, bv));
  const arcLen = Math.hypot(av.x, av.z) * Math.abs(delta);
  const n = Math.max(1, Math.ceil(arcLen / 3));

  const out = path.slice(0, a.seg + 1);
  pushUnique(out, a.p);
  for (let k = 1; k < n; k++) {
    const ang = start + (delta * k) / n;
    pushUnique(out, { x: centre.x + r * Math.cos(ang), z: centre.z + r * Math.sin(ang) });
  }
  pushUnique(out, b.p);
  for (const p of path.slice(b.seg + 1)) pushUnique(out, p);
  return { path: out, t1: a.p, t2: b.p };
}

/** Laplacian-smooth a short approach, keeping both ends fixed, until bends are gentle. */
/** The same line with a point at least every 8 m, so that smoothing rounds the corner only. */
function everyFew(path: readonly P2[]): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < path.length; i++) {
    if (i) {
      const n = Math.ceil(dist(path[i - 1]!, path[i]!) / 8);
      for (let k = 1; k < n; k++) out.push(lerp(path[i - 1]!, path[i]!, k / n));
    }
    out.push({ ...path[i]! });
  }
  return out;
}

function smoothApproach(path: P2[]): P2[] {
  const out = path.map((p) => ({ ...p }));
  for (let iter = 0; iter < 80; iter++) {
    let worst = (34 * Math.PI) / 180;
    for (let i = 1; i < out.length - 1; i++) {
      const turn = angleBetween(sub(out[i]!, out[i - 1]!), sub(out[i + 1]!, out[i]!));
      if (turn > worst) worst = turn;
    }
    if (worst <= (34 * Math.PI) / 180 + 1e-6) break;
    for (let i = 1; i < out.length - 1; i++) {
      const a = out[i - 1]!;
      const b = out[i]!;
      const c = out[i + 1]!;
      out[i] = {
        x: b.x + 0.35 * ((a.x + c.x) / 2 - b.x),
        z: b.z + 0.35 * ((a.z + c.z) / 2 - b.z),
      };
    }
  }
  return out;
}

/** Subdivide long legs and drop accidental repeats; keeps first and last. */
function normalise(path: P2[]): P2[] {
  const clean: P2[] = [];
  for (const p of path) {
    const last = clean[clean.length - 1];
    if (!last || dist(last, p) > EPS) clean.push(p);
  }
  if (!clean.length) return [];
  const minGap: P2[] = [clean[0]!];
  for (let i = 1; i < clean.length; i++) {
    const p = clean[i]!;
    if (i === clean.length - 1 || dist(minGap[minGap.length - 1]!, p) >= 1) minGap.push(p);
  }
  const out: P2[] = [minGap[0]!];
  for (let i = 1; i < minGap.length; i++) {
    const a = minGap[i - 1]!;
    const b = minGap[i]!;
    const d = dist(a, b);
    const n = Math.max(1, Math.ceil(d / 40));
    for (let k = 1; k <= n; k++) pushUnique(out, lerp(a, b, k / n));
  }
  return out;
}

export function pushbackPath(
  map: GroundMap,
  stand: GroundStand,
  facing: 'north' | 'south',
  lenM: number,
): { path: P2[]; ref: string } | null {
  if (!stand.pushback || stand.pts.length < 2) return null;
  const nodes = standNodes(map, stand);
  if (!nodes) return null;
  const entry = nodes[0]!;
  const keepOut = new Set(nodes);
  const conn = connectorToNamed(map, entry, keepOut);
  if (!conn) return null;
  const corner = conn[conn.length - 1]!;
  const axis = runwayAxis(map);

  // Approaching nodes: tail start, back along the stand line, then unnamed joins to the corner.
  const tail = tailStart(stand, lenM);
  const approach: P2[] = [...tail.toEntry];
  for (const n of conn.slice(1)) pushUnique(approach, map.graph.nodes[n]!);
  approach[approach.length - 1] = map.graph.nodes[corner]!;

  const cameFrom = conn.length > 1 ? conn[conn.length - 2]! : nodes[1];
  // Stands along an apron lane: the tail goes deeper into the lane, so the nose points the way out.
  const out = conn.map((n) => map.graph.nodes[n]!).find((q) => dist(q, map.graph.nodes[entry]!) > 5);
  if (out && dist(map.graph.nodes[corner]!, map.graph.nodes[entry]!) > 20) {
    const at = map.graph.nodes[entry]!;
    const deeper = unit(sub(at, out));
    const pts = [...tail.toEntry, add(at, mul(deeper, lenM + 25))];
    return { path: normalise(smoothApproach(everyFew(pts))), ref: '' };
  }

  const candidates = map.graph.adj[corner]!.filter((e) => !e.closed && e.ref && e.to !== cameFrom)
    .map((e) => {
      const dir = unit(sub(map.graph.nodes[e.to]!, map.graph.nodes[corner]!));
      return { to: e.to, ref: e.ref!, score: tailScore(dir, facing, axis) };
    })
    .sort((a, b) => b.score - a.score);

  for (const cand of candidates) {
    const taxi = followTaxiway(map.graph, corner, cand.to, lenM + 45, facing, axis);
    if (!taxi) continue;
    const combined = [...approach];
    for (const p of taxi.pts.slice(1)) pushUnique(combined, p);
    const path = normalise(smoothApproach(everyFew(combined)));
    if (path.length >= 2) return { path, ref: taxi.ref };
  }
  return null;
}

interface Crossing {
  point: P2;
  a: number;
  b: number;
}

function segmentHit(a: P2, b: P2, c: P2, d: P2): P2 | null {
  const ab = sub(b, a);
  const cd = sub(d, c);
  const den = cross(ab, cd);
  if (Math.abs(den) < EPS) return null;
  const ac = sub(c, a);
  const t = cross(ac, cd) / den;
  const u = cross(ac, ab) / den;
  if (t < -EPS || t > 1 + EPS || u < -EPS || u > 1 + EPS) return null;
  return lerp(a, b, clamp(t, 0, 1));
}

function holdCrossings(map: GroundMap, hold: GroundHold): Crossing[] {
  const g = map.graph;
  const mid = mul(add(hold.a, hold.b), 0.5);
  const out: Crossing[] = [];
  for (let u = 0; u < g.nodes.length; u++) {
    for (const e of g.adj[u]!) {
      if (e.to <= u || e.closed || e.ref !== hold.taxiway) continue;
      const hit = segmentHit(g.nodes[u]!, g.nodes[e.to]!, hold.a, hold.b);
      if (hit) out.push({ point: hit, a: u, b: e.to });
    }
  }
  return out.sort((x, y) => dist(x.point, mid) - dist(y.point, mid));
}

function centrelineNodes(map: GroundMap, runway: Runway, ref: string): number[] {
  const f = frame(runway);
  const len = runway.lengthFt * FT;
  const out: number[] = [];
  map.graph.nodes.forEach((p, i) => {
    const open = map.graph.adj[i]!.filter((e) => !e.closed);
    const r = { along: dot(sub(p, f.thr), f.along), across: dot(sub(p, f.thr), f.right) };
    // The runway is not a taxiway in the graph, so its joins are leaf nodes on the centreline.
    const on =
      open.length === 1 &&
      open[0]!.ref === ref &&
      Math.abs(r.across) < 5 &&
      r.along > -0.25 * len &&
      r.along < 1.25 * len;
    if (on) out.push(i);
  });
  return out;
}

function routeOnTaxiway(
  g: TaxiGraph,
  from: number,
  to: number,
  ref: string,
  bannedA: number,
  bannedB: number,
): number[] | null {
  const allow = (u: number, v: number) => {
    if ((u === bannedA && v === bannedB) || (u === bannedB && v === bannedA)) return false;
    return g.adj[u]!.some((e) => e.to === v && !e.closed && (!e.ref || e.ref === ref));
  };
  const distF = new Map<number, number>([[from, 0]]);
  const prev = new Map<number, number>();
  const done = new Set<number>();
  // Small graphs: a simple priority loop is enough and keeps the edge filter exact.
  for (;;) {
    let u = -1;
    let du = Infinity;
    for (const [n, d] of distF) if (!done.has(n) && d < du) [u, du] = [n, d];
    if (u < 0) break;
    if (u === to) break;
    done.add(u);
    for (const e of g.adj[u]!) {
      if (done.has(e.to) || !allow(u, e.to)) continue;
      const nd = du + e.d;
      if (nd < (distF.get(e.to) ?? Infinity)) {
        distF.set(e.to, nd);
        prev.set(e.to, u);
      }
    }
  }
  if (!distF.has(to)) return null;
  const out = [to];
  for (let n = to; n !== from;) {
    n = prev.get(n)!;
    out.push(n);
  }
  return out.reverse();
}

interface ConnectorOption {
  run: number[];
  point: P2;
  arrive: P2;
  cost: number;
}

function connectorOptions(map: GroundMap, hold: GroundHold, runway: Runway): ConnectorOption[] {
  const crosses = holdCrossings(map, hold);
  if (!crosses.length) return [];
  const g = map.graph;
  const out: ConnectorOption[] = [];

  for (const cross of crosses) {
    const ban = [Math.min(cross.a, cross.b), Math.max(cross.a, cross.b)] as const;
    for (const runNode of centrelineNodes(map, runway, hold.taxiway)) {
      for (const via of [cross.a, cross.b]) {
        if (via === runNode) continue;
        const route = routeOnTaxiway(g, via, runNode, hold.taxiway, ban[0], ban[1]);
        if (!route || route.length < 2) continue;
        const before = route[route.length - 2]!;
        const arrive = unit(sub(g.nodes[runNode]!, g.nodes[before]!));
        let cost = dist(cross.point, g.nodes[via]!);
        for (let i = 1; i < route.length; i++) cost += edgeLen(g, route[i - 1]!, route[i]!);
        out.push({ run: route, point: cross.point, arrive, cost });
      }
    }
  }
  return out;
}

function finishRunwayJoin(path: P2[], idx: number, t: P2): { path: P2[]; join: P2 } | null {
  const c = path[idx]!;
  const u = unit(sub(c, path[idx - 1]!));
  const theta = angleBetween(u, t);
  const end = (join: P2) => {
    const e = add(join, mul(t, 60));
    const out = [...path.slice(0, idx + 1)];
    // keep any already-smoothed points up to the join, then the straight roll-out
    for (let i = idx + 1; i < path.length; i++) pushUnique(out, path[i]!);
    pushUnique(out, e);
    return { path: out, join };
  };
  if (theta <= (32 * Math.PI) / 180) return end(c);
  const far = add(c, mul(t, 400));
  const temp = [...path.slice(0, idx + 1), far];
  const filleted = filletAt(temp, idx, 30);
  if (!filleted.t2) return theta <= (35 * Math.PI) / 180 ? end(c) : null;
  const joined = filleted.path.slice(0, -1); // drop the far probe; last point is the join tangent
  const join = joined[joined.length - 1]!;
  const e = add(join, mul(t, 60));
  pushUnique(joined, e);
  return { path: joined, join };
}

export function lineUpPath(map: GroundMap, runway: Runway, holdId: string): P2[] | null {
  const hold = map.holds.find((h) => h.id === holdId);
  if (!hold || hold.kind !== 'runway') return null;
  const f = frame(runway);
  const t = f.along;
  const opts = connectorOptions(map, hold, runway)
    .map((o) => ({ ...o, turn: angleBetween(o.arrive, t) }))
    .filter((o) => o.turn <= (32 * Math.PI) / 180)
    .sort((a, b) => a.turn - b.turn || a.cost - b.cost);
  const best = opts[0];
  if (!best) return null;

  const pts: P2[] = [best.point];
  for (const n of best.run) pushUnique(pts, map.graph.nodes[n]!);
  pts[pts.length - 1] = map.graph.nodes[best.run[best.run.length - 1]!]!;
  const done = finishRunwayJoin(pts, pts.length - 1, t);
  return done ? normalise(done.path) : null;
}

function buildExitPath(
  map: GroundMap,
  runway: Runway,
  opt: ConnectorOption & { depart: P2; turn: number },
): P2[] | null {
  const f = frame(runway);
  const t = f.along;
  const runNode = opt.run[opt.run.length - 1]!;
  const rr = alongRunway(runway, map.graph.nodes[runNode]!);
  const node = map.graph.nodes[runNode]!;
  let pts: P2[];
  if (Math.abs(rr.across) < 3) {
    pts = [add(node, mul(t, -60)), node];
    for (const n of opt.run.slice(0, -1).reverse()) pushUnique(pts, map.graph.nodes[n]!);
  } else {
    const join = add(f.thr, mul(f.along, rr.along));
    pts = [add(join, mul(t, -60)), join];
    for (const n of opt.run.slice(0, -1).reverse()) pushUnique(pts, map.graph.nodes[n]!);
  }
  pushUnique(pts, opt.point);
  return normalise(pts);
}

/** Every valid exit branch over a runway hold, best first. `exitPath()` returns the first. */
export function exitPaths(map: GroundMap, runway: Runway, exitId: string): P2[][] {
  const hold = map.holds.find((h) => h.id === exitId);
  if (!hold || hold.kind !== 'runway') return [];
  const f = frame(runway);
  const t = f.along;

  const opts = connectorOptions(map, hold, runway)
    .map((o) => {
      const before = o.run[o.run.length - 2]!;
      const depart = unit(sub(map.graph.nodes[before]!, map.graph.nodes[o.run[o.run.length - 1]!]!));
      return { ...o, depart, turn: angleBetween(depart, t) };
    })
    .filter((o) => o.turn <= (38 * Math.PI) / 180)
    .sort((a, b) => a.turn - b.turn || a.cost - b.cost);

  const out: P2[][] = [];
  const seen = new Set<string>();
  for (const opt of opts) {
    const path = buildExitPath(map, runway, opt);
    if (!path || path.length < 2) continue;
    // Dedupe: same branch can appear via different connector options; the end point and
    // the direction just after the hold line identify it.
    const end = path[path.length - 1]!;
    const after = path[path.length - 2]!;
    const key = `${end.x.toFixed(1)},${end.z.toFixed(1)}|${after.x.toFixed(1)},${after.z.toFixed(1)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(path);
  }
  return out;
}

export function exitPath(map: GroundMap, runway: Runway, exitId: string): P2[] | null {
  return exitPaths(map, runway, exitId)[0] ?? null;
}

/** Runway holds in play, with the along position where the landing exit leaves the centreline. */
export function runwayExits(map: GroundMap, runway: Runway): { id: string; along: number }[] {
  const east = new Set(map.json.holds.filter((h) => h.eastSide).map((h) => h.id));
  const out: { id: string; along: number }[] = [];
  for (const hold of map.holds) {
    if (hold.kind !== 'runway' || east.has(hold.id)) continue;
    const path = exitPath(map, runway, hold.id);
    if (!path) continue;
    // The turn-off is the last centreline point before the path leaves the runway.
    let turn: P2 | null = null;
    for (let i = 0; i < path.length; i++) {
      if (Math.abs(alongRunway(runway, path[i]!).across) < 3) turn = path[i]!;
      else break;
    }
    if (!turn) continue;
    out.push({ id: hold.id, along: alongRunway(runway, turn).along });
  }
  return out.sort((a, b) => a.along - b.along);
}
