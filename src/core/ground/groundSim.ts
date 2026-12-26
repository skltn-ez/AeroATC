/**
 * Kathmandu Ground simulation: deterministic 0.5 s ticks, routes, stops, traffic claims and commands.
 * No DOM, no clocks, no randomness.
 */
import type { Runway } from '../airport/types';
import { sizeFor, type AircraftSize } from '../aircraft/size';
import { M_PER_NM, type P2 } from './graph';
import type { GroundHold, GroundMap, GroundStand } from './map';
import { pointAt, routeLength, taxiRoute, type RouteStop } from './taxiRoute';
import type {
  GroundAircraft,
  GroundCommand,
  GroundEvent,
  GroundResult,
  GroundSimApi,
  TaxiGoal,
  WaitReason,
} from './types';

const DT = 0.5;
const KT = 0.514444;
const ACCEL = 0.4;
const BRAKE = 0.8;
const STOP_EPS = 0.05;

export interface GroundAddSpec {
  callsign: string;
  type: string;
  kind: 'arrival' | 'departure';
  exit?: string;
  stand?: string;
  destination?: string;
  at?: { pos: P2; headingDeg: number };
}

type StopMode = 'runway' | 'told' | 'clearance' | 'stand';

interface StopDef {
  s: number;
  id: string;
  kind: RouteStop['kind'] | 'stand';
  mode: StopMode;
}

interface Rec {
  ac: GroundAircraft;
  size: AircraftSize;
  /** The path from behind the aircraft to ahead of it. */
  trail: P2[];
  /** Nose distance along trail. */
  s: number;
  stops: StopDef[];
  goal: TaxiGoal | null;
  goalStopS: number | null;
  heldStop: StopDef | null;
  autoHeld: boolean;
  toldHold: boolean;
  giveWay: { to: number; meet: P2 | null } | null;
  headOnWith: number | null;
  towTarget: number | null;
  vacating: boolean;
  vacatedCall: boolean;
  runwayVacatedSent: boolean;
  holdCheck: { mid: P2; away: P2 } | null;
  holdingCalledS: number | null;
  speed: number;
}

interface Snap {
  rec: Rec;
  ac: GroundAircraft;
  nose: P2;
  tail: P2;
  ahead: P2[];
  dists: number[];
  speed: number;
  span: number;
  len: number;
}

interface Constraint {
  cap: number;
  reason: WaitReason | null;
  forId: number | null;
}

const dist = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.z - b.z);
const sub = (a: P2, b: P2): P2 => ({ x: a.x - b.x, z: a.z - b.z });
const dot = (a: P2, b: P2) => a.x * b.x + a.z * b.z;
const lenOf = (a: P2) => Math.hypot(a.x, a.z);
const unit = (a: P2): P2 => {
  const l = lenOf(a);
  return l ? { x: a.x / l, z: a.z / l } : { x: 0, z: 0 };
};
const headingOf = (a: P2): number => ((Math.atan2(a.x, -a.z) * 180) / Math.PI + 360) % 360;
const headingVec = (deg: number): P2 => {
  const r = (deg * Math.PI) / 180;
  return { x: Math.sin(r), z: -Math.cos(r) };
};
const angleBetween = (a: P2, b: P2): number => {
  const la = lenOf(a);
  const lb = lenOf(b);
  if (!la || !lb) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (la * lb)))) * 180) / Math.PI;
};
const nearestOnSegment = (p: P2, a: P2, b: P2): { q: P2; d: number; t: number } => {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0;
  const q = { x: a.x + ab.x * t, z: a.z + ab.z * t };
  return { q, d: dist(p, q), t };
};
const cross2 = (a: P2, b: P2) => a.x * b.z - a.z * b.x;
const crossParams = (a: P2, b: P2, c: P2, d: P2): { t: number; u: number } | null => {
  const r = sub(b, a);
  const s = sub(d, c);
  const den = cross2(r, s);
  if (Math.abs(den) < 1e-9) return null;
  const qp = sub(c, a);
  const t = cross2(qp, s) / den;
  const u = cross2(qp, r) / den;
  if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) return null;
  return { t: Math.max(0, Math.min(1, t)), u: Math.max(0, Math.min(1, u)) };
};

function polyLength(pts: readonly P2[]): number {
  let sum = 0;
  for (let i = 1; i < pts.length; i++) sum += dist(pts[i - 1]!, pts[i]!);
  return sum;
}

function trimTo(pts: P2[], s: number): P2[] {
  if (s <= 0) return [{ ...pts[0]! }];
  const out: P2[] = [{ ...pts[0]! }];
  let cum = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d = dist(a, b);
    if (cum + d > s + 1e-9) {
      const t = d ? (s - cum) / d : 0;
      out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
      return out;
    }
    out.push({ ...b });
    cum += d;
  }
  return out;
}

function aheadPoly(pts: readonly P2[], s: number): { pts: P2[]; dists: number[] } {
  const nose = pointAt(pts, s);
  const out = [nose];
  const ds = [0];
  let cum = 0;
  for (let i = 1; i < pts.length; i++) {
    cum += dist(pts[i - 1]!, pts[i]!);
    if (cum > s + 1e-6) {
      out.push(pts[i]!);
      ds.push(cum - s);
    }
  }
  return { pts: out, dists: ds };
}

function directionAt(pts: readonly P2[], s: number): P2 {
  let cum = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = dist(pts[i - 1]!, pts[i]!);
    if (cum + d >= s - 1e-6 || i === pts.length - 1) {
      return unit(sub(pts[i]!, pts[i - 1]!));
    }
    cum += d;
  }
  return { x: 0, z: 1 };
}

export class GroundSim implements GroundSimApi {
  readonly map: GroundMap;
  readonly runways: Runway[];
  private readonly recs: Rec[] = [];
  private readonly byCallsign = new Map<string, Rec>();
  private readonly byId = new Map<number, Rec>();
  private nextId = 1;
  private now = 0;
  private readonly pairClaims = new Map<string, number>();
  private readonly headOnNotified = new Set<string>();
  private readonly junctions: P2[];

  constructor(map: GroundMap, runways: Runway[]) {
    this.map = map;
    this.runways = runways;
    this.junctions = this.findJunctions();
  }

  get time(): number {
    return this.now;
  }

  get aircraft(): readonly Readonly<GroundAircraft>[] {
    return this.recs.map((r) => r.ac);
  }

