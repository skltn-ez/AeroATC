/**
 * The world around the ground simulation: who flies when (GroundTraffic), the automatic Tower
 * (runway, line-up, take-off, go-arounds) and the landed aircraft it hands to Ground.
 * Deterministic: every random choice comes from a seeded Rng.
 */
import type { Airport, Runway } from '../airport/types';
import { sizeFor } from '../aircraft/size';
import { M_PER_NM, type P2 } from './graph';
import { GroundSim, type GroundDrive } from './groundSim';
import { GroundTraffic, type PlannedDeparture } from './groundTraffic';
import type { GroundMap } from './map';
import { alongRunway, exitPath, exitPaths, lineUpPath, pushbackPath, runwayExits } from './runwayPaths';
import { routeLength, taxiRoute } from './taxiRoute';
import type {
  GroundAircraft,
  GroundCommand,
  GroundEvent,
  GroundResult,
  GroundSimApi,
  RunwayState,
  TaxiGoal,
} from './types';
import { Rng } from '../rng';

export interface GroundWorldOptions {
  seed: number;
  arrivalsPerHour: number;
  departuresPerHour: number;
  landing?: '02';
  startParked?: number;
}
/** An arrival on final. */
export interface GroundFinal {
  callsign: string;
  type: string;
  /** Sim time of touchdown. */
  eta: number;
  stand: string | null;
}

const KT = 0.514444;
/** How long before touchdown an arrival is known, for the player to plan with. */
const FINAL_S = 240;
/** Metres of runway a departure wants ahead of it (game rule, all types alike). */
const TAKEOFF_ROOM = 1700;
/** Any aircraft length does to find which taxiway a push ends on. */
const GROUND_SIZE_LEN = 38;
const OUT_OF_PLAY = new Set(['Q', 'R', 'J']);
/** Types that fly the approach slow and stop early. */
const TURBOPROPS = new Set(['AT72', 'DH8D', 'DH8C', 'DHC6', 'PC12', 'D228', 'SW4']);
/** Domestic arrivals leave the runway here if they can (the owner's choice, 2026-12-27). */
const DOMESTIC_EXIT = 'B';

const dist = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.z - b.z);
const sub = (a: P2, b: P2): P2 => ({ x: a.x - b.x, z: a.z - b.z });
const add = (a: P2, b: P2): P2 => ({ x: a.x + b.x, z: a.z + b.z });
const mul = (a: P2, k: number): P2 => ({ x: a.x * k, z: a.z * k });
const dot = (a: P2, b: P2) => a.x * b.x + a.z * b.z;
const unit = (a: P2): P2 => {
  const l = Math.hypot(a.x, a.z) || 1;
  return { x: a.x / l, z: a.z / l };
};
const headingOf = (d: P2) => ((Math.atan2(d.x, -d.z) * 180) / Math.PI + 360) % 360;
const polyLength = (pts: readonly P2[]) => routeLength(pts);

function nearestOnSegment(p: P2, a: P2, b: P2): { q: P2; t: number; d: number } {
  const ab = sub(b, a);
  const l2 = ab.x * ab.x + ab.z * ab.z;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * ab.x + (p.z - a.z) * ab.z) / l2)) : 0;
  const q = { x: a.x + ab.x * t, z: a.z + ab.z * t };
  return { q, t, d: dist(p, q) };
}

/** The points of `pts` out to `s` metres along it. */
function cutPath(pts: readonly P2[], s: number): P2[] {
  const out: P2[] = [{ ...pts[0]! }];
  let cum = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = dist(pts[i - 1]!, pts[i]!);
    if (cum + d >= s) {
      const t = d > 1e-6 ? (s - cum) / d : 0;
      out.push({
        x: pts[i - 1]!.x + (pts[i]!.x - pts[i - 1]!.x) * t,
        z: pts[i - 1]!.z + (pts[i]!.z - pts[i - 1]!.z) * t,
      });
      return out;
    }
    out.push({ ...pts[i]! });
    cum += d;
  }
  return out;
}

/**
 * How far (m) before the centreline of the next taxiway a landed aircraft stops with its nose.
 * At C and D that is just past the hold line: its tail still blocks the runway, but anything can pass on F.
 */
const VACATE_GAP = 34;

interface LandingPlan {
  path: P2[];
  exitId: string;
  holdS: number;
  /** Trail-free distance along the path to the turn-off (where it leaves the centreline). */
  turnOffS: number;
  kt: number;
}

