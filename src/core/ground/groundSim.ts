/**
 * Kathmandu Ground simulation: deterministic 0.5 s ticks, routes, stops, traffic claims and commands.
 * No DOM, no clocks, no randomness.
 */
import type { Runway } from '../airport/types';
import { sizeFor, type AircraftSize } from '../aircraft/size';
import { M_PER_NM, type P2 } from './graph';
import type { GroundHold, GroundMap, GroundStand } from './map';
import { pushbackPath } from './runwayPaths';
import { pointAt, routeLength, taxiRoute, type RouteStop } from './taxiRoute';
import type {
  Facing,
  GroundAircraft,
  GroundCommand,
  GroundEvent,
  GroundPhase,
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
  /** Departure: when it calls for clearance (sim seconds). Before that it is not on frequency. */
  readyAt?: number;
}

/** A scripted movement along the trail, used by the world for runway work (rollout, line-up, take-off). */
export interface GroundDrive {
  kind: 'rollout' | 'lineup' | 'takeoff';
  /** Signed acceleration in m/s^2 (rollout brakes, takeoff accelerates). */
  a: number;
  /** Speed cap in m/s (line-up only). */
  vmax?: number;
  /** Line-up: trail distance where the aircraft is lined up. */
  endS?: number;
  /** Line-up: when the take-off roll may start. */
  waitUntil?: number;
  /** Line-up: acceleration for the roll, m/s^2. */
  rollA?: number;
  /** Take-off: rotation speed in knots. */
  rotateKt?: number;
  /** Rollout: trail distance of the hold line; past it the aircraft is 'vacating' on ground freq. */
  holdS?: number;
  /** Rollout: never slower than this (m/s) until the hold line. */
  vmin?: number;
  /** Rollout: cruising speed held after the first braking (m/s). */
  coast?: number;
  /** Rollout: trail distance where the aircraft must be down to `vmin` (the turn-off). */
  slowS?: number;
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
  giveWay: { to: number; meet: P2 | null; waitClear?: boolean } | null;
  headOnWith: number | null;
  towTarget: number | null;
  vacating: boolean;
  vacatedCall: boolean;
  runwayVacatedSent: boolean;
  holdCheck: { mid: P2; away: P2 } | null;
  holdingCalledS: number | null;
  speed: number;
  /** Departure start-up schedule; -1 = no calls. */
  readyAt: number;
  clearanceCalled: boolean;
  startupCallAt: number | null;
  engineCallAt: number | null;
  /** Pushback done: tug away at this time. */
  tugUntil: number | null;
  /** A taxi clearance received while the aircraft could not take it yet. */
  queuedTaxi: { to: TaxiGoal; via: string[]; holdShort?: string } | null;
  /** Pushing back: `s` measures the tail along the trail and the body faces backwards along it. */
  backing: boolean;
  /** Pushback: under way, so its whole path is its own. */
  pushing: boolean;
  /** Contact Tower accepted early: switch to tower when the runway hold is reached. */
  contactTowerOnHold: boolean;
  drive: GroundDrive | null;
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
  private readonly dead: Rec[] = [];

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
      readyAt: -1,
      clearanceCalled: false,
      startupCallAt: null,
      engineCallAt: null,
      tugUntil: null,
      queuedTaxi: null,
      backing: false,
      pushing: false,
      contactTowerOnHold: false,
      drive: null,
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
      const back = Math.max(rec.size.len, 150);
      rec.trail = [
        { x: spec.at.pos.x - behind.x * back, z: spec.at.pos.z - behind.z * back },
        { ...spec.at.pos },
      ];
      rec.s = back;
      this.refresh(rec);
      return ac;
    }
    if (spec.kind === 'arrival') {
      this.placeArrival(rec, spec.exit ?? 'C');
    } else {
      const stand = this.map.stands.find((s) => s.id === spec.stand && !s.unused);
      ac.phase = 'parked';
      ac.comms = 'ground';
      rec.readyAt = spec.readyAt ?? -1;
      if (rec.readyAt > this.now) ac.comms = 'none';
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

    const heading = headingOf(start.dir);
    let path: P2[] | null = null;
    if (ac.stand) {
      const r = taxiRoute(
        this.map,
        { pos: start.pos, headingDeg: heading },
        { to: { kind: 'stand', id: ac.stand }, via: [] },
        this.runways,
      );
      if (r.ok) path = r.points;
    }
    if (!path) {
      const nodes = this.exitNorthBranch(start.head, exit, hold);
      path = [{ ...start.pos }, ...nodes.map((n) => this.map.graph.nodes[n]!)];
    }
    const ahead = this.trimBeforeNamed(path, exit, 25);
    const behind = {
      x: start.pos.x - start.dir.x * rec.size.len,
      z: start.pos.z - start.dir.z * rec.size.len,
    };
    rec.trail = [behind, ...ahead];
    rec.s = rec.size.len;
    rec.stops = [];
    rec.heldStop = null;
  }

  private distanceToOtherNamed(p: P2, exit: string): number {
    const { graph } = this.map;
    let best = Infinity;
    for (let i = 0; i < graph.nodes.length; i++)
      for (const e of graph.adj[i]!) {
        if (i > e.to || e.closed || !e.ref || e.ref === exit) continue;
        if (e.ref === 'Q' || e.ref === 'R' || e.ref === 'J') continue;
        const d = nearestOnSegment(p, graph.nodes[i]!, graph.nodes[e.to]!).d;
        if (d < best) best = d;
      }
    return best;
  }

  private trimBeforeNamed(path: P2[], exit: string, gap: number): P2[] {
    if (path.length < 2) return path;
    let travelled = 0;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!;
      const b = path[i]!;
      const d = dist(a, b);
      const steps = Math.max(1, Math.ceil(d / 0.1));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const p = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
        if (this.distanceToOtherNamed(p, exit) <= gap + 1e-6) {
          return trimTo(path, travelled + d * t);
        }
      }
      travelled += d;
    }
    return path;
  }

  private exitNorthBranch(startNode: number, exit: string, hold: GroundHold): number[] {
    if (startNode < 0) return [];
    const { graph } = this.map;
    const namedOther = (n: number) =>
      graph.adj[n]!.some(
        (e) => !e.closed && !!e.ref && e.ref !== exit && e.ref !== 'Q' && e.ref !== 'R' && e.ref !== 'J',
      );
    const prev = new Map<number, number>();
    const seen = new Set<number>([startNode]);
    const q = [startNode];
    const junctions: number[] = [];
    while (q.length) {
      const u = q.shift()!;
      if (namedOther(u)) {
        junctions.push(u);
        continue;
      }
      for (const e of graph.adj[u]!) {
        if (e.closed || e.ref !== exit) continue;
        if (this.crossesRunway([graph.nodes[u]!, graph.nodes[e.to]!])) continue;
        if (crossParams(graph.nodes[u]!, graph.nodes[e.to]!, hold.a, hold.b)) continue;
        if (!seen.has(e.to)) {
          seen.add(e.to);
          prev.set(e.to, u);
          q.push(e.to);
        }
      }
    }
    if (!junctions.length) return [startNode];
    junctions.sort((a, b) => graph.nodes[a]!.z - graph.nodes[b]!.z || a - b);
    const end = junctions[0]!;
    const out: number[] = [];
    for (let cur = end; ; cur = prev.get(cur) ?? -1) {
      out.push(cur);
      if (cur === startNode) break;
    }
    return out.reverse();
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
    // Pushing back the aircraft faces backwards along its trail: the tail leads.
    const nose = pointAt(rec.trail, rec.backing ? Math.max(0, rec.s - rec.size.len) : rec.s);
    const tail = pointAt(rec.trail, rec.backing ? rec.s : Math.max(0, rec.s - rec.size.len));
    ac.pos = { ...nose };
    if (dist(tail, nose) > 0.05) ac.headingDeg = headingOf(sub(nose, tail));
    else if (rec.trail.length > 1) {
      const dir = directionAt(rec.trail, rec.s);
      if (lenOf(dir) > 0.5) ac.headingDeg = headingOf(dir);
    }
    const a = aheadPoly(rec.trail, rec.backing ? Math.max(0, rec.s - rec.size.len) : rec.s);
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
        return this.clearanceCommand(rec);
      case 'startup':
        return this.startupCommand(rec);
      case 'pushback':
        return this.pushbackCommand(rec, cmd.facing);
      case 'sayAgain':
        return { ok: true };
      case 'standby':
        return { ok: true };
      case 'contactTower': {
        if (rec.ac.kind === 'arrival') return { ok: false, text: 'unable, we are looking for our stand' };
        if (rec.ac.waiting === 'runwayHold') {
          rec.ac.comms = 'tower';
          return { ok: true };
        }
        // Taxiing toward a runway hold and close: accept now, switch when it stops there.
        const goal = rec.goal;
        const runwayHoldGoal =
          goal?.kind === 'hold' && this.map.holds.some((h) => h.id === goal.id && h.kind === 'runway');
        if (runwayHoldGoal && rec.ac.phase === 'taxi') {
          const holdStop = rec.stops.find((s) => s.mode === 'runway' && s.id === goal.id);
          const distToGo = holdStop
            ? holdStop.s - rec.s
            : rec.goalStopS !== null
              ? rec.goalStopS - rec.s
              : Infinity;
          if (distToGo < 150) {
            rec.contactTowerOnHold = true;
            return { ok: true };
          }
        }
        return { ok: false, text: 'unable, we are not at the holding point yet' };
      }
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
        if (target.ac.phase === 'parked') return { ok: false, text: 'unable, they are on stand' };
        const meet = this.meetingPoint(rec, target);
        if (!meet) {
          const otherNoClearance = target.goal === null;
          const otherPushingClose = target.ac.phase === 'pushback' && dist(target.ac.pos, rec.ac.pos) < 150;
          if (otherNoClearance || otherPushingClose) {
            rec.giveWay = { to: target.ac.id, meet: null, waitClear: true };
            return { ok: true };
          }
          return { ok: false, text: "unable, we don't cross their way" };
        }
        rec.giveWay = { to: target.ac.id, meet, waitClear: false };
        return { ok: true };
      }
      case 'towBack':
        return this.towBack(rec);
      case 'taxi':
        return this.taxiCommand(rec, cmd.to, cmd.via, cmd.holdShort);
    }
  }

  private clearanceCommand(rec: Rec): GroundResult {
    const ac = rec.ac;
    if (ac.kind === 'arrival') return { ok: false, text: 'unable, we are inbound' };
    if (ac.cleared) return { ok: true };
    ac.cleared = true;
    if (ac.phase === 'parked' && !ac.started) rec.startupCallAt = this.now + 20;
    return { ok: true };
  }

  private startupCommand(rec: Rec): GroundResult {
    const ac = rec.ac;
    if (ac.kind !== 'departure' || !ac.cleared)
      return { ok: false, text: ac.kind === 'departure' ? 'unable, we still need our clearance' : 'unable' };
    if (ac.started) return { ok: true };
    ac.started = true;
    rec.startupCallAt = null;
    rec.engineCallAt = this.now + 40;
    return { ok: true };
  }

  private pushbackCommand(rec: Rec, facing: Facing | undefined): GroundResult {
    const ac = rec.ac;
    if (ac.phase !== 'parked' || ac.kind !== 'departure') return { ok: false, text: 'unable' };
    if (!ac.started) return { ok: false, text: 'unable, not ready yet' };
    const stand = this.standOf(ac.stand ?? '');
    if (!stand?.pushback) return { ok: false, text: "we don't need a push, ready to taxi" };
    const got = pushbackPath(this.map, stand, facing ?? 'south', rec.size.len);
    // On the apron lanes there is one way to push; along a taxiway the pilot has to be told.
    if (!facing && got?.ref) return { ok: false, text: 'which way shall we face?' };
    if (!got) return { ok: false, text: 'unable, no room to push that way' };

    // The trail runs from the nose at the stop, back to the tail, then along the push path.
    // While backing, `s` measures the tail: the nose sits `len` behind it on the trail.
    const path: P2[] = [{ ...stand.stop }];
    for (const p of got.path) {
      const last = path[path.length - 1]!;
      if (dist(last, p) > 0.3) path.push({ ...p });
    }
    rec.trail = path;
    rec.s = dist(stand.stop, got.path[0]!);
    rec.backing = true;
    rec.pushing = false;
    rec.stops = [];
    rec.goal = null;
    rec.goalStopS = null;
    rec.heldStop = null;
    rec.autoHeld = false;
    rec.toldHold = false;
    rec.giveWay = null;
    rec.headOnWith = null;
    rec.vacating = false;
    rec.towTarget = null;
    rec.holdingCalledS = null;
    rec.drive = null;
    ac.phase = 'pushback';
    ac.waiting = null;
    ac.waitingFor = null;
    rec.speed = 0;
    this.clearPairs(ac.id);
    this.refresh(rec);
    return { ok: true };
  }

  private endPushback(rec: Rec, events: GroundEvent[]): void {
    const ac = rec.ac;
    const tail = pointAt(rec.trail, rec.s);
    const nose = pointAt(rec.trail, Math.max(0, rec.s - rec.size.len));
    // Normal convention from here: trail behind -> ahead, nose at s.
    rec.trail = [tail, nose];
    rec.s = rec.size.len;
    rec.backing = false;
    rec.pushing = false;
    rec.speed = 0;
    ac.phase = 'taxi';
    ac.stand = null;
    ac.waiting = rec.queuedTaxi ? null : 'clearance';
    ac.waitingFor = null;
    ac.stoppedAt = this.now;
    rec.tugUntil = this.now + 25;
    events.push({ type: 'pushed', ac });
    this.refresh(rec);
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

  private nearestGraphPoint(p: P2, ahead: P2): { q: P2; dir: P2 } | null {
    const { graph } = this.map;
    // Only lanes: never across another stand, where somebody may be parked.
    const lines = this.map.stands.map((x) => x.pts);
    let best: { q: P2; dir: P2 } | null = null;
    let bd = 120;
    for (let i = 0; i < graph.nodes.length; i++)
      for (const e of graph.adj[i]!) {
        if (i > e.to || e.ref || e.closed) continue;
        const a = graph.nodes[i]!;
        const b = graph.nodes[e.to]!;
        if (lines.some((l) => l.some((q) => dist(q, a) < 1) && l.some((q) => dist(q, b) < 1))) continue;
        const near = nearestOnSegment(p, a, b);
        if (near.d > 1.5 && dot(sub(near.q, p), ahead) <= 0) continue;
        if (near.d < bd) {
          bd = near.d;
          best = { q: near.q, dir: unit(sub(b, a)) };
        }
      }
    return best;
  }

  /** The way from where an aircraft is: from a stand first along its way out, then along the taxiways. */
  private findWay(rec: Rec, to: TaxiGoal, via: string[], holdShort?: string) {
    const ac = rec.ac;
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
        if (!route.ok) {
          const q = this.nearestGraphPoint(outEnd, sub(outEnd, before));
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
    return { route, prefix, prefixLen, standOrigin };
  }

  /** The way it would take on this clearance if given now, for drawing it before it is sent. */
  previewWay(
    callsign: string,
    to: TaxiGoal,
    via: readonly string[],
    holdShort?: string,
  ): { ok: true; points: P2[] } | { ok: false; text: string } {
    const rec = this.byCallsign.get(callsign);
    if (!rec) return { ok: false, text: 'unable' };
    const { route, prefix } = this.findWay(rec, to, [...via], holdShort);
    return route.ok ? { ok: true, points: [...prefix, ...route.points] } : { ok: false, text: route.text };
  }

  /**
   * The way as far as it is given, for drawing it before a goal is picked: the way the aircraft would really
   * take over `via` (out of its stand first, never backwards), up to a little way along the last taxiway named.
   */
  previewVia(callsign: string, via: readonly string[]): P2[] | null {
    const rec = this.byCallsign.get(callsign);
    const last = via[via.length - 1];
    if (!rec || !last) return null;
    const { ac } = rec;
    // The likely goal first: any way over these taxiways starts the same.
    const goals: TaxiGoal[] = this.map.holds
      .filter((h) => h.kind === 'runway')
      .map((h): TaxiGoal => ({ kind: 'hold', id: h.id }))
      .sort((a, b) => Number(b.id === 'L') - Number(a.id === 'L'));
    if (ac.kind === 'arrival' && ac.stand) goals.unshift({ kind: 'stand', id: ac.stand });
    for (const to of goals) {
      const way = this.previewWay(callsign, to, via);
      if (!way.ok) continue;
      const s = this.reaches(way.points, via);
      if (s !== null) return trimTo(way.points, Math.min(s + 60, polyLength(way.points)));
    }
    // The last one named leads nowhere from here: keep the part that works.
    return this.previewVia(callsign, via.slice(0, -1));
  }

  /** Metres along a way to where it turns onto the last of these taxiways, met in this order (Papa comes twice). */
  private reaches(pts: readonly P2[], names: readonly string[]): number | null {
    const { nodes, adj } = this.map.graph;
    const on = (mid: P2, name: string) =>
      nodes.some((node, n) =>
        adj[n]!.some((e) => e.ref === name && n < e.to && nearestOnSegment(mid, node, nodes[e.to]!).d < 1),
      );
    let s = 0;
    let k = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const mid = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
      while (on(mid, names[k]!)) if (++k === names.length) return s;
      s += dist(a, b);
    }
    return null;
  }

  /** The taxiway names of the shortest way it could be given now, or none. */
  wayNames(callsign: string, to: TaxiGoal): string[] {
    const rec = this.byCallsign.get(callsign);
    const route = rec && this.findWay(rec, to, []).route;
    return route?.ok ? route.names : [];
  }

  /** Where a taxi clearance given early will start from: nose and heading at the end of the present move. */
  private queuedOrigin(rec: Rec): { pos: P2; headingDeg: number } {
    const total = polyLength(rec.trail);
    if (total < 1 || rec.tugUntil !== null) return { pos: { ...rec.ac.pos }, headingDeg: rec.ac.headingDeg };
    if (rec.backing) {
      // The tail leads to the end of the path, the nose stays a length behind it.
      const pos = pointAt(rec.trail, Math.max(0, total - rec.size.len));
      return { pos, headingDeg: headingOf(sub(pos, pointAt(rec.trail, total))) };
    }
    const pos = pointAt(rec.trail, total);
    return { pos, headingDeg: headingOf(sub(pos, pointAt(rec.trail, total - 1))) };
  }

  private taxiCommand(rec: Rec, to: TaxiGoal, via: string[], holdShort?: string): GroundResult {
    const ac = rec.ac;
    const queued =
      rec.backing || rec.tugUntil !== null || (rec.vacating && !rec.autoHeld && ac.kind === 'arrival');
    // Clearance accepted early: a push in progress or the tug-away wait carries it out.
    // Also an arrival still rolling off the runway takes its clearance without stopping at the hold line.
    if (queued) {
      if (to.kind === 'stand') {
        const stand = this.standOf(to.id);
        if (!stand) return { ok: false, text: `unable, there is no stand ${to.id}` };
        const taken = this.recs.some((r) => r !== rec && r.ac.stand === to.id);
        if (taken) return { ok: false, text: `unable, stand ${to.id} is occupied` };
        if (rec.size.span > stand.maxSpan)
          return { ok: false, text: `unable, stand ${to.id} is too small for us` };
      }
      // Check taxiway names / route now. From a pushback, use the end of the push path.
      const origin = this.queuedOrigin(rec);
      const route = taxiRoute(this.map, origin, { to, via, holdShort }, this.runways);
      if (!route.ok) return { ok: false, text: route.text };
      rec.queuedTaxi = { to, via, holdShort };
      // It has what it asked for: nobody waits for the player any more.
      if (ac.waiting === 'clearance') ac.waiting = null;
      return { ok: true };
    }
    if (ac.phase === 'parked' && ac.kind === 'departure') {
      const stand = this.standOf(ac.stand ?? '');
      if (stand && !stand.pushback && !ac.started) {
        return { ok: false, text: 'unable, engines are not running' };
      }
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

    const { route, prefix, prefixLen, standOrigin: fromStand } = this.findWay(rec, to, via, holdShort);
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
    rec.contactTowerOnHold = false;
    ac.goal = to;
    ac.via = [...via];
    ac.holdShort = holdShort ?? null;
    ac.phase = 'taxi';
    if (ac.kind === 'departure') ac.cleared = true;
    if (fromStand) ac.stand = null;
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
    rec.contactTowerOnHold = false;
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

  private firstNearBody(
    snapA: Snap,
    snapB: Snap,
    tol: number,
    maxDist: number,
    anyAngle: boolean | 'square' = false,
  ): number | null {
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
      const angle = angleBetween(alongDir, bodyDir);
      if (angle > 50 && (!anyAngle || (anyAngle === 'square' && angle > 130))) continue;
      // Past the nose of one standing square to the way, only this one's own wing has to clear it.
      const clear = angle > 50 && angle < 130 ? Math.min(tol, snapA.span / 2 + 1.5) : tol;
      const steps = Math.max(1, Math.ceil(d / 2));
      for (let k = 0; k < steps; k++) {
        const t = k / steps;
        const p = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
        const along = ds[i - 1]! + d * t;
        if (along > maxDist) return null;
        if (along < 2) continue;
        const near = nearestOnSegment(p, bodyA, bodyB);
        // The same past the nose of one that stands waiting: its wings are well behind it.
        const past =
          anyAngle === true && angle > 50 && near.t > 0.99 ? Math.min(clear, snapA.span / 2 + 6) : clear;
        if (near.d >= past) continue;
        if (dot(sub(near.q, snapA.nose), alongDir) <= 0) continue;
        return along;
      }
    }
    return null;
  }

  /**
   * Two leaving neighbouring stands can each be in the other's way: the one that passes the other with
   * more room goes, if its wing clears. False when only `a` is in trouble: then it follows.
   */
  private goesFirst(a: Snap, b: Snap, tol: number, look: number): boolean {
    if (b.rec.goal === null || b.ac.phase === 'tow' || b.ahead.length < 2) return false;
    // Only past one that stands still: else it moves into the way.
    if (b.speed > 0.2) return false;
    if (this.firstNearBody(b, a, tol, look) === null) return false;
    const room = (x: Snap, y: Snap) => {
      let m = Infinity;
      for (let s = 0; s <= Math.min(look, x.dists[x.dists.length - 1] ?? 0); s += 2)
        m = Math.min(m, nearestOnSegment(pointAt(x.ahead, s), y.tail, y.nose).d);
      return m;
    };
    const mine = room(a, b);
    const theirs = room(b, a);
    if (mine < a.span / 2 + 1.5) return false;
    return mine > theirs + 0.5 || (mine >= theirs - 0.5 && a.ac.id < b.ac.id) || theirs < b.span / 2 + 1.5;
  }

  /**
   * A pushback starts only when nobody is on its path or about to come there; once it moves,
   * the path is its own and everybody else stops before it.
   */
  private pushbacks(all: readonly Snap[], cons: Map<number, Constraint>): void {
    /** Metres along `ahead` to the first point within `gap` of `path`, up to `range`; null when there is none. */
    const reach = (from: Snap, path: readonly P2[], gap: number, range: number): number | null => {
      for (let s = 0; s <= Math.min(range, from.dists[from.dists.length - 1] ?? 0); s += 5) {
        const q = pointAt(from.ahead, s);
        for (let i = 1; i < path.length; i++)
          if (nearestOnSegment(q, path[i - 1]!, path[i]!).d < gap) return s;
      }
      return null;
    };
    for (const p of all) {
      if (!p.rec.backing) continue;
      if (!p.rec.pushing) {
        const by = all.find((o) => {
          if (o === p || o.ac.phase === 'parked' || o.rec.drive) return false;
          if (o.rec.backing && !o.rec.pushing) return false;
          const gap = (p.span + o.span) / 2 + 3;
          const mid = { x: (o.nose.x + o.tail.x) / 2, z: (o.nose.z + o.tail.z) / 2 };
          if (
            p.ahead.some(
              (_, i) =>
                i > 0 &&
                [o.nose, mid, o.tail].some((q) => nearestOnSegment(q, p.ahead[i - 1]!, p.ahead[i]!).d < gap),
            )
          )
            return true;
          return reach(o, p.ahead, gap, o.rec.backing ? Infinity : 120) !== null;
        });
        if (by) {
          this.applyCap(cons.get(p.ac.id)!, 0, 'traffic', by.ac.id);
          continue;
        }
        p.rec.pushing = true;
      }
      for (const o of all) {
        if (o === p || o.ac.phase === 'parked' || o.rec.drive || o.rec.pushing) continue;
        const gap = (p.span + o.span) / 2 + 3;
        const d = reach(o, [p.tail, ...p.ahead], gap, this.stoppingDistance(o.speed) + 60);
        if (d !== null) this.applyCap(cons.get(o.ac.id)!, d - 15, 'traffic', p.ac.id);
      }
    }
  }

  private headOnMeet(a: Snap, b: Snap, near = 260): { da: number; db: number } | null {
    if (a.ahead.length < 2 || b.ahead.length < 2) return null;
    if (dist(a.nose, b.nose) > near * 2) return null;
    let best: { da: number; db: number; sum: number } | null = null;
    let minDa = Infinity;
    let maxDa = -Infinity;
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
          if (dot(va, vb) > -0.9) continue;
          const db = b.dists[j - 1]! + dist(b1, b2) * nearSeg.t;
          if (da < 2 || db < 2) continue;
          const sum = da + db;
          if (da < minDa) minDa = da;
          if (da > maxDa) maxDa = da;
          if (!best || sum < best.sum) best = { da, db, sum };
        }
      }
    }
    if (!best || maxDa - minDa < 8) return null;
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

    // Pilot calls on a timetable: ready for clearance, start-up, pushback/taxi, tug away.
    for (const rec of this.recs) {
      const ac = rec.ac;
      if (rec.readyAt >= 0 && !rec.clearanceCalled && this.now >= rec.readyAt) {
        rec.clearanceCalled = true;
        if (ac.comms === 'none') ac.comms = 'ground';
        events.push({ type: 'call', ac, what: 'clearance' });
      }
      if (rec.startupCallAt !== null && this.now >= rec.startupCallAt) {
        rec.startupCallAt = null;
        events.push({ type: 'call', ac, what: 'startup' });
      }
      if (rec.engineCallAt !== null && this.now >= rec.engineCallAt) {
        rec.engineCallAt = null;
        const stand = this.standOf(ac.stand ?? '');
        // Not when it was told already, while the engines were starting.
        if (ac.phase === 'parked')
          events.push({ type: 'call', ac, what: stand?.pushback ? 'pushback' : 'taxi' });
      }
      if (rec.tugUntil !== null && this.now >= rec.tugUntil) {
        rec.tugUntil = null;
        if (rec.queuedTaxi) {
          const q = rec.queuedTaxi;
          rec.queuedTaxi = null;
          const res = this.taxiCommand(rec, q.to, q.via, q.holdShort);
          if (!res.ok) {
            // Clearance no longer works: ask for a new one.
            ac.waiting = 'clearance';
            events.push({ type: 'call', ac, what: 'taxi' });
          }
          // Success: no 'taxi' call, the aircraft just goes.
        } else {
          events.push({ type: 'call', ac, what: 'taxi' });
        }
      }
    }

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
      if (rec.goal === null && rec.ac.phase === 'taxi') {
        c.cap = 0;
        c.reason = 'clearance';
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
        if (a.rec.drive || b.rec.drive) continue;
        if (a.ahead.length < 2 || b.ahead.length < 2) continue;
        // One being pushed back moves the other way soon: the other simply waits.
        if (a.ac.phase === 'pushback' || b.ac.phase === 'pushback') continue;
        const meet = this.headOnMeet(a, b);
        const key = this.pairKey(a.ac.id, b.ac.id);
        if (!meet) continue;

        const aHeld = a.rec.toldHold || a.rec.heldStop !== null || a.rec.autoHeld;
        const bHeld = b.rec.toldHold || b.rec.heldStop !== null || b.rec.autoHeld;
        if (aHeld || bHeld) {
          // A held aircraft facing another: no head-on event until both would need to move.
          // The one that moves stops 40 m before it as traffic.
          if (!aHeld) this.applyCap(cons.get(a.ac.id)!, Math.max(0, meet.da - 40), 'traffic', b.ac.id);
          if (!bHeld) this.applyCap(cons.get(b.ac.id)!, Math.max(0, meet.db - 40), 'traffic', a.ac.id);
          continue;
        }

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

    this.pushbacks(snapped, cons);

    /** Who follows whom, as "follower:leader" ids. */
    const following = new Set<string>();
    // Following: keep 25 m behind the body of anyone ahead, unless the two are head-on.
    for (const a of snapped) {
      if (a.ac.phase === 'parked' || a.ac.phase === 'tow' || a.rec.drive || a.ahead.length < 2) continue;
      const c = cons.get(a.ac.id)!;
      const look = this.stoppingDistance(a.speed) + 25 + a.len + 10;
      for (const b of snapped) {
        if (b.ac.id === a.ac.id || b.ac.phase === 'parked' || b.rec.drive) continue;
        // Told to push back but still on its stand, waiting for this one to pass.
        if (b.rec.backing && !b.rec.pushing) continue;
        if (a.rec.headOnWith === b.ac.id) continue;
        if (b.rec.giveWay?.to === a.ac.id) continue;
        const tol = (a.span + b.span) / 2 + 3;
        // One whose nose is past the crossing can still have its tail in it: wait for that too,
        // unless it waits for this one.
        const square = b.ac.waitingFor === a.ac.callsign ? false : 'square';
        const still = b.rec.goal === null || b.ac.phase === 'tow';
        const d = this.firstNearBody(a, b, tol, look, still || square);
        if (d === null || this.goesFirst(a, b, tol, look)) continue;
        following.add(`${a.ac.id}:${b.ac.id}`);
        this.applyCap(c, d - 25, 'traffic', b.ac.id);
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
        if (a.rec.drive || b.rec.drive) continue;
        if (a.rec.headOnWith === b.ac.id) continue;
        if (a.rec.backing || b.rec.backing) continue;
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
        // The first to go can't be one that already waits behind the other: both would stand still.
        const loser = winner === a.ac.id ? b.ac.id : a.ac.id;
        if (following.has(`${winner}:${loser}`) && !following.has(`${loser}:${winner}`)) {
          winner = loser;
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
      if (!target || target.ac.phase === 'parked') {
        rec.giveWay = null;
        continue;
      }
      if (!rec.giveWay.meet) {
        if (rec.giveWay.waitClear) {
          // No crossing: hold until the other has gone 60 m away.
          if (dist(rec.ac.pos, target.ac.pos) >= 60) {
            rec.giveWay = null;
            continue;
          }
          this.applyCap(c, 0, 'giveWay', target.ac.id);
          continue;
        }
        this.applyCap(c, 0, 'giveWay', target.ac.id);
        continue;
      }
      if (!this.targetComesTo(target, rec.giveWay.meet)) {
        rec.giveWay = null;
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
      if (rec.drive) {
        this.moveDrive(rec, events);
        continue;
      }
      let cap = Number.isFinite(c.cap) ? Math.max(0, c.cap) : Infinity;
      const ns = this.nextStop(rec);
      if (rec.heldStop || rec.autoHeld || rec.toldHold) cap = 0;
      const vT =
        rec.goal?.kind === 'stand' && rec.goalStopS !== null ? Math.max(0, rec.goalStopS - rec.s) : Infinity;
      let targetKt = rec.backing ? 4 : 20;
      if (this.bendWithin(rec, 60)) targetKt = Math.min(targetKt, rec.backing ? 4 : 10);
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
      if (rec.backing && rec.s >= polyLength(rec.trail) - 0.05) this.endPushback(rec, events);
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
        if (rec.contactTowerOnHold) {
          ac.comms = 'tower';
          rec.contactTowerOnHold = false;
        } else if (rec.holdingCalledS !== reach.s) {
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
        const hold = this.map.holds.find((h) => h.id === reach.id);
        if (hold && rec.holdingCalledS !== reach.s) {
          rec.holdingCalledS = reach.s;
          events.push({ type: 'call', ac, what: 'holding' });
        }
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
        if (rec.queuedTaxi) {
          const q = rec.queuedTaxi;
          rec.queuedTaxi = null;
          const res = this.taxiCommand(rec, q.to, q.via, q.holdShort);
          if (res.ok) {
            rec.vacating = false;
            rec.vacatedCall = true;
            continue;
          }
          // Failed at start moment: fall through and ask for a new clearance.
        }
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
      if (ac.speedKt < 0.05 && ac.waiting !== null) {
        if (ac.stoppedAt === null) ac.stoppedAt = this.now;
      } else if (ac.speedKt >= 0.05 || !hasWay) {
        ac.stoppedAt = null;
      }
    }
    for (const rec of this.dead) this.remove(rec.ac.callsign);
    this.dead.length = 0;
    return events;
  }

  /** Scripted runway work: rollout braking, line-up creep, take-off roll. */
  private moveDrive(rec: Rec, events: GroundEvent[]): void {
    const ac = rec.ac;
    const d = rec.drive!;
    const trailEnd = polyLength(rec.trail);
    if (d.kind === 'takeoff') {
      const v = rec.speed + d.a * DT;
      const rotate = (d.rotateKt ?? 145) * KT;
      const cap = Math.max(0, trailEnd - rec.s);
      const move = Math.min(v * DT, cap);
      rec.s += move;
      rec.speed = v;
      this.refresh(rec);
      if (v >= rotate || rec.s >= trailEnd - 0.05) {
        events.push({ type: 'takeoff', ac });
        events.push({ type: 'removed', ac });
        this.dead.push(rec);
      }
      return;
    }
    if (d.kind === 'lineup') {
      const endS = d.endS ?? trailEnd;
      if (rec.s >= endS - 0.05) {
        rec.s = Math.min(rec.s, endS);
        rec.speed = 0;
        this.refresh(rec);
        if (d.waitUntil === undefined) d.waitUntil = this.now + 6;
        if (this.now >= d.waitUntil) {
          rec.drive = {
            kind: 'takeoff',
            a: d.rollA ?? 1.9,
            rotateKt: d.rotateKt ?? 145,
          };
          ac.phase = 'takeoff';
        }
        return;
      }
      const target = d.vmax ?? 12 * KT;
      let v = rec.speed;
      if (v < target) v = Math.min(target, v + 0.6 * DT);
      else v = Math.max(target, v - BRAKE * DT);
      const cap = Math.min(trailEnd, endS) - rec.s;
      const move = Math.min(v * DT, Math.max(0, cap));
      rec.s += move;
      rec.speed = move <= 1e-6 && cap <= 1e-4 ? 0 : v;
      this.refresh(rec);
      return;
    }
    // Rollout: brake to coast, hold, then brake to vmin at the turn-off; never below vmin before the hold line.
    const vMin = d.vmin ?? 0;
    let target = vMin;
    if (d.coast !== undefined && d.slowS !== undefined) {
      const brakeMag = -d.a;
      const dToSlow = d.slowS - rec.s;
      const vCapSlow = dToSlow > 0 ? Math.sqrt(vMin * vMin + 2 * brakeMag * dToSlow) : vMin;
      target = Math.max(vMin, Math.min(d.coast, vCapSlow));
    }
    let v: number;
    if (rec.speed > target) v = Math.max(target, rec.speed + d.a * DT);
    else v = Math.max(target, rec.speed);
    const cap = Math.max(0, trailEnd - rec.s);
    const move = Math.min(v * DT, cap);
    rec.s += move;
    rec.speed = move <= 1e-6 && cap <= 1e-4 ? 0 : v;
    this.refresh(rec);
    if ((d.holdS !== undefined && rec.s >= d.holdS) || rec.s >= trailEnd - 0.05) {
      rec.drive = null;
      ac.phase = 'vacating';
      ac.comms = 'ground';
    }
  }

  /**
   * Put an aircraft on a prepared path (landing rollout, vacating). The nose starts at
   * `path[0]` and follows it by the trail mechanism at `speedKt`.
   */
  addOnPath(
    spec: GroundAddSpec,
    path: P2[],
    speedKt: number,
    phase: GroundPhase,
    opts?: {
      drive?: GroundDrive;
      holdCheck?: { mid: P2; away: P2 };
      vacating?: boolean;
    },
  ): GroundAircraft | null {
    if (path.length < 2) return null;
    const rec = this.addRec(spec);
    const ac = rec.ac;
    const d0 = unit(sub(path[1]!, path[0]!));
    const behind = { x: path[0]!.x - d0.x * rec.size.len, z: path[0]!.z - d0.z * rec.size.len };
    rec.trail = [behind, ...path.map((p) => ({ ...p }))];
    rec.s = rec.size.len;
    rec.speed = speedKt * KT;
    ac.phase = phase;
    ac.comms = phase === 'rollout' ? 'tower' : 'ground';
    rec.drive = opts?.drive ?? null;
    rec.holdCheck = opts?.holdCheck ?? null;
    rec.vacating = opts?.vacating ?? false;
    this.refresh(rec);
    return ac;
  }

  /** Move an aircraft waiting at a hold onto the runway for line-up and take-off. */
  lineUp(callsign: string, path: P2[], lineupLen: number): boolean {
    const rec = this.byCallsign.get(callsign);
    if (!rec || path.length < 2) return false;
    const nose = pointAt(rec.trail, rec.s);
    const old = trimTo(rec.trail, rec.s);
    const add: P2[] = [];
    for (const p of path) {
      const last = add.length ? add[add.length - 1]! : nose;
      if (dist(last, p) > 0.5) add.push({ ...p });
    }
    if (!add.length) return false;
    rec.trail = [...old, ...add];
    rec.stops = [];
    rec.goal = null;
    rec.goalStopS = null;
    rec.heldStop = null;
    rec.autoHeld = false;
    rec.toldHold = false;
    rec.giveWay = null;
    rec.headOnWith = null;
    rec.vacating = false;
    rec.towTarget = null;
    rec.holdingCalledS = null;
    rec.queuedTaxi = null;
    rec.backing = false;
    rec.pushing = false;
    rec.drive = null;
    const heavy = rec.size.span > 55;
    rec.drive = {
      kind: 'lineup',
      a: 0.6,
      vmax: 12 * KT,
      endS: rec.s + dist(nose, path[0]!) + lineupLen,
      rollA: heavy ? 1.6 : 1.9,
      rotateKt: 145,
    };
    rec.ac.phase = 'lineup';
    rec.ac.comms = 'tower';
    rec.ac.goal = null;
    rec.ac.via = [];
    rec.ac.holdShort = null;
    rec.ac.waiting = null;
    rec.ac.waitingFor = null;
    rec.speed = 0;
    this.clearPairs(rec.ac.id);
    this.refresh(rec);
    return true;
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
      if (at !== null) cap = Math.min(cap, Math.max(0, rec.s - at - rec.size.len - 25));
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
      rec.trail = trimTo(rec.trail, rec.s);
      this.refresh(rec);
      ac.ahead = [];
      ac.waiting = rec.queuedTaxi ? null : 'clearance';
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
      ac.waiting = rec.queuedTaxi && c.reason === 'clearance' ? null : c.reason;
      ac.waitingFor = c.forId !== null ? (this.byId.get(c.forId)?.ac.callsign ?? null) : null;
    } else if (rec.stops.length === 0 && ac.goal === null) {
      ac.waiting = rec.queuedTaxi ? null : 'clearance';
      ac.waitingFor = null;
    } else if (ac.speedKt < 0.05) {
      ac.waiting = rec.queuedTaxi ? null : 'clearance';
      ac.waitingFor = null;
    }
  }
}