  private findJunctions(): P2[] {
    const out: P2[] = [];
    const { graph } = this.map;
    for (let i = 0; i < graph.nodes.length; i++) {
      const names = new Set<string>();
      for (const e of graph.adj[i]!) {
        if (e.closed || !e.ref || e.ref === 'Q' || e.ref === 'R' || e.ref === 'J') continue;
        names.add(e.ref);
      }
      if (names.size >= 2) out.push(graph.nodes[i]!);
    }
    return out;
  }

  private addRec(spec: GroundAddSpec): Rec {
    const ac: GroundAircraft = {
      id: this.nextId++,
      callsign: spec.callsign,
      type: spec.type,
      kind: spec.kind,
      phase: 'taxi',
      comms: 'ground',
      pos: { x: 0, z: 0 },
      headingDeg: 0,
      speedKt: 0,
      stand: spec.stand ?? null,
      cleared: false,
      started: false,
      destination: spec.destination,
      goal: null,
      via: [],
      ahead: [],
      holdShort: null,
      waiting: null,
      waitingFor: null,
      stoppedAt: null,
    };
    const rec: Rec = {
      ac,
      size: sizeFor(spec.type),
      trail: [{ x: 0, z: 0 }],
      s: 0,
      stops: [],
      goal: null,
      goalStopS: null,
      heldStop: null,
      autoHeld: false,
      toldHold: false,
      giveWay: null,
      headOnWith: null,
      towTarget: null,
      vacating: false,
      vacatedCall: false,
      runwayVacatedSent: false,
      holdCheck: null,
      holdingCalledS: null,
      speed: 0,
    };
    this.recs.push(rec);
    this.byCallsign.set(ac.callsign, rec);
    this.byId.set(ac.id, rec);
    return rec;
  }

  add(spec: GroundAddSpec): GroundAircraft {
    const rec = this.addRec(spec);
    const ac = rec.ac;
    if (spec.at) {
      ac.phase = 'taxi';
      ac.comms = 'ground';
      ac.pos = { ...spec.at.pos };
      ac.headingDeg = spec.at.headingDeg;
      const behind = headingVec(spec.at.headingDeg);
      rec.trail = [
        { x: spec.at.pos.x - behind.x * rec.size.len, z: spec.at.pos.z - behind.z * rec.size.len },
        { ...spec.at.pos },
      ];
      rec.s = rec.size.len;
      this.refresh(rec);
      return ac;
    }
    if (spec.kind === 'arrival') {
      this.placeArrival(rec, spec.exit ?? 'C');
    } else {
      const stand = this.map.stands.find((s) => s.id === spec.stand && !s.unused);
      ac.phase = 'parked';
      ac.comms = 'ground';
      if (stand) {
        ac.stand = stand.id;
        ac.pos = { ...stand.stop };
        ac.headingDeg = stand.headingDeg;
        const behind = headingVec(stand.headingDeg);
        rec.trail = [
          { x: stand.stop.x - behind.x * rec.size.len, z: stand.stop.z - behind.z * rec.size.len },
          { ...stand.stop },
        ];
        rec.s = rec.size.len;
      }
    }
    this.refresh(rec);
    return ac;
  }

  private placeArrival(rec: Rec, exit: string): void {
    const ac = rec.ac;
    const hold = this.map.holds.find((h) => h.kind === 'runway' && (h.id === exit || h.taxiway === exit));
    ac.phase = 'vacating';
    ac.comms = 'ground';
    if (!hold) {
      ac.pos = { x: 0, z: 0 };
      ac.headingDeg = 0;
      rec.trail = [{ x: 0, z: 0 }];
      rec.s = 0;
      rec.vacating = true;
      return;
    }
    const mid = { x: (hold.a.x + hold.b.x) / 2, z: (hold.a.z + hold.b.z) / 2 };
    const away = this.awayFromRunway(mid);
    const start = this.exitStart(hold, mid, away, exit);
    ac.pos = start.pos;
    ac.headingDeg = headingOf(start.dir);
    rec.holdCheck = { mid, away: start.dir };
    rec.vacating = true;

    // Go along the exit taxiway to the first node where another named taxiway meets it.
    const { graph } = this.map;
    const startNode = start.head;
    const pathNodes = this.pathAlongExit(startNode, exit);
    const full: P2[] = [{ ...start.pos }, ...pathNodes.map((n) => graph.nodes[n]!)];
    let stopAt = polyLength(full) - 15;
    if (stopAt < 0) stopAt = 0;
    const ahead = trimTo(full, stopAt);
    const behind = {
      x: start.pos.x - start.dir.x * rec.size.len,
      z: start.pos.z - start.dir.z * rec.size.len,
    };
    rec.trail = [behind, ...ahead];
    rec.s = rec.size.len;
    rec.stops = [];
    rec.heldStop = null;
  }

  private awayFromRunway(mid: P2): P2 {
    let best: P2 = { x: -1, z: 0 };
    let bd = Infinity;
    for (const r of this.runways) {
      const a = { x: r.pos.x * M_PER_NM, z: -r.pos.y * M_PER_NM };
      const f = headingVec(r.heading);
      const len = r.lengthFt * 0.3048;
      const al = Math.max(0, Math.min(len, dot(sub(mid, a), f)));
      const q = { x: a.x + f.x * al, z: a.z + f.z * al };
      const d = dist(mid, q);
      if (d < bd) {
        bd = d;
        best = unit(sub(mid, q));
      }
    }
    return best;
  }

  private exitStart(hold: GroundHold, mid: P2, away: P2, exit: string): { pos: P2; dir: P2; head: number } {
    const { graph } = this.map;

    // Follow the exit taxiway in the direction it came from the runway: the straight branch is the exit.
    let approach: P2 | null = null;
    let approachDist = Infinity;
    for (let i = 0; i < graph.nodes.length; i++)
      for (const e of graph.adj[i]!) {
        if (i > e.to || e.ref !== exit || e.closed) continue;
        const a = graph.nodes[i]!;
        const b = graph.nodes[e.to]!;
        if (crossParams(a, b, hold.a, hold.b)) continue;
        const near = nearestOnSegment(mid, a, b).d;
        if (near < approachDist) {
          approachDist = near;
          approach = unit(sub(mid, { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }));
        }
      }

    let bestDir: P2 = away;
    let bestHead = -1;
    let bestScore = -Infinity;
    for (let i = 0; i < graph.nodes.length; i++)
      for (const e of graph.adj[i]!) {
        if (i > e.to) continue;
        const a = graph.nodes[i]!;
        const b = graph.nodes[e.to]!;
        const hit = crossParams(a, b, hold.a, hold.b);
        if (!hit) continue;
        let ori = unit(sub(b, a));
        let dir = ori;
        let head = e.to;
        if (dot(dir, away) < 0) {
          dir = { x: -dir.x, z: -dir.z };
          head = i;
        }
        ori = dir;
        let score = dot(ori, approach ?? away);
        if (e.ref === exit) score += 0.2;
        if (score > bestScore) {
          bestScore = score;
          bestDir = dir;
          bestHead = head;
        }
      }
    const pos = { x: mid.x + bestDir.x * 2, z: mid.z + bestDir.z * 2 };
    return { pos, dir: bestDir, head: bestHead };
  }

