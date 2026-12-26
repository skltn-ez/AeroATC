/**
 * Rounded pavement corners ("fillets") where taxiway centrelines meet: pure geometry, no DOM.
 * At every junction it returns the small ring between the two facing pavement edges and an arc
 * of `radius` metres tangent to both — the area a real airport adds so an aircraft can turn.
 * Positions are metres on the ground plane (P2: x east, z south).
 */
import type { P2 } from '../core/ground/graph';

export interface FilletLine {
  /** Centreline points, metres. */
  pts: P2[];
  /** Pavement width, metres. */
  w: number;
}

const dist = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.z - b.z);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const cross = (ax: number, az: number, bx: number, bz: number) => ax * bz - az * bx;

/** Centreline segments of one line (zero-length ones dropped). */
interface Seg {
  a: P2;
  b: P2;
}

function segmentsOf(line: FilletLine): Seg[] {
  const out: Seg[] = [];
  for (let i = 1; i < line.pts.length; i++) {
    const a = line.pts[i - 1]!;
    const b = line.pts[i]!;
    if (dist(a, b) > 1e-6) out.push({ a, b });
  }
  return out;
}

/** Closest point on segment a–b to p, with its parameter t and distance. */
function closestOnSeg(p: P2, a: P2, b: P2): { q: P2; t: number; d: number } {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const l2 = abx * abx + abz * abz;
  const t = l2 > 0 ? clamp(((p.x - a.x) * abx + (p.z - a.z) * abz) / l2, 0, 1) : 0;
  const q = { x: a.x + abx * t, z: a.z + abz * t };
  return { q, t, d: dist(p, q) };
}

/** Closest points between two non-degenerate segments. */
function segSeg(a1: P2, a2: P2, b1: P2, b2: P2): { p: P2; q: P2; d: number } {
  const d1x = a2.x - a1.x;
  const d1z = a2.z - a1.z;
  const d2x = b2.x - b1.x;
  const d2z = b2.z - b1.z;
  const rx = a1.x - b1.x;
  const rz = a1.z - b1.z;
  const A = d1x * d1x + d1z * d1z;
  const E = d2x * d2x + d2z * d2z;
  const F = d2x * rx + d2z * rz;
  const C = d1x * rx + d1z * rz;
  const B = d1x * d2x + d1z * d2z;
  const den = A * E - B * B;
  if (den <= 1e-12) {
    // Parallel: the closest pair is always an endpoint of one segment to the other.
    const opts = [
      { p: a1, q: closestOnSeg(a1, b1, b2).q },
      { p: a2, q: closestOnSeg(a2, b1, b2).q },
      { p: closestOnSeg(b1, a1, a2).q, q: b1 },
      { p: closestOnSeg(b2, a1, a2).q, q: b2 },
    ];
    let best = opts[0]!;
    for (const o of opts) if (dist(o.p, o.q) < dist(best.p, best.q)) best = o;
    return { p: best.p, q: best.q, d: dist(best.p, best.q) };
  }
  const s = clamp((B * F - C * E) / den, 0, 1);
  let t = (B * s + F) / E;
  let ss = s;
  if (t < 0) {
    t = 0;
    ss = clamp(-C / A, 0, 1);
  } else if (t > 1) {
    t = 1;
    ss = clamp((B - C) / A, 0, 1);
  }
  const p = { x: a1.x + d1x * ss, z: a1.z + d1z * ss };
  const q = { x: b1.x + d2x * t, z: b1.z + d2z * t };
  return { p, q, d: dist(p, q) };
}

/**
 * Junction points: segment pairs of different lines within 0.5 m, plus any vertex within 1 m of
 * another line's segments (a line's end meeting the inside of another line). Candidates within
 * 1.25 m of each other are one junction; the junction point is their centroid.
 */
function junctionPoints(lines: FilletLine[]): P2[] {
  const segs = lines.map(segmentsOf);
  const cands: P2[] = [];
  for (let i = 0; i < lines.length; i++)
    for (let j = i + 1; j < lines.length; j++)
      for (const s1 of segs[i]!)
        for (const s2 of segs[j]!) {
          const { p, q, d } = segSeg(s1.a, s1.b, s2.a, s2.b);
          if (d <= 0.5) cands.push({ x: (p.x + q.x) / 2, z: (p.z + q.z) / 2 });
        }
  for (let i = 0; i < lines.length; i++)
    for (const v of lines[i]!.pts) {
      let hit = false;
      for (let j = 0; j < lines.length && !hit; j++) {
        if (j === i) continue;
        for (const s of segs[j]!)
          if (closestOnSeg(v, s.a, s.b).d <= 1) {
            hit = true;
            break;
          }
      }
      if (hit) cands.push({ x: v.x, z: v.z });
    }
  if (!cands.length) return [];
  const n = cands.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++) {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb && dist(cands[a]!, cands[b]!) <= 1.25) parent[rb] = ra;
    }
  const groups = new Map<number, P2[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const g = groups.get(r);
    if (g) g.push(cands[i]!);
    else groups.set(r, [cands[i]!]);
  }
  const out: P2[] = [];
  for (const g of groups.values()) {
    let x = 0;
    let z = 0;
    for (const p of g) {
      x += p.x;
      z += p.z;
    }
    out.push({ x: x / g.length, z: z / g.length });
  }
  return out;
}