/** A hold with room for the take-off run from it, in the direction in use. */
function canDepartFrom(map: GroundMap, rwy: Runway, rwyLenM: number, hold: GroundMap['holds'][number]) {
  if (hold.kind !== 'runway' || OUT_OF_PLAY.has(hold.taxiway)) return false;
  const mid = { x: (hold.a.x + hold.b.x) / 2, z: (hold.a.z + hold.b.z) / 2 };
  if (rwyLenM - alongRunway(rwy, mid).along < TAKEOFF_ROOM) return false;
  return lineUpPath(map, rwy, hold.id) !== null;
}

/**
 * What a pilot says to a clearance to a runway holding point it could never depart from, or null when it is
 * fine. An intermediate hold is only a stop on the way, so never refused here; runway 20 isn't checked.
 */
export function holdRefusal(map: GroundMap, rwy: Runway, rwyLenM: number, holdId: string): string | null {
  if (rwy.id !== '02') return null;
  const hold = map.holds.find((h) => h.id === holdId);
  if (hold?.kind !== 'runway' || canDepartFrom(map, rwy, rwyLenM, hold)) return null;
  return `unable, not enough runway for us from ${hold.id}`;
}

export class GroundWorld implements GroundSimApi {
  readonly sim: GroundSim;
  readonly final: GroundFinal[] = [];
  private readonly traffic: GroundTraffic;
  private readonly rng: Rng;
  private readonly decided = new Set<string>();
  private readonly committed = new Set<string>();
  private pendingTurn: { at: number; old: string; plan: PlannedDeparture }[] = [];
  /** The aircraft whose landing still holds the runway (tail over the hold line). */
  private lastLanded: string | null = null;
  private readonly exits: { id: string; along: number }[];
  private readonly rwy: Runway;
  private readonly rwyLenM: number;
  private readonly axis: P2;
  private readonly thr: P2;
  private lastTakeoffAt = -Infinity;

  constructor(
    readonly map: GroundMap,
    readonly airport: Airport,
    readonly opts: GroundWorldOptions,
  ) {
    this.rwy = airport.runways.find((r) => r.id === (opts.landing ?? '02')) ?? airport.runways[0]!;
    this.rwyLenM = this.rwy.lengthFt * 0.3048;
    const h = (this.rwy.heading * Math.PI) / 180;
    this.axis = { x: Math.sin(h), z: -Math.cos(h) };
    this.thr = { x: this.rwy.pos.x * M_PER_NM, z: -this.rwy.pos.y * M_PER_NM };
    this.exits = runwayExits(map, this.rwy);
    this.traffic = new GroundTraffic(
      map,
      airport,
      new Rng(opts.seed),
      { arrivalsPerHour: opts.arrivalsPerHour, departuresPerHour: opts.departuresPerHour },
      opts.startParked ?? 4,
    );
    this.rng = new Rng((opts.seed ^ 0x9e3779b9) >>> 0);
    this.sim = new GroundSim(map, airport.runways);
    // Parked departures call for clearance 5 s apart, then 60 to 90 s apart.
    let ready = 5;
    for (const p of this.traffic.parked()) {
      this.sim.add({
        callsign: p.callsign,
        type: p.type,
        kind: 'departure',
        stand: p.stand,
        destination: p.destination,
        readyAt: ready,
      });
      ready += this.rng.range(60, 90);
    }
  }

  get time(): number {
    return this.sim.time;
  }
  get aircraft(): readonly Readonly<GroundAircraft>[] {
    return this.sim.aircraft;
  }

  /** Who is on the runway now: landing, vacating, lining up or taking off. */
  runwayState(): RunwayState {
    for (const a of this.sim.aircraft) {
      if (a.phase === 'rollout') return { by: a.callsign, why: 'landing' };
      if (a.phase === 'lineup') return { by: a.callsign, why: 'lineup' };
      if (a.phase === 'takeoff') return { by: a.callsign, why: 'takeoff' };
    }
    if (this.lastLanded) return { by: this.lastLanded, why: 'vacating' };
    return { by: null, why: 'free' };
  }

  previewWay(callsign: string, to: TaxiGoal, via: readonly string[], holdShort?: string) {
    return this.sim.previewWay(callsign, to, via, holdShort);
  }

  previewVia(callsign: string, via: readonly string[]): P2[] | null {
    return this.sim.previewVia(callsign, via);
  }