  private pathAlongExit(start: number, exit: string): number[] {
    if (start < 0) return [];
    const { graph } = this.map;
    const junction = (n: number) => {
      for (const e of graph.adj[n]!) {
        if (e.closed || !e.ref || e.ref === exit) continue;
        if (e.ref === 'Q' || e.ref === 'R' || e.ref === 'J') continue;
        return true;
      }
      return false;
    };
    const prev = new Map<number, number>();
    const q = [start];
    const seen = new Set<number>([start]);
    let end = -1;
    while (q.length) {
      const u = q.shift()!;
      if (junction(u)) {
        end = u;
        break;
      }
      for (const e of graph.adj[u]!) {
        if (e.closed || e.ref !== exit) continue;
        const a = graph.nodes[u]!;
        const b = graph.nodes[e.to]!;
        if (this.crossesRunway([a, b])) continue;
        if (!seen.has(e.to)) {
          seen.add(e.to);
          prev.set(e.to, u);
          q.push(e.to);
        }
      }
    }
    if (end < 0) return [start];
    const out: number[] = [];
    for (let cur = end; cur >= 0; cur = prev.get(cur) ?? -1) {
      out.push(cur);
      if (cur === start) break;
    }
    return out.reverse();
  }

  private crossesRunway(pts: P2[]): boolean {
    for (const r of this.runways) {
      const a = { x: r.pos.x * M_PER_NM, z: -r.pos.y * M_PER_NM };
      const h = (r.heading * Math.PI) / 180;
      const f = { x: Math.sin(h), z: -Math.cos(h) };
      const len = r.lengthFt * 0.3048;
      const half = (r.widthFt * 0.3048) / 2;
      for (let i = 1; i < pts.length; i++) {
        const n = Math.max(1, Math.ceil(dist(pts[i - 1]!, pts[i]!) / 5));
        for (let k = 0; k <= n; k++) {
          const p = {
            x: pts[i - 1]!.x + ((pts[i]!.x - pts[i - 1]!.x) * k) / n,
            z: pts[i - 1]!.z + ((pts[i]!.z - pts[i - 1]!.z) * k) / n,
          };
          const d = sub(p, a);
          const along = dot(d, f);
          if (along > -60 && along < len + 60 && Math.abs(cross2(d, f)) < half) return true;
        }
      }
    }
    return false;
  }

  private refresh(rec: Rec): void {
    const ac = rec.ac;
    const nose = pointAt(rec.trail, rec.s);
    const tail = pointAt(rec.trail, Math.max(0, rec.s - rec.size.len));
    ac.pos = { ...nose };
    if (dist(tail, nose) > 0.05) ac.headingDeg = headingOf(sub(nose, tail));
    else if (rec.trail.length > 1) {
      const dir = directionAt(rec.trail, rec.s);
      if (lenOf(dir) > 0.5) ac.headingDeg = headingOf(dir);
    }
    const a = aheadPoly(rec.trail, rec.s);
    ac.ahead = a.pts;
    ac.speedKt = Math.max(0, rec.speed / KT);
  }

  private standOf(id: string): GroundStand | undefined {
    return this.map.stands.find((s) => s.id === id && !s.unused);
  }

  remove(callsign: string): boolean {
    const rec = this.byCallsign.get(callsign);
    if (!rec) return false;
    this.recs.splice(this.recs.indexOf(rec), 1);
    this.byCallsign.delete(callsign);
    this.byId.delete(rec.ac.id);
    for (const other of this.recs) {
      if (other.giveWay?.to === rec.ac.id) other.giveWay = null;
      if (other.headOnWith === rec.ac.id) other.headOnWith = null;
    }
    for (const key of [...this.pairClaims.keys()])
      if (key.includes(`:${rec.ac.id}`)) this.pairClaims.delete(key);
    for (const key of [...this.headOnNotified])
      if (key.includes(`:${rec.ac.id}`)) this.headOnNotified.delete(key);
    return true;
  }

  runwayHeld(): boolean {
    for (const rec of this.recs) if (rec.holdCheck && !rec.runwayVacatedSent) return true;
    return false;
  }

  command(callsign: string, cmd: GroundCommand): GroundResult {
    const rec = this.byCallsign.get(callsign);
    if (!rec) return { ok: false, text: 'unable' };
    switch (cmd.type) {
      case 'clearance':
      case 'startup':
      case 'pushback':
        return { ok: false, text: 'unable' };
      case 'sayAgain':
        return { ok: true };
      case 'contactTower':
        if (rec.ac.kind === 'arrival') return { ok: false, text: 'unable, we are looking for our stand' };
        rec.ac.comms = 'tower';
        return { ok: true };
      case 'holdPosition':
        rec.toldHold = true;
        return { ok: true };
      case 'continueTaxi':
        this.releaseTold(rec);
        return { ok: true };
      case 'holdShort': {
        const at = this.firstOnAhead(rec, cmd.of);
        if (at === null) return { ok: false, text: `unable, ${cmd.of} is not on our route` };
        const hold = this.map.holds.find((h) => h.id === cmd.of);
        const off = hold ? 3 : 30;
        rec.stops = rec.stops.filter((s) => s.mode !== 'told');
        rec.stops.push({
          s: rec.s + Math.max(0, at - off),
          id: cmd.of,
          kind: hold ? hold.kind : 'taxiway',
          mode: 'told',
        });
        rec.stops.sort((a, b) => a.s - b.s);
        rec.ac.holdShort = cmd.of;
        return { ok: true };
      }
      case 'giveWay': {
        const target = this.byCallsign.get(cmd.to);
        if (!target) return { ok: false, text: 'unable' };
        const meet = this.meetingPoint(rec, target);
        rec.giveWay = { to: target.ac.id, meet };
        return { ok: true };
      }
      case 'towBack':
        return this.towBack(rec);
      case 'taxi':
        return this.taxiCommand(rec, cmd.to, cmd.via, cmd.holdShort);
    }
  }