/** One arm of pavement leaving a junction: unit direction, half-width basis and remaining length. */
interface Arm {
  ux: number;
  uz: number;
  ang: number;
  /** Full pavement width. */
  w: number;
  /** Metres of centreline from the junction to the line's end. */
  len: number;
  /** Anchor point on the centreline (vertex or foot), for the edge offsets. */
  ax: number;
  az: number;
}

const LOOKAHEAD = 12;
const ARM_TOL = 1;

/** Add the arm that follows `seq` (anchor first, then along the line) away from `junc`. */
function tryArm(seq: P2[], junc: P2, w: number, out: Arm[]): void {
  if (seq.length < 2) return;
  let path = 0;
  for (let i = 1; i < seq.length; i++) path += dist(seq[i - 1]!, seq[i]!);
  if (path < 1e-6) return;
  // point LOOKAHEAD metres along the line, or its end when shorter
  const target = Math.min(LOOKAHEAD, path);
  let acc = 0;
  let px = seq[0]!.x;
  let pz = seq[0]!.z;
  for (let i = 1; i < seq.length; i++) {
    const a = seq[i - 1]!;
    const b = seq[i]!;
    const d = dist(a, b);
    if (d > 1e-9 && acc + d >= target) {
      const r = (target - acc) / d;
      px = a.x + (b.x - a.x) * r;
      pz = a.z + (b.z - a.z) * r;
      break;
    }
    acc += d;
    px = b.x;
    pz = b.z;
  }
  const vx = px - junc.x;
  const vz = pz - junc.z;
  const vl = Math.hypot(vx, vz);
  if (vl < 1e-6) return;
  out.push({
    ux: vx / vl,
    uz: vz / vl,
    ang: Math.atan2(vz, vx),
    w,
    len: path + dist(junc, seq[0]!),
    ax: seq[0]!.x,
    az: seq[0]!.z,
  });
}

/** Every arm of one line leaving `junc`: both ways at a vertex or an interior touch, one at an end. */
function armsOfLine(pts: P2[], w: number, junc: P2, out: Arm[]): void {
  const n = pts.length;
  if (n < 2) return;
  for (let k = 0; k < n; k++) {
    if (dist(pts[k]!, junc) > ARM_TOL) continue;
    if (k > 0) tryArm(pts.slice(0, k + 1).reverse(), junc, w, out);
    if (k < n - 1) tryArm(pts.slice(k), junc, w, out);
  }
  for (let k = 0; k < n - 1; k++) {
    const a = pts[k]!;
    const b = pts[k + 1]!;
    if (dist(a, b) <= 1e-6) continue;
    const { q, t, d } = closestOnSeg(junc, a, b);
    if (d > ARM_TOL || t <= 0.02 || t >= 0.98) continue;
    tryArm([q, ...pts.slice(k + 1)], junc, w, out);
    tryArm([q, ...pts.slice(0, k + 1).reverse()], junc, w, out);
  }
}

const SAME_DIR = (5 * Math.PI) / 180;
const TAU = Math.PI * 2;

/** Arms pointing the same way within 5 degrees count as one (the wider). */
function mergeArms(arms: Arm[]): Arm[] {
  const list = arms.slice().sort((a, b) => a.ang - b.ang);
  const diff = (a: number, b: number) => {
    const d = Math.abs(a - b) % TAU;
    return Math.min(d, TAU - d);
  };
  for (;;) {
    let merged = false;
    for (let i = 0; i < list.length && !merged; i++) {
      const j = (i + 1) % list.length;
      if (i === j) break;
      if (diff(list[i]!.ang, list[j]!.ang) <= SAME_DIR) {
        const a = list[i]!;
        const b = list[j]!;
        const drop = a.w > b.w || (a.w === b.w && a.len >= b.len) ? b : a;
        list.splice(list.indexOf(drop), 1);
        merged = true;
      }
    }
    if (!merged) return list;
  }
}

const norm = (x: number, z: number): P2 | null => {
  const l = Math.hypot(x, z);
  return l > 1e-9 ? { x: x / l, z: z / l } : null;
};

/**
 * The fillet ring for one pair of neighbouring arms: corner C where the two facing pavement
 * edges cross, the arc of `radius` tangent to both (bulging towards C), or null when the pair
 * is too shallow/steep or the arms are too short.
 */