  wayNames(callsign: string, to: TaxiGoal): string[] {
    return this.sim.wayNames(callsign, to);
  }

  command(callsign: string, cmd: GroundCommand): GroundResult {
    const ac = this.sim.aircraft.find((a) => a.callsign === callsign);
    if (ac && (ac.comms === 'tower' || ac.comms === 'none')) {
      if (cmd.type === 'contactTower' && ac.comms === 'tower') return { ok: true };
      return { ok: false, text: 'unable, we are with Tower' };
    }
    if (ac?.kind === 'departure') {
      const no = this.rwy.id === '02' ? this.leadsNowhere(ac, cmd) : null;
      if (no) return { ok: false, text: no };
    }
    return this.sim.command(callsign, cmd);
  }

  /** What a pilot says to an instruction after which the aircraft could never depart. */
  private leadsNowhere(ac: Readonly<GroundAircraft>, cmd: GroundCommand): string | null {
    if (cmd.type === 'taxi' && cmd.to.kind === 'hold') {
      const no = holdRefusal(this.map, this.rwy, this.rwyLenM, cmd.to.id);
      if (no) return no;
    }
    // Along F there is no way to turn round: facing north, no usable hold can be reached.
    if (cmd.type === 'pushback' && cmd.facing === 'north' && ac.started) {
      const stand = this.map.stands.find((s) => s.id === ac.stand);
      if (stand?.pushback && pushbackPath(this.map, stand, 'north', GROUND_SIZE_LEN)?.ref)
        return 'unable, we need to face south for runway 02';
    }
    return null;
  }

  step(): GroundEvent[] {
    const events = this.worldTick();
    events.push(...this.sim.step());
    this.afterSim(events);
    return events;
  }

  /** Spawns, finals, turnarounds and Tower decisions, before the sim moves. */
  private worldTick(): GroundEvent[] {
    const now = this.sim.time;
    const events: GroundEvent[] = [];

    const taken = new Set<string>();
    for (const a of this.sim.aircraft) if (a.stand) taken.add(a.stand);
    for (const f of this.final) if (f.stand) taken.add(f.stand);
    for (const f of this.traffic.due(now, taken)) {
      if (f.kind === 'arrival') {
        this.final.push({ callsign: f.callsign, type: f.type, eta: now + FINAL_S, stand: f.stand });
      } else {
        this.sim.add({
          callsign: f.callsign,
          type: f.type,
          kind: 'departure',
          stand: f.stand,
          destination: f.destination,
          readyAt: f.at,
        });
      }
    }

    for (let i = this.pendingTurn.length - 1; i >= 0; i--) {
      const t = this.pendingTurn[i]!;
      if (t.at > now) continue;
      this.pendingTurn.splice(i, 1);
      if (!this.sim.aircraft.some((a) => a.callsign === t.old)) continue;
      this.sim.remove(t.old);
      this.sim.add({
        callsign: t.plan.callsign,
        type: t.plan.type,
        kind: 'departure',
        stand: t.plan.stand,
        destination: t.plan.destination,
        readyAt: now,
      });
    }

    for (let i = this.final.length - 1; i >= 0; i--) {
      const f = this.final[i]!;
      if (!this.decided.has(f.callsign) && now >= f.eta - 10) {
        this.decided.add(f.callsign);
        if (this.runwayFree()) this.committed.add(f.callsign);
        else this.goAround(f, events);
        continue;
      }
      if (this.committed.has(f.callsign) && now >= f.eta) {
        if (this.runwayFree()) this.touchdown(f, events);
        else this.goAround(f, events);
      }
    }

    this.tower(now);
    return events;
  }

  /** An arrival that parked becomes a departure again after its turnaround. */
  private afterSim(events: GroundEvent[]): void {
    for (const e of events) {
      if (e.type === 'takeoff') this.lastTakeoffAt = this.sim.time;
      if (e.type === 'runwayVacated' && e.ac.callsign === this.lastLanded) this.lastLanded = null;
      if (e.type !== 'parked' || e.ac.kind !== 'arrival' || !e.ac.stand) continue;
      const plan = this.traffic.turnaround(e.ac.callsign, e.ac.type, e.ac.stand, this.sim.time);
      this.pendingTurn.push({ at: plan.at, old: e.ac.callsign, plan });
    }
  }

  private runwayFree(): boolean {
    if (this.sim.runwayHeld()) return false;
    return !this.sim.aircraft.some(
      (a) => a.phase === 'rollout' || a.phase === 'lineup' || a.phase === 'takeoff',
    );
  }