  private releaseTold(rec: Rec): void {
    rec.toldHold = false;
    rec.giveWay = null;
    if (rec.heldStop?.mode === 'told') {
      rec.stops = rec.stops.filter((s) => s !== rec.heldStop);
      rec.heldStop = null;
    } else {
      rec.stops = rec.stops.filter((s) => s.mode !== 'told');
    }
    rec.ac.holdShort = null;
  }

  private firstOnAhead(rec: Rec, of: string): number | null {
    const a = aheadPoly(rec.trail, rec.s);
    const hold = this.map.holds.find((h) => h.id === of);
    let best: number | null = null;
    if (hold) {
      for (let i = 1; i < a.pts.length; i++) {
        const hit = crossParams(a.pts[i - 1]!, a.pts[i]!, hold.a, hold.b);
        if (hit) {
          const s = a.dists[i - 1]! + hit.t * (a.dists[i]! - a.dists[i - 1]!);
          if (best === null || s < best) best = s;
        }
      }
      return best;
    }
    const named: { a: P2; b: P2 }[] = [];
    const { graph } = this.map;
    for (let i = 0; i < graph.nodes.length; i++)
      for (const e of graph.adj[i]!) {
        if (i < e.to && e.ref === of && !e.closed) named.push({ a: graph.nodes[i]!, b: graph.nodes[e.to]! });
      }
    for (let i = 1; i < a.pts.length; i++) {
      for (const edge of named) {
        const hit = crossParams(a.pts[i - 1]!, a.pts[i]!, edge.a, edge.b);
        if (hit) {
          const s = a.dists[i - 1]! + hit.t * (a.dists[i]! - a.dists[i - 1]!);
          if (best === null || s < best) best = s;
        }
      }
    }
    return best;
  }

  private meetingPoint(a: Rec, b: Rec): P2 | null {
    const pa = aheadPoly(a.trail, a.s);
    const pb = aheadPoly(b.trail, b.s);
    let best: { p: P2; sum: number } | null = null;
    for (let i = 1; i < pa.pts.length; i++)
      for (let j = 1; j < pb.pts.length; j++) {
        const hit = crossParams(pa.pts[i - 1]!, pa.pts[i]!, pb.pts[j - 1]!, pb.pts[j]!);
        if (!hit) continue;
        const da = pa.dists[i - 1]! + hit.t * (pa.dists[i]! - pa.dists[i - 1]!);
        const db = pb.dists[j - 1]! + hit.u * (pb.dists[j]! - pb.dists[j - 1]!);
        if (best === null || da + db < best.sum)
          best = {
            p: {
              x: pa.pts[i - 1]!.x + (pa.pts[i]!.x - pa.pts[i - 1]!.x) * hit.t,
              z: pa.pts[i - 1]!.z + (pa.pts[i]!.z - pa.pts[i - 1]!.z) * hit.t,
            },
            sum: da + db,
          };
      }
    return best?.p ?? null;
  }

  private nearestGraphPoint(p: P2, stand: GroundStand): { q: P2; dir: P2 } | null {
    const { graph } = this.map;
    const own = stand.pts.map((pt) => pt);
    let best: { q: P2; dir: P2 } | null = null;
    let bd = 120;
    for (let i = 0; i < graph.nodes.length; i++)
      for (const e of graph.adj[i]!) {
        if (i > e.to) continue;
        const a = graph.nodes[i]!;
        const b = graph.nodes[e.to]!;
        if (own.some((q) => dist(q, a) < 1) && own.some((q) => dist(q, b) < 1)) continue;
        const near = nearestOnSegment(p, a, b);
        if (near.d < bd && near.d > 1.5) {
          bd = near.d;
          best = { q: near.q, dir: unit(sub(b, a)) };
        }
      }
    return best;
  }

  private taxiCommand(rec: Rec, to: TaxiGoal, via: string[], holdShort?: string): GroundResult {
    const ac = rec.ac;
    if (ac.phase === 'parked' && ac.kind === 'departure') {
      const stand = this.standOf(ac.stand ?? '');
      if (stand && stand.pushback && stand.out.length === 0) {
        return { ok: false, text: 'unable, we need pushback' };
      }
    }
    if (to.kind === 'stand') {
      const stand = this.standOf(to.id);
      if (!stand) return { ok: false, text: `unable, there is no stand ${to.id}` };
      const taken = this.recs.some((r) => r !== rec && r.ac.stand === to.id);
      if (taken) return { ok: false, text: `unable, stand ${to.id} is occupied` };
      if (rec.size.span > stand.maxSpan)
        return { ok: false, text: `unable, stand ${to.id} is too small for us` };
    }

    let route: ReturnType<typeof taxiRoute> | null = null;
    let prefix: P2[] = [];
    let prefixLen = 0;
    let standOrigin: GroundStand | null = null;
    if (ac.phase === 'parked' && ac.kind === 'departure') {
      standOrigin = this.standOf(ac.stand ?? '') ?? null;
      if (standOrigin?.out.length) {
        prefix = standOrigin.out.map((p) => ({ ...p }));
        const outEnd = prefix[prefix.length - 1]!;
        const before = prefix[prefix.length - 2]!;
        route = taxiRoute(
          this.map,
          { pos: outEnd, headingDeg: headingOf(sub(outEnd, before)) },
          { to, via, holdShort },
          this.runways,
        );
        if (!route.ok && (route.text.includes('behind us') || route.text.includes('no way there'))) {
          const q = this.nearestGraphPoint(outEnd, standOrigin);
          if (q) {
            const h = headingOf(q.dir);
            for (const cand of [h, (h + 180) % 360]) {
              const r2 = taxiRoute(
                this.map,
                { pos: q.q, headingDeg: cand },
                { to, via, holdShort },
                this.runways,
              );
              if (r2.ok) {
                route = r2;
                prefix = [...prefix, q.q];
                break;
              }
            }
          }
        }
        prefixLen = polyLength(prefix);
      } else if (standOrigin) {
        route = taxiRoute(
          this.map,
          { pos: ac.pos, headingDeg: (standOrigin.headingDeg + 180) % 360 },
          { to, via, holdShort },
          this.runways,
        );
      }
    }
    if (!route) {
      route = taxiRoute(
        this.map,
        { pos: ac.pos, headingDeg: ac.headingDeg },
        { to, via, holdShort },
        this.runways,
      );
    }
    if (!route.ok) return { ok: false, text: route.text };

    const oldTrail = trimTo(rec.trail, rec.s);
    const oldLen = polyLength(oldTrail);
    const newPoints = route.points.slice(1).map((p) => ({ ...p }));
    let full: P2[];
    let base: number;
    if (prefix.length) {
      full = [...oldTrail, ...prefix.slice(1).map((p) => ({ ...p })), ...newPoints];
      base = oldLen + prefixLen;
    } else {
      full = [...oldTrail, ...newPoints];
      base = oldLen;
    }
    rec.trail = full;
    rec.s = oldLen;
    rec.goal = to;
    rec.goalStopS = base + (routeLength(route.points) - (to.kind === 'hold' ? 3 : 0));
    const stops: StopDef[] = route.stops.map((st) => ({
      s: base + st.s,
      id: st.id,
      kind: st.kind,
      mode:
        st.kind === 'runway'
          ? 'runway'
          : holdShort === st.id && !(to.kind === 'hold' && to.id === st.id)
            ? 'told'
            : 'clearance',
    }));
    if (to.kind === 'stand') {
      stops.push({
        s: base + routeLength(route.points),
        id: to.id,
        kind: 'stand',
        mode: 'stand',
      });
      ac.stand = to.id;
    } else {
      ac.stand = null;
    }
    stops.sort((a, b) => a.s - b.s);
    rec.stops = stops;
    rec.heldStop = null;
    rec.autoHeld = false;
    rec.toldHold = false;
    rec.giveWay = null;
    rec.headOnWith = null;
    rec.vacating = false;
    rec.towTarget = null;
    rec.holdingCalledS = null;
    ac.goal = to;
    ac.via = [...via];
    ac.holdShort = holdShort ?? null;
    ac.phase = 'taxi';
    if (ac.kind === 'departure') ac.cleared = true;
    if (standOrigin) ac.stand = null;
    this.clearPairs(ac.id);
    return { ok: true };
  }