function cornerRing(junc: P2, a: Arm, b: Arm, radius: number): P2[] | null {
  const dot = clamp(a.ux * b.ux + a.uz * b.uz, -1, 1);
  const theta = Math.acos(dot);
  const deg = (theta * 180) / Math.PI;
  if (deg < 25 || deg > 155) return null;
  // unit normal of each arm pointing towards the other arm's side
  const n1 = norm(b.ux - dot * a.ux, b.uz - dot * a.uz);
  const n2 = norm(a.ux - dot * b.ux, a.uz - dot * b.uz);
  if (!n1 || !n2) return null;
  // the two facing edges: centreline offset by the half width towards the other arm
  const e1x = a.ax + (a.w / 2) * n1.x;
  const e1z = a.az + (a.w / 2) * n1.z;
  const e2x = b.ax + (b.w / 2) * n2.x;
  const e2z = b.az + (b.w / 2) * n2.z;
  const den = cross(a.ux, a.uz, b.ux, b.uz);
  if (Math.abs(den) < 1e-9) return null;
  const s = cross(e2x - e1x, e2z - e1z, b.ux, b.uz) / den;
  const C = { x: e1x + s * a.ux, z: e1z + s * a.uz };
  if (!isFinite(C.x) || !isFinite(C.z)) return null;
  // shrink the radius so the tangent points stay within 80% of each arm's usable length
  const along = (c: P2, u: Arm) => Math.max(0, (c.x - junc.x) * u.ux + (c.z - junc.z) * u.uz);
  const tanHalf = Math.tan(theta / 2);
  const r = Math.min(radius, 0.8 * (a.len - along(C, a)) * tanHalf, 0.8 * (b.len - along(C, b)) * tanHalf);
  if (!isFinite(r) || r < 4) return null;
  // arc centre on the arm-angle bisector beyond C; tangent points at distance r along the normals
  const sinHalf = Math.sin(theta / 2);
  const mx = a.ux + b.ux;
  const mz = a.uz + b.uz;
  const ml = Math.hypot(mx, mz);
  if (ml < 1e-9) return null;
  const O = { x: C.x + (r / sinHalf) * (mx / ml), z: C.z + (r / sinHalf) * (mz / ml) };
  const T1 = { x: O.x - r * n1.x, z: O.z - r * n1.z };
  const T2 = { x: O.x - r * n2.x, z: O.z - r * n2.z };
  const a1 = Math.atan2(T1.z - O.z, T1.x - O.x);
  const a2 = Math.atan2(T2.z - O.z, T2.x - O.x);
  let d = a2 - a1;
  while (d > Math.PI) d -= TAU;
  while (d <= -Math.PI) d += TAU;
  const major = d > 0 ? d - TAU : d + TAU;
  const mid = (sweep: number) => ({
    x: O.x + r * Math.cos(a1 + sweep / 2),
    z: O.z + r * Math.sin(a1 + sweep / 2),
  });
  // the arc bulging towards C is the one whose midpoint is nearer to C
  const sweep = dist(mid(d), C) <= dist(mid(major), C) ? d : major;
  const segs = Math.max(9, Math.ceil(Math.abs(sweep) / (Math.PI / 24)));
  const ring: P2[] = [C, T1];
  for (let k = 1; k < segs; k++) {
    const ang = a1 + (sweep * k) / segs;
    ring.push({ x: O.x + r * Math.cos(ang), z: O.z + r * Math.sin(ang) });
  }
  ring.push(T2);
  let area2 = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    if (!isFinite(p.x) || !isFinite(p.z) || !isFinite(q.x) || !isFinite(q.z)) return null;
    area2 += p.x * q.z - q.x * p.z;
  }
  return Math.abs(area2) > 1e-6 ? ring : null;
}

/**
 * Closed rings (first point not repeated) for the rounded corners of every junction between the
 * given centreline ribbons. Deterministic; never throws on degenerate input.
 */
export function junctionFillets(lines: FilletLine[], radius = 30): P2[][] {
  const rings: P2[][] = [];
  if (lines.length < 2 || !(radius > 0)) return rings;
  for (const junc of junctionPoints(lines)) {
    const arms: Arm[] = [];
    for (const l of lines) armsOfLine(l.pts, l.w, junc, arms);
    const merged = mergeArms(arms);
    if (merged.length < 2) continue;
    const seenPairs = new Set<string>();
    const corners: P2[] = [];
    for (let i = 0; i < merged.length; i++) {
      const j = (i + 1) % merged.length;
      if (i === j) continue;
      const key = i < j ? `${i}:${j}` : `${j}:${i}`;
      if (seenPairs.has(key)) continue;
      seenPairs.add(key);
      const ring = cornerRing(junc, merged[i]!, merged[j]!, radius);
      if (!ring) continue;
      if (corners.some((c) => dist(c, ring[0]!) < 1)) continue;
      corners.push(ring[0]!);
      rings.push(ring);
    }
  }
  return rings;
}