  private runwayBlocker(): string {
    for (const a of this.sim.aircraft)
      if (a.phase === 'rollout' || a.phase === 'lineup' || a.phase === 'takeoff') return a.callsign;
    if (this.lastLanded) return this.lastLanded;
    for (const a of this.sim.aircraft) if (a.phase === 'vacating') return a.callsign;
    return 'traffic';
  }

  private goAround(f: GroundFinal, events: GroundEvent[]): void {
    const idx = this.final.indexOf(f);
    if (idx >= 0) this.final.splice(idx, 1);
    this.decided.delete(f.callsign);
    this.committed.delete(f.callsign);
    events.push({ type: 'goAround', callsign: f.callsign, because: this.runwayBlocker() });
    this.final.push({ ...f, eta: this.sim.time + 360 });
  }

  private touchdown(f: GroundFinal, events: GroundEvent[]): void {
    const idx = this.final.indexOf(f);
    const plan = f.stand ? this.landingPlan(f.type, f.stand) : null;
    if (idx < 0) return;
    if (!plan) {
      this.goAround(f, events);
      return;
    }
    this.final.splice(idx, 1);
    this.decided.delete(f.callsign);
    this.committed.delete(f.callsign);
    this.lastLanded = f.callsign;
    const stand = f.stand!;
    const hold = this.map.holds.find((h) => h.id === plan.exitId)!;
    const mid = { x: (hold.a.x + hold.b.x) / 2, z: (hold.a.z + hold.b.z) / 2 };
    const lenM = sizeFor(f.type).len;
    this.sim.addOnPath(
      { callsign: f.callsign, type: f.type, kind: 'arrival', stand },
      plan.path,
      plan.kt,
      'rollout',
      {
        drive: {
          kind: 'rollout',
          a: -1.7,
          coast: 45 * KT,
          slowS: lenM + plan.turnOffS,
          holdS: lenM + plan.holdS,
          vmin: 15 * KT,
        } satisfies GroundDrive,
        holdCheck: { mid, away: this.awayFromRunway(mid) },
        vacating: true,
      },
    );
  }

  /** Tower: the first aircraft cleared to a runway hold lines up when the runway is free. */
  private tower(now: number): void {
    if (!this.runwayFree()) return;
    if (now - this.lastTakeoffAt < 90) return;
    const waiting = this.sim.aircraft
      .filter(
        (a) =>
          a.comms === 'tower' &&
          a.kind === 'departure' &&
          a.phase === 'taxi' &&
          a.waiting === 'runwayHold' &&
          a.goal?.kind === 'hold',
      )
      .sort((x, y) => (x.stoppedAt ?? Infinity) - (y.stoppedAt ?? Infinity) || x.id - y.id);
    for (const ac of waiting) {
      const holdId = ac.goal!.id;
      const hold = this.map.holds.find((h) => h.id === holdId);
      if (!hold || !canDepartFrom(this.map, this.rwy, this.rwyLenM, hold)) continue;
      if (this.final.some((f) => f.eta - now < 100)) return;
      const lp = lineUpPath(this.map, this.rwy, holdId);
      if (!lp) continue;
      if (this.startLineup(ac, lp)) return;
    }
  }

  private startLineup(ac: GroundAircraft, lp: P2[]): boolean {
    const path = lp.map((p) => ({ ...p }));
    let p = path[path.length - 1]!;
    // The take-off roll needs room past the hold: extend the centreline beyond the runway end.
    for (let i = 0; i < 40; i++) {
      p = add(p, mul(this.axis, 50));
      path.push({ ...p });
    }
    return this.sim.lineUp(ac.callsign, path, polyLength(lp));
  }

  /** Unit vector from the runway centreline out to `p`. */
  private awayFromRunway(p: P2): P2 {
    const along = Math.max(0, Math.min(this.rwyLenM, dot(sub(p, this.thr), this.axis)));
    const near = add(this.thr, mul(this.axis, along));
    const d = sub(p, near);
    const l = Math.hypot(d.x, d.z);
    return l > 0.01 ? unit(d) : { x: -this.axis.x, z: -this.axis.z };
  }