  private clearPairs(id: number): void {
    for (const key of [...this.pairClaims.keys()])
      if (key.startsWith(`${id}:`) || key.endsWith(`:${id}`)) this.pairClaims.delete(key);
    for (const r of this.recs) if (r.headOnWith === id) r.headOnWith = null;
  }

  private towBack(rec: Rec): GroundResult {
    const ac = rec.ac;
    if (ac.phase === 'parked' || rec.speed > 0.01) return { ok: false, text: 'unable' };
    let junctionS: number | null = null;
    let cum = 0;
    for (let i = 1; i < rec.trail.length; i++) {
      cum += dist(rec.trail[i - 1]!, rec.trail[i]!);
      if (cum > rec.s - 0.5) break;
      if (this.junctions.some((j) => dist(j, rec.trail[i]!) < 1.0)) junctionS = cum;
    }
    rec.towTarget = junctionS !== null ? Math.max(0, junctionS - 20) : Math.max(0, rec.s - 150);
    rec.heldStop = null;
    rec.autoHeld = false;
    rec.toldHold = false;
    rec.giveWay = null;
    rec.goal = null;
    rec.goalStopS = null;
    rec.stops = [];
    rec.vacating = false;
    ac.goal = null;
    ac.holdShort = null;
    ac.waiting = null;
    ac.waitingFor = null;
    ac.phase = 'tow';
    ac.speedKt = 0;
    this.clearPairs(ac.id);
    return { ok: true };
  }

  private snapshot(rec: Rec): Snap {
    const nose = pointAt(rec.trail, rec.s);
    const tail = pointAt(rec.trail, Math.max(0, rec.s - rec.size.len));
    const a = aheadPoly(rec.trail, rec.s);
    return {
      rec,
      ac: rec.ac,
      nose,
      tail,
      ahead: a.pts,
      dists: a.dists,
      speed: rec.speed,
      span: rec.size.span,
      len: rec.size.len,
    };
  }

  private stopperStop(rec: Rec): StopDef | null {
    for (const st of rec.stops) if (st.s >= rec.s - 0.01 && st.s > rec.s - 0.5) return st;
    return null;
  }

  private nextStop(rec: Rec): StopDef | null {
    for (const st of rec.stops) if (st.s > rec.s + 0.02) return st;
    return null;
  }

  private stoppingDistance(v: number): number {
    return (v * v) / (2 * BRAKE);
  }

  private bendWithin(rec: Rec, range: number): boolean {
    const { trail, s } = rec;
    let cum = 0;
    for (let i = 1; i < trail.length - 1; i++) {
      const a = trail[i - 1]!;
      const b = trail[i]!;
      cum += dist(a, b);
      if (cum <= s + 0.05) continue;
      if (cum - s > range) break;
      const c = trail[i + 1]!;
      const v1 = sub(b, a);
      const v2 = sub(c, b);
      if (angleBetween(v1, v2) > 25) return true;
    }
    return false;
  }

  private firstNearBody(snapA: Snap, snapB: Snap, tol: number, maxDist: number): number | null {
    const pts = snapA.ahead;
    const ds = snapA.dists;
    const bodyA = snapB.tail;
    const bodyB = snapB.nose;
    const bodyDir = unit(sub(bodyB, bodyA));
    if (!lenOf(bodyDir)) return null;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const d = dist(a, b);
      const alongDir = unit(sub(b, a));
      // Crossing traffic is handled by the claims below, not by following.
      if (angleBetween(alongDir, bodyDir) > 50) continue;
      const steps = Math.max(1, Math.ceil(d / 2));
      for (let k = 0; k < steps; k++) {
        const t = k / steps;
        const p = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
        const along = ds[i - 1]! + d * t;
        if (along > maxDist) return null;
        if (along < 2) continue;
        const near = nearestOnSegment(p, bodyA, bodyB);
        if (near.d >= tol) continue;
        if (dot(sub(near.q, snapA.nose), alongDir) <= 0) continue;
        return along;
      }
    }
    return null;
  }

  private headOnMeet(a: Snap, b: Snap, near = 260): { da: number; db: number } | null {
    if (a.ahead.length < 2 || b.ahead.length < 2) return null;
    if (dist(a.nose, b.nose) > near * 2) return null;
    let best: { da: number; db: number; sum: number } | null = null;
    for (let i = 1; i < a.ahead.length; i++) {
      const a1 = a.ahead[i - 1]!;
      const a2 = a.ahead[i]!;
      const ad = dist(a1, a2);
      if (a.dists[i - 1]! > near) break;
      const steps = Math.max(1, Math.ceil(ad / 2));
      const va = unit(sub(a2, a1));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const p = { x: a1.x + (a2.x - a1.x) * t, z: a1.z + (a2.z - a1.z) * t };
        const da = a.dists[i - 1]! + ad * t;
        if (da > near) break;
        for (let j = 1; j < b.ahead.length; j++) {
          const b1 = b.ahead[j - 1]!;
          const b2 = b.ahead[j]!;
          if (b.dists[j - 1]! > near) break;
          const nearSeg = nearestOnSegment(p, b1, b2);
          if (nearSeg.d > 5) continue;
          const vb = unit(sub(b2, b1));
          if (dot(va, vb) > -0.5) continue;
          const db = b.dists[j - 1]! + dist(b1, b2) * nearSeg.t;
          if (da < 2 || db < 2) continue;
          const sum = da + db;
          if (!best || sum < best.sum) best = { da, db, sum };
        }
      }
    }
    return best;
  }

  private crossingMeet(
    a: Snap,
    b: Snap,
    claimA: number,
    claimB: number,
  ): { da: number; db: number; p: P2 } | null {
    let best: { da: number; db: number; p: P2; sum: number } | null = null;
    for (let i = 1; i < a.ahead.length; i++) {
      const a1 = a.ahead[i - 1]!;
      const a2 = a.ahead[i]!;
      if (a.dists[i - 1]! > claimA) break;
      for (let j = 1; j < b.ahead.length; j++) {
        const b1 = b.ahead[j - 1]!;
        const b2 = b.ahead[j]!;
        if (b.dists[j - 1]! > claimB) break;
        const hit = crossParams(a1, a2, b1, b2);
        if (!hit) continue;
        const da = a.dists[i - 1]! + hit.t * (a.dists[i]! - a.dists[i - 1]!);
        const db = b.dists[j - 1]! + hit.u * (b.dists[j]! - b.dists[j - 1]!);
        if (da > claimA || db > claimB) continue;
        const p = { x: a1.x + (a2.x - a1.x) * hit.t, z: a1.z + (a2.z - a1.z) * hit.t };
        if (!best || da + db < best.sum) best = { da, db, p, sum: da + db };
      }
    }
    return best;
  }

  private pairKey(a: number, b: number): string {
    return a < b ? `${a}:${b}` : `${b}:${a}`;
  }

  private applyCap(c: Constraint, cap: number, reason: WaitReason, forId: number | null): void {
    const newCap = Math.max(0, cap);
    const prio: Record<WaitReason, number> = {
      headOn: 6,
      told: 5,
      runwayHold: 4,
      giveWay: 3,
      traffic: 2,
      clearance: 1,
    };
    if (
      newCap < c.cap - 1e-6 ||
      (Math.abs(newCap - c.cap) <= 1e-6 && c.reason && prio[reason] > prio[c.reason])
    ) {
      c.cap = newCap;
      c.reason = reason;
      c.forId = forId;
    }
  }

  step(): GroundEvent[] {
    this.now += DT;
    const events: GroundEvent[] = [];
    const snapped = this.recs.map((r) => this.snapshot(r));
    const byId = new Map(snapped.map((s) => [s.ac.id, s]));
    const cons = new Map<number, Constraint>();
    for (const s of snapped) cons.set(s.ac.id, { cap: Infinity, reason: null, forId: null });

    // Stops and held positions first.
    for (const s of snapped) {
      const rec = s.rec;
      const c = cons.get(s.ac.id)!;
      if (rec.ac.phase === 'parked') {
        c.cap = 0;
        continue;
      }
      if (rec.ac.phase === 'tow') continue;
      if (rec.heldStop) {
        c.cap = 0;
        c.reason =
          rec.heldStop.mode === 'runway' ? 'runwayHold' : rec.heldStop.mode === 'told' ? 'told' : 'clearance';
        continue;
      }
      if (rec.autoHeld) {
        c.cap = 0;
        c.reason = 'clearance';
        continue;
      }
      if (rec.toldHold) {
        c.cap = 0;
        c.reason = 'told';
        continue;
      }
      const ns = this.nextStop(rec);
      const trailEnd = polyLength(rec.trail) - rec.s;
      let stopCap = Math.max(0, trailEnd);
      if (ns) stopCap = Math.min(stopCap, Math.max(0, ns.s - rec.s));
      c.cap = stopCap;
    }

    // Head-on pairs.
    const headPairs = new Set<string>();
    for (let i = 0; i < snapped.length; i++)
      for (let j = i + 1; j < snapped.length; j++) {
        const a = snapped[i]!;
        const b = snapped[j]!;
        if (a.ac.phase === 'parked' || b.ac.phase === 'parked') continue;
        if (a.ac.phase === 'tow' || b.ac.phase === 'tow') continue;
        if (a.ahead.length < 2 || b.ahead.length < 2) continue;
        const meet = this.headOnMeet(a, b);
        const key = this.pairKey(a.ac.id, b.ac.id);
        if (!meet) continue;
        a.rec.headOnWith = b.ac.id;
        b.rec.headOnWith = a.ac.id;
        headPairs.add(key);
        const total = meet.da + meet.db;
        const capA = Math.max(0, meet.da - (40 * meet.da) / Math.max(1e-6, total));
        const capB = Math.max(0, meet.db - (40 * meet.db) / Math.max(1e-6, total));
        this.applyCap(cons.get(a.ac.id)!, capA, 'headOn', b.ac.id);
        this.applyCap(cons.get(b.ac.id)!, capB, 'headOn', a.ac.id);
        if (!this.headOnNotified.has(key)) {
          this.headOnNotified.add(key);
          const [first, second] = a.ac.id < b.ac.id ? [a.ac, b.ac] : [b.ac, a.ac];
          events.push({ type: 'headOn', a: first, b: second });
        }
      }
    for (const rec of this.recs) {
      if (rec.headOnWith !== null && !headPairs.has(this.pairKey(rec.ac.id, rec.headOnWith)))
        rec.headOnWith = null;
    }
    for (const key of [...this.headOnNotified]) {
      if (!headPairs.has(key)) this.headOnNotified.delete(key);
    }

    // Following: keep 25 m behind the body of anyone ahead, unless the two are head-on.
    for (const a of snapped) {
      if (a.ac.phase === 'parked' || a.ac.phase === 'tow' || a.ahead.length < 2) continue;
      const c = cons.get(a.ac.id)!;
      const look = this.stoppingDistance(a.speed) + 25 + a.len + 10;
      for (const b of snapped) {
        if (b.ac.id === a.ac.id || b.ac.phase === 'parked') continue;
        if (a.rec.headOnWith === b.ac.id) continue;
        if (b.rec.giveWay?.to === a.ac.id) continue;
        const tol = (a.span + b.span) / 2 + 3;
        const d = this.firstNearBody(a, b, tol, look);
        if (d !== null) this.applyCap(c, d - 25, 'traffic', b.ac.id);
      }
    }

    // Crossing or joining ways: claims, one goes first (earlier time, then lower id).
    const usedPairs = new Set<string>();
    for (let i = 0; i < snapped.length; i++)
      for (let j = i + 1; j < snapped.length; j++) {
        const a = snapped[i]!;
        const b = snapped[j]!;
        if (a.ac.phase === 'parked' || b.ac.phase === 'parked') continue;
        if (a.ac.phase === 'tow' || b.ac.phase === 'tow') continue;
        if (a.rec.headOnWith === b.ac.id) continue;
        if (a.ahead.length < 2 || b.ahead.length < 2) continue;
        const claimA = this.stoppingDistance(a.speed) + 25 + a.len;
        const claimB = this.stoppingDistance(b.speed) + 25 + b.len;
        const meet = this.crossingMeet(a, b, claimA, claimB);
        if (!meet) continue;
        usedPairs.add(this.pairKey(a.ac.id, b.ac.id));
        const key = this.pairKey(a.ac.id, b.ac.id);
        let winner = this.pairClaims.get(key);
        if (a.rec.giveWay?.to === b.ac.id) winner = b.ac.id;
        else if (b.rec.giveWay?.to === a.ac.id) winner = a.ac.id;
        if (winner === undefined) {
          const tA = meet.da / Math.max(a.speed, 0.5) + (a.speed < 0.1 ? 1e6 : 0);
          const tB = meet.db / Math.max(b.speed, 0.5) + (b.speed < 0.1 ? 1e6 : 0);
          winner = tA < tB - 1e-6 ? a.ac.id : tB < tA - 1e-6 ? b.ac.id : Math.min(a.ac.id, b.ac.id);
          this.pairClaims.set(key, winner);
        }
        if (winner !== a.ac.id && winner !== b.ac.id) {
          const tA = meet.da / Math.max(a.speed, 0.5) + (a.speed < 0.1 ? 1e6 : 0);
          const tB = meet.db / Math.max(b.speed, 0.5) + (b.speed < 0.1 ? 1e6 : 0);
          winner = tA < tB - 1e-6 ? a.ac.id : tB < tA - 1e-6 ? b.ac.id : Math.min(a.ac.id, b.ac.id);
          this.pairClaims.set(key, winner);
        }
        const margin = (a.span + b.span) / 2 + 5;
        if (winner === a.ac.id) this.applyCap(cons.get(b.ac.id)!, meet.db - margin, 'traffic', a.ac.id);
        else this.applyCap(cons.get(a.ac.id)!, meet.da - margin, 'traffic', b.ac.id);
      }
    for (const key of [...this.pairClaims.keys()]) {
      const [x, y] = key.split(':').map(Number) as [number, number];
      const a = byId.get(x);
      const b = byId.get(y);
      if (!a || !b || a.rec.headOnWith === y || b.rec.headOnWith === x || !usedPairs.has(key))
        this.pairClaims.delete(key);
    }

    // Give way.
    for (const s of snapped) {
      const rec = s.rec;
      if (!rec.giveWay) continue;
      const target = byId.get(rec.giveWay.to);
      const c = cons.get(rec.ac.id)!;
      if (!target || target.ac.phase === 'parked' || !this.targetComesTo(target, rec.giveWay.meet)) {
        rec.giveWay = null;
        continue;
      }
      if (!rec.giveWay.meet) {
        this.applyCap(c, 0, 'giveWay', target.ac.id);
        continue;
      }
      const at = this.distanceToPoint(s, rec.giveWay.meet);
      if (at === null) {
        this.applyCap(c, 0, 'giveWay', target.ac.id);
        continue;
      }
      this.applyCap(c, at - 40, 'giveWay', target.ac.id);
    }

    // Move.
    for (const s of snapped) {
      const rec = s.rec;
      const ac = rec.ac;
      const c = cons.get(ac.id)!;
      if (ac.phase === 'parked') {
        rec.speed = 0;
        continue;
      }
      if (ac.phase === 'tow') {
        this.moveTow(rec, cons, snapped, events);
        continue;
      }
      let cap = Number.isFinite(c.cap) ? Math.max(0, c.cap) : Infinity;
      const ns = this.nextStop(rec);
      if (rec.heldStop || rec.autoHeld || rec.toldHold) cap = 0;
      const vT =
        rec.goal?.kind === 'stand' && rec.goalStopS !== null ? Math.max(0, rec.goalStopS - rec.s) : Infinity;
      let targetKt = 20;
      if (this.bendWithin(rec, 60)) targetKt = 10;
      if (vT <= 60) targetKt = Math.min(targetKt, 6);
      let targetV = targetKt * KT;
      if (Number.isFinite(cap)) targetV = Math.min(targetV, Math.sqrt(2 * BRAKE * Math.max(0, cap - 0.02)));
      let v = rec.speed;
      if (v < targetV) v = Math.min(targetV, v + ACCEL * DT);
      else v = Math.max(targetV, v - BRAKE * DT);
      if (cap <= 1e-4) v = 0;
      let move = Math.min(v * DT, cap);
      if (!Number.isFinite(cap)) move = v * DT;
      if (move < 0) move = 0;
      rec.s += move;
      rec.speed = move <= 1e-6 && cap <= 1e-4 ? 0 : v;
      if (move < v * DT - 1e-9 && cap < 0.05) rec.speed = 0;
      if (ns && rec.s > ns.s) rec.s = ns.s;
      this.refresh(rec);
      this.noteWait(rec, c, move);
    }

    // Stops reached.
    for (const s of snapped) {
      const rec = s.rec;
      const ac = rec.ac;
      if (ac.phase === 'parked' || ac.phase === 'tow') continue;
      if (rec.heldStop || rec.autoHeld) continue;
      const reach = this.stopperStop(rec);
      if (!reach || rec.s < reach.s - STOP_EPS) continue;
      rec.s = Math.max(rec.s, Math.min(reach.s, rec.s + 0.02));
      if (reach.kind === 'stand') {
        ac.phase = 'parked';
        ac.stand = reach.id;
        ac.waiting = null;
        ac.waitingFor = null;
        ac.stoppedAt = null;
        ac.ahead = [];
        rec.speed = 0;
        rec.stops = [];
        rec.goal = null;
        rec.goalStopS = null;
        rec.heldStop = null;
        events.push({ type: 'parked', ac });
        continue;
      }
      if (reach.mode === 'runway') {
        rec.heldStop = reach;
        ac.waiting = 'runwayHold';
        ac.waitingFor = null;
        if (rec.holdingCalledS !== reach.s) {
          rec.holdingCalledS = reach.s;
          events.push({ type: 'call', ac, what: 'holding' });
        }
      } else if (reach.mode === 'told') {
        rec.heldStop = reach;
        ac.waiting = 'told';
        ac.waitingFor = null;
        ac.holdShort = reach.id;
      } else {
        rec.heldStop = reach;
        ac.waiting = 'clearance';
        ac.waitingFor = null;
      }
      rec.speed = 0;
      this.refresh(rec);
    }

    // Vacating arrivals that reached their automatic stop.
    for (const s of snapped) {
      const rec = s.rec;
      if (!rec.vacating || rec.vacatedCall) continue;
      const end = polyLength(rec.trail);
      if (rec.s >= end - 0.05) {
        rec.vacatedCall = true;
        rec.autoHeld = true;
        rec.speed = 0;
        rec.ac.waiting = 'clearance';
        events.push({ type: 'call', ac: rec.ac, what: 'vacated' });
      }
    }

    // Whole body past the runway hold.
    for (const s of snapped) {
      const rec = s.rec;
      if (!rec.holdCheck || rec.runwayVacatedSent) continue;
      const tail = pointAt(rec.trail, Math.max(0, rec.s - rec.size.len));
      if (dot(sub(tail, rec.holdCheck.mid), rec.holdCheck.away) > 0) {
        rec.runwayVacatedSent = true;
        events.push({ type: 'runwayVacated', ac: rec.ac });
      }
    }

    // Update stoppedAt from the final state.
    for (const rec of this.recs) {
      const ac = rec.ac;
      const hasWay = ac.phase === 'taxi' || ac.phase === 'vacating' ? ac.ahead.length > 0 : false;
      if (hasWay && ac.speedKt < 0.05 && ac.waiting !== null) {
        if (ac.stoppedAt === null) ac.stoppedAt = this.now;
      } else if (ac.speedKt >= 0.05 || !hasWay) ac.stoppedAt = null;
    }
    return events;
  }

  private moveTow(rec: Rec, cons: Map<number, Constraint>, snapped: Snap[], events: GroundEvent[]): void {
    const ac = rec.ac;
    if (rec.towTarget === null) rec.towTarget = Math.max(0, rec.s - 150);
    let cap = Math.max(0, rec.s - rec.towTarget);
    // Stop 25 m from another aircraft behind.
    for (const s of snapped) {
      if (s.ac.id === ac.id || s.ac.phase === 'parked') continue;
      if (dist(pointAt(rec.trail, rec.s), s.nose) > rec.size.len + 150) continue;
      const at = this.nearestBehind(rec, s);
      if (at !== null) cap = Math.min(cap, Math.max(0, rec.s - at - 25));
    }
    const speed = 3 * KT;
    const move = Math.min(speed * DT, cap);
    rec.s = Math.max(0, rec.s - move);
    rec.speed = move > 1e-6 ? speed : 0;
    this.refresh(rec);
    ac.ahead = [];
    ac.speedKt = rec.speed / KT;
    if (rec.s <= rec.towTarget + 0.01 || cap <= 1e-4) {
      ac.phase = 'taxi';
      rec.towTarget = null;
      rec.speed = 0;
      ac.waiting = 'clearance';
      ac.waitingFor = null;
      ac.goal = null;
      ac.stoppedAt = this.now;
    }
    void cons;
    void events;
  }

  private nearestBehind(rec: Rec, other: Snap): number | null {
    let best: number | null = null;
    let cum = 0;
    for (let i = 1; i < rec.trail.length && cum <= rec.s; i++) {
      const a = rec.trail[i - 1]!;
      const b = rec.trail[i]!;
      const d = dist(a, b);
      const steps = Math.max(1, Math.ceil(d / 2));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const p = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
        const s = cum + d * t;
        if (s > rec.s) continue;
        if (
          Math.min(dist(p, other.nose), dist(p, other.tail), nearestOnSegment(p, other.tail, other.nose).d) <
          5
        ) {
          if (best === null || s > best) best = s;
        }
      }
      cum += d;
    }
    return best;
  }

  private distanceToPoint(snap: Snap, p: P2): number | null {
    let best: number | null = null;
    for (let i = 1; i < snap.ahead.length; i++) {
      const near = nearestOnSegment(p, snap.ahead[i - 1]!, snap.ahead[i]!);
      if (near.d < 8) {
        const d = snap.dists[i - 1]! + dist(snap.ahead[i - 1]!, snap.ahead[i]!) * near.t;
        if (best === null || d < best) best = d;
      }
    }
    return best;
  }

  private targetComesTo(target: Snap, meet: P2 | null): boolean {
    if (!meet) {
      // "They don't meet" means keep waiting until the other is gone from our way, which can
      // only be resolved by a new route or a new give-way instruction.
      return false;
    }
    const inBody = nearestOnSegment(meet, target.tail, target.nose).d < 8;
    const inAhead = this.distanceToPoint(target, meet) !== null;
    return inBody || inAhead;
  }

  private noteWait(rec: Rec, c: Constraint, move: number): void {
    const ac = rec.ac;
    if (rec.ac.phase === 'parked') return;
    if (move > 1e-4) {
      ac.waiting = null;
      ac.waitingFor = null;
      return;
    }
    if (rec.heldStop) return;
    if (rec.autoHeld) return;
    if (c.reason) {
      ac.waiting = c.reason;
      ac.waitingFor = c.forId !== null ? (this.byId.get(c.forId)?.ac.callsign ?? null) : null;
    } else if (rec.stops.length === 0 && ac.goal === null) {
      ac.waiting = 'clearance';
      ac.waitingFor = null;
    } else if (ac.speedKt < 0.05) {
      ac.waiting = 'clearance';
      ac.waitingFor = null;
    }
  }
}