  /** Exits the landing roll can still make with 1.7 m/s^2 braking to 40 kt, nearest first; the last one always. */
  private exitsFor(kt: number): { id: string; along: number }[] {
    const v0 = kt * KT;
    const limit = 40 * KT;
    const ok = this.exits.filter(
      (e) => e.along > 380 && v0 * v0 - 2 * 1.7 * (e.along - 350) <= limit * limit,
    );
    return ok.length ? ok : this.exits.slice(-1);
  }

  /** Rollout path, exit choice, hold-line distance and speed for one arrival. */
  private landingPlan(type: string, stand: string): LandingPlan | null {
    const kt = TURBOPROPS.has(type) ? 105 : 135;
    const exits = this.exitsFor(kt);
    if (this.map.stands.find((s) => s.id === stand)?.area === 'Domestic') {
      // Only here is every branch of the exit tried: B's northern one leads straight onto H.
      const exit = exits.find((e) => e.id === DOMESTIC_EXIT);
      for (const ep of exit ? exitPaths(this.map, this.rwy, exit.id) : []) {
        const plan = this.planAlong(ep, exit!, kt, stand);
        if (this.reaches(plan, stand)) return plan;
      }
    }
    let first: LandingPlan | null = null;
    for (const exit of exits) {
      const ep = exitPath(this.map, this.rwy, exit.id);
      if (!ep) continue;
      const plan = this.planAlong(ep, exit, kt, stand);
      first ??= plan;
      // From some exits a stand lies behind the aircraft: then it rolls on to the next one.
      if (this.reaches(plan, stand)) return plan;
    }
    return first;
  }

  /** Whether there is a way to the stand from where the landing ends. */
  private reaches(plan: LandingPlan, stand: string): boolean {
    const end = plan.path[plan.path.length - 1]!;
    const before = plan.path[plan.path.length - 2]!;
    return taxiRoute(
      this.map,
      { pos: end, headingDeg: headingOf(sub(end, before)) },
      { to: { kind: 'stand', id: stand }, via: [] },
      this.airport.runways,
    ).ok;
  }

  private planAlong(ep: P2[], exit: { id: string; along: number }, kt: number, stand: string): LandingPlan {
    let turnIdx = 0;
    for (let i = 0; i < ep.length; i++) {
      if (Math.abs(alongRunway(this.rwy, ep[i]!).across) < 3) turnIdx = i;
      else break;
    }
    const turn = ep[turnIdx]!;
    const pts: P2[] = [{ x: this.thr.x + this.axis.x * 350, z: this.thr.z + this.axis.z * 350 }];
    for (let a = 390; a < exit.along; a += 40)
      pts.push({ x: this.thr.x + this.axis.x * a, z: this.thr.z + this.axis.z * a });
    pts.push({ ...turn });
    const turnOffS = polyLength(pts);
    for (let i = turnIdx; i < ep.length; i++) {
      const p = ep[i]!;
      const last = pts[pts.length - 1]!;
      if (dist(last, p) > 0.5) pts.push({ ...p });
    }
    const holdPt = pts[pts.length - 1]!;
    const holdS = polyLength(pts);
    const dirX = unit(sub(ep[ep.length - 1]!, ep[ep.length - 2]!));
    const cont = this.vacateContinuation(holdPt, dirX, exit.id, stand);
    for (const p of cont) {
      const last = pts[pts.length - 1]!;
      if (dist(last, p) > 0.5) pts.push({ ...p });
    }
    return { path: pts, exitId: exit.id, holdS, turnOffS, kt };
  }

  /**
   * From the hold line along the exit taxiway to the point where the nose is VACATE_GAP from the
   * centreline of the next named taxiway, the branch being the one towards the stand.
   */
  private vacateContinuation(holdPt: P2, dirX: P2, exitId: string, stand: string): P2[] {
    const hold = this.map.holds.find((h) => h.id === exitId);
    const exitRef = hold?.taxiway ?? '';
    const start = add(holdPt, mul(dirX, 1));
    const r = taxiRoute(
      this.map,
      { pos: start, headingDeg: headingOf(dirX) },
      { to: { kind: 'stand', id: stand }, via: [] },
      this.airport.runways,
    );
    if (r.ok) {
      const next = r.names.find((n) => n !== exitRef && !OUT_OF_PLAY.has(n));
      if (next) {
        // F counts as well: B's northern branch joins H, but runs close to F before that.
        const segs = [...this.taxiwaySegments(next), ...(next === 'F' ? [] : this.taxiwaySegments('F'))];
        if (segs.length) {
          const stop = this.pointGapBefore(r.points, segs);
          if (stop !== null) {
            // The ideal stop is VACATE_GAP short of the next taxiway; if the route from there
            // cannot reach the stand, stand a little earlier instead.
            for (let s = stop, n = 0; s >= 0 && n < 40; s -= 12, n++) {
              const { p, h } = this.pointAndHeading(r.points, s);
              const chk = taxiRoute(
                this.map,
                { pos: p, headingDeg: h },
                { to: { kind: 'stand', id: stand }, via: [] },
                this.airport.runways,
              );
              if (chk.ok) return cutPath(r.points, s);
            }
          }
        }
      }
    }
    return this.junctionContinuation(holdPt, exitRef);
  }

  /** Point and travel direction at distance `s` along a polyline. */
  private pointAndHeading(pts: readonly P2[], s: number): { p: P2; h: number } {
    let cum = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const d = dist(a, b);
      if (cum + d >= s || i === pts.length - 1) {
        const t = d ? Math.min(1, Math.max(0, (s - cum) / d)) : 0;
        return { p: { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }, h: headingOf(sub(b, a)) };
      }
      cum += d;
    }
    const last = pts[pts.length - 1]!;
    return { p: last, h: headingOf(sub(last, pts[pts.length - 2] ?? last)) };
  }

  /** Open edges of a named taxiway as segments. */
  private taxiwaySegments(ref: string): { a: P2; b: P2 }[] {
    const g = this.map.graph;
    const out: { a: P2; b: P2 }[] = [];
    for (let i = 0; i < g.nodes.length; i++)
      for (const e of g.adj[i]!)
        if (!e.closed && e.ref === ref) out.push({ a: g.nodes[i]!, b: g.nodes[e.to]! });
    return out;
  }

  /** First distance along `pts` where the point comes within VACATE_GAP of `segs`, walking away from them. */
  private pointGapBefore(pts: readonly P2[], segs: readonly { a: P2; b: P2 }[]): number | null {
    const dTo = (p: P2) => {
      let m = Infinity;
      for (const s of segs) m = Math.min(m, nearestOnSegment(p, s.a, s.b).d);
      return m;
    };
    let cum = 0;
    let prevD = dTo(pts[0]!);
    if (prevD <= VACATE_GAP) return 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const d = dist(a, b);
      const steps = Math.max(1, Math.ceil(d / 5));
      for (let k = 1; k <= steps; k++) {
        const p = { x: a.x + ((b.x - a.x) * k) / steps, z: a.z + ((b.z - a.z) * k) / steps };
        const dd = dTo(p);
        if (dd <= VACATE_GAP) {
          const t = (prevD - VACATE_GAP) / Math.max(1e-6, prevD - dd);
          return cum + (d * (k - 1)) / steps + (d / steps) * Math.max(0, Math.min(1, t));
        }
        prevD = dd;
      }
      cum += d;
    }
    return null;
  }

  /** Fallback: walk the exit taxiway to the junction with the next named taxiway. */
  private junctionContinuation(holdPt: P2, exitRef: string): P2[] {
    const g = this.map.graph;
    let start = -1;
    let bd = 25;
    for (let i = 0; i < g.nodes.length; i++) {
      if (!g.adj[i]!.length) continue;
      const d = dist(g.nodes[i]!, holdPt);
      if (d < bd) [bd, start] = [d, i];
    }
    if (start < 0) return [];
    const prev = new Map<number, number>([[start, -1]]);
    const queue = [start];
    let goal = -1;
    while (queue.length) {
      const u = queue.shift()!;
      const other = g.adj[u]!.some((e) => !e.closed && e.ref && e.ref !== exitRef && !OUT_OF_PLAY.has(e.ref));
      if (other && u !== start) {
        goal = u;
        break;
      }
      for (const e of g.adj[u]!) {
        if (e.closed || e.ref !== exitRef || prev.has(e.to)) continue;
        prev.set(e.to, u);
        queue.push(e.to);
      }
    }
    if (goal < 0) return [];
    const chain = [goal];
    let c = goal;
    while (c !== start) {
      c = prev.get(c)!;
      chain.unshift(c);
    }
    const pts: P2[] = [{ ...holdPt }];
    for (const n of chain) {
      const p = g.nodes[n]!;
      const last = pts[pts.length - 1]!;
      if (dist(last, p) > 0.5) pts.push({ ...p });
    }
    return cutPath(pts, Math.max(0, polyLength(pts) - VACATE_GAP));
  }
}
