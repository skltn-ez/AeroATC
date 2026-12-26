/**
 * Taxi network from the OSM taxiway and stand lines, and routes on it (scenery taxiing in the tower view).
 * No WebGL or DOM (runs in tests). World metres on the ground plane.
 */
import type { P2 } from './ground';
import { Rng, type PlannedDeparture, type Runway } from '../../core';
import { CLEAR, footprint, type Parked, type Stand } from './stands';
import { airframe, type Pose } from './math';
import { buildTaxiGraph, crossesRunway, nearestNode, route, type TaxiGraph } from '../../core/ground/graph';

export type { TaxiGraph };
export { buildTaxiGraph, crossesRunway, nearestNode, route };

const d2 = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.z - b.z);

// ------------------------------------------------------------------ moving along a path

/** A piece of a planned movement: from a to b between times t0 and t1, heading turning from h0 to h1. */
interface Step {
  a: P2;
  b: P2;
  t0: number;
  t1: number;
  h0: number;
  h1: number;
}

const TAXI_MS = 8; // about 15 kt
const PUSH_MS = 1.2;
const bearingOf = (a: P2, b: P2) => ((Math.atan2(b.x - a.x, -(b.z - a.z)) * 180) / Math.PI + 360) % 360;
const turnTo = (h0: number, h1: number) => ((((h1 - h0) % 360) + 540) % 360) - 180;

/** Round the corners: two passes of Chaikin's corner cutting (end points kept). */
export function smooth(pts: P2[]): P2[] {
  let p = pts;
  for (let k = 0; k < 2; k++) {
    if (p.length < 3) return p;
    const out = [p[0]!];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i]!;
      const b = p[i + 1]!;
      if (i > 0) out.push({ x: a.x * 0.75 + b.x * 0.25, z: a.z * 0.75 + b.z * 0.25 });
      if (i < p.length - 2) out.push({ x: a.x * 0.25 + b.x * 0.75, z: a.z * 0.25 + b.z * 0.75 });
    }
    out.push(p[p.length - 1]!);
    p = out;
  }
  return p;
}

/**
 * A movement as timed steps, built leg by leg. `taxi` drives forward along points (slower in turns and
 * near the end), `push` backs along points keeping the heading, `turn` turns on the spot, `wait` stands.
 */
export class Movement {
  steps: Step[] = [];
  constructor(
    public t: number,
    public pos: P2,
    public hdg: number,
  ) {}

  private add(b: P2, dt: number, h1: number) {
    this.steps.push({ a: this.pos, b, t0: this.t, t1: this.t + dt, h0: this.hdg, h1 });
    [this.pos, this.t, this.hdg] = [b, this.t + dt, h1];
  }
  wait(dt: number) {
    this.add(this.pos, dt, this.hdg);
    return this;
  }
  turn(to: number, degPerS = 6) {
    const d = Math.abs(turnTo(this.hdg, to));
    if (d > 1) this.add(this.pos, d / degPerS, this.hdg + turnTo(this.hdg, to));
    return this;
  }
  push(pts: P2[]) {
    for (const p of pts) {
      const l = d2(this.pos, p);
      if (l > 0.1) this.add(p, l / PUSH_MS, this.hdg);
    }
    return this;
  }
  taxi(pts: P2[], endSlow = true) {
    const path = smooth([this.pos, ...pts]);
    let left = path.slice(1).reduce((s, p, i) => s + d2(path[i]!, p), 0);
    for (let i = 1; i < path.length; i++) {
      const p = path[i]!;
      const l = d2(this.pos, p);
      if (l < 0.1) continue;
      const h = bearingOf(this.pos, p);
      // slow for the turn ahead: 15° of turn over the step halves the speed
      const next = path[i + 1];
      const bend = next ? Math.abs(turnTo(h, bearingOf(p, next))) : 0;
      let v = TAXI_MS / (1 + bend / 15);
      if (endSlow) v = Math.min(v, 1.5 + left * 0.08);
      // the nose swings onto the new direction fast but not instantly
      if (Math.abs(turnTo(this.hdg, h)) > 25) this.turn(h, 20);
      this.add(p, l / Math.max(1, v), this.hdg + turnTo(this.hdg, h));
      left -= l;
    }
    return this;
  }

  get end() {
    return this.t;
  }

  /** Position and heading at time t (held at the start before it, at the end after it). */
  at(t: number): { pos: P2; hdg: number } {
    const s = this.steps.find((x) => t < x.t1) ?? this.steps[this.steps.length - 1];
    if (!s) return { pos: this.pos, hdg: this.hdg };
    const f = Math.max(0, Math.min(1, (t - s.t0) / Math.max(1e-6, s.t1 - s.t0)));
    return {
      pos: { x: s.a.x + (s.b.x - s.a.x) * f, z: s.a.z + (s.b.z - s.a.z) * f },
      hdg: (((s.h0 + (s.h1 - s.h0) * f) % 360) + 360) % 360,
    };
  }
}

// ------------------------------------------------------------------ scenery traffic

/** An aircraft the sim is showing (only what the ground traffic needs). */
export interface SimTarget {
  id: number;
  kind: 'arrival' | 'departure';
  type: string;
  airline: string;
  pose: Pose;
}

export interface Ghost {
  id: number;
  type: string;
  airline: string;
  pose: Pose;
}

/**
 * At most this many arrivals stay parked at their stand (draw calls): when another parks, the oldest one out
 * of view goes. Up to twice as many while all of them are in view.
 */
const MAX_PARKED = 8;
/** A departure's engines start this long after the push (s). */
const START_S = 30;
/** Departures are timed to reach the queue this early (s): room for holding behind other traffic on the way. */
const SLACK_S = 60;
/** A taxiing aircraft holds for one this close ahead: half of both lengths plus this (m)... */
const GAP_M = 10;
/** ...within this distance either side of its path (m). */
const LANE_M = 20;
/** It gives up holding after this long in one movement (s): two that block each other can't lock up. */
const MAX_HOLD_S = 120;

interface Entry {
  id: number;
  type: string;
  airline: string;
  move: Movement;
  /** Its footprint, held on the stand until it leaves. */
  print?: P2[][];
  /** Departure: gone when the sim spawns it. */
  until?: number;
  key?: string;
  /** Departure: where it waits in the queue. */
  dest?: P2;
  /** Seconds spent holding for traffic ahead in this movement. */
  held: number;
}

const groundPose = (pos: P2, hdg: number): Pose => ({
  pos: { x: pos.x, y: 0, z: pos.z },
  headingDeg: hdg,
  pitchDeg: 0,
  gearDown: true,
  onGround: true,
  aglM: 0,
});

/**
 * Scenery taxiing in the tower view: arrivals that vacated taxi to a free stand and park there; planned
 * departures wait at a free stand, push back and taxi to the queue at the holding point, timed to get there
 * as the sim spawns them in their place. The sim never sees any of it.
 */
export class GroundTraffic {
  private entries: Entry[] = [];
  private last = new Map<number, SimTarget>();
  private nextId = -1;
  private rng = new Rng(4242);
  private skipped = new Set<string>();
  private lastT = -Infinity;
  /** Footprints taken: scenery parked aircraft first, then ours. */
  private prints: P2[][];
  /** Whether a ground point is in the camera's view: aircraft only appear and vanish out of it. */
  seen: (p: P2) => boolean = () => false;

  constructor(
    private graph: TaxiGraph,
    private stands: Stand[],
    private standNode: Map<Stand, number>,
    private standEntry: Map<Stand, number>,
    private fit: (s: Stand, type: string, airline: string, prints: P2[][]) => Parked | null,
    parked: Parked[],
    /** Runways in use: no scenery route crosses them. */
    private runways: Runway[] = [],
  ) {
    this.prints = parked.map((p) => footprint(p, CLEAR / 2));
  }

  /** Free stand for a type, picked at random among those a route reaches; with the parking spot. */
  private pickStand(type: string, ok: (s: Stand) => boolean): { stand: Stand; spot: Parked } | null {
    const order = this.stands.map((s) => [s, this.rng.next()] as const).sort((a, b) => a[1] - b[1]);
    for (const [s] of order) {
      const spot = this.fit(s, type, '', this.prints);
      if (spot && ok(s)) return { stand: s, spot };
    }
    return null;
  }

  private claim(spot: Parked): P2[][] {
    const fp = footprint(spot, CLEAR / 2);
    this.prints.push(fp);
    return [fp];
  }
  private release(e: Entry) {
    if (e.print) this.prints = this.prints.filter((p) => !e.print!.includes(p));
  }

  /** Arrival that just vacated at `from`: taxi to a stand, or nothing when none is free or reachable. */
  private arrive(t: number, a: SimTarget) {
    const from = { x: a.pose.pos.x, z: a.pose.pos.z };
    const start = nearestNode(this.graph, from);
    let path: P2[] | null = null;
    const pick = this.pickStand(a.type, (s) => {
      path = route(this.graph, start, this.standNode.get(s)!);
      // the first points are the exit it just left, next to its runway
      return !!path && !crossesRunway(path.slice(2), this.runways);
    });
    if (!pick || !path) return;
    const len = airframe(a.type).len;
    const pts = path as P2[];
    // stop with the nose gear on the mark: drop the points past the parking spot
    while (pts.length > 1 && d2(pts[pts.length - 2]!, pick.stand.stop) < 0.36 * len) pts.pop();
    pts[pts.length - 1] = { x: pick.spot.x, z: pick.spot.z };
    const move = new Movement(t, from, a.pose.headingDeg).taxi(pts).turn(pick.spot.headingDeg);
    const parkedNow = this.entries.filter((e) => e.until === undefined && e.move.end <= t);
    if (parkedNow.length >= MAX_PARKED) {
      const gone = parkedNow.find((e) => !this.seen(e.move.pos));
      if (gone) this.remove(gone);
      else if (parkedNow.length >= 2 * MAX_PARKED) this.remove(parkedNow[0]!);
    }
    this.entries.push({
      id: this.nextId--,
      type: a.type,
      airline: a.airline,
      move,
      print: this.claim(pick.spot),
      held: 0,
    });
  }

  /**
   * Planned departure: from a stand, timed to reach the queue SLACK_S before it is due. It appears where it
   * is now on that movement (at the stand, or on the way when the sim planned it late), which must be out of
   * view unless `anywhere`. None when no stand has a route: it just appears in the queue.
   */
  private plan(t: number, p: PlannedDeparture, tail: { pos: P2; face: number }, anywhere: boolean) {
    const end = nearestNode(this.graph, tail.pos);
    let move: Movement | null = null;
    const pick = this.pickStand(p.type, (s) => {
      const path = route(this.graph, this.standEntry.get(s)!, end);
      // the last points lead to the holding point, next to the runway
      if (!path || crossesRunway(path.slice(0, -3), this.runways)) return false;
      const spot = this.fit(s, p.type, p.airline, this.prints)!;
      const m = new Movement(0, { x: spot.x, z: spot.z }, spot.headingDeg)
        .push([...s.pts].reverse().filter((q) => d2(q, s.stop) > 0.36 * airframe(p.type).len + 1))
        .turn(bearingOf(s.pts[0]!, path[1] ?? tail.pos), 3)
        .wait(START_S)
        .taxi([...path.slice(1), tail.pos])
        .turn(tail.face);
      // shift so it reaches the queue just before the sim spawns it there
      const lead = p.at - SLACK_S - m.end;
      for (const st of m.steps) [st.t0, st.t1] = [st.t0 + lead, st.t1 + lead];
      if (!anywhere && this.seen(m.at(t).pos)) return false;
      move = m;
      return true;
    });
    if (!pick || !move) return false;
    this.entries.push({
      id: this.nextId--,
      type: p.type,
      airline: p.airline,
      move,
      print: this.claim(pick.spot),
      until: p.at,
      key: p.callsign + p.at,
      dest: tail.pos,
      held: 0,
    });
    return true;
  }

  /** The queue moved up after it got there: taxi up to the new tail. */
  private moveUp(t: number, e: Entry, tail: { pos: P2; face: number }) {
    const f = { x: Math.sin((tail.face * Math.PI) / 180), z: -Math.cos((tail.face * Math.PI) / 180) };
    const ahead = (tail.pos.x - e.dest!.x) * f.x + (tail.pos.z - e.dest!.z) * f.z;
    if (ahead < 5) return;
    const path = route(this.graph, nearestNode(this.graph, e.dest!), nearestNode(this.graph, tail.pos)) ?? [];
    e.move = new Movement(t, e.move.pos, e.move.hdg).taxi([...path.slice(1, -1), tail.pos]).turn(tail.face);
    e.dest = tail.pos;
    e.held = 0;
  }

  /**
   * Hold for traffic just ahead: push the rest of the movement back by the frame time. Of two that have each
   * other ahead (head-on, or crossing), the one that started later holds.
   */
  private giveWay(t: number, dt: number, targets: readonly SimTarget[]) {
    const now = this.entries.map((e) => {
      const s = e.move.steps.find((x) => t >= x.t0 && t < x.t1);
      const dir = s && { x: s.b.x - s.a.x, z: s.b.z - s.a.z };
      const l = dir ? Math.hypot(dir.x, dir.z) : 0;
      return {
        e,
        id: e.id,
        pos: e.move.at(t).pos,
        len: airframe(e.type).len,
        dir: l > 0.1 ? { x: dir!.x / l, z: dir!.z / l } : null,
      };
    });
    const others = [
      ...now,
      ...targets
        .filter((a) => a.pose.onGround)
        .map((a) => ({
          e: null,
          id: a.id,
          pos: { x: a.pose.pos.x, z: a.pose.pos.z },
          len: airframe(a.type).len,
          dir: null,
        })),
    ];
    type O = (typeof others)[number];
    const ahead = (a: O, b: O) => {
      if (!a.dir) return false;
      const r = { x: b.pos.x - a.pos.x, z: b.pos.z - a.pos.z };
      const along = r.x * a.dir.x + r.z * a.dir.z;
      return (
        along > 0 && along < (a.len + b.len) / 2 + GAP_M && Math.abs(r.x * a.dir.z - r.z * a.dir.x) < LANE_M
      );
    };
    for (const a of now) {
      if (!a.dir || a.e.held >= MAX_HOLD_S) continue;
      // sim aircraft (positive ids) never hold for scenery; ghost ids count down, so later ones are smaller
      const blocked = others.some((b) => b !== a && ahead(a, b) && !(b.e && ahead(b, a) && a.id > b.id));
      if (!blocked) continue;
      for (const st of a.e.move.steps) if (st.t1 > t - dt) [st.t0, st.t1] = [st.t0 + dt, st.t1 + dt];
      a.e.held += dt;
    }
  }

  private remove(e: Entry) {
    this.release(e);
    this.entries = this.entries.filter((x) => x !== e);
  }

  /**
   * One frame: `t` sim seconds, the sim's aircraft, its planned departures and the queue's tail.
   * Returns the scenery aircraft to draw.
   */
  update(
    t: number,
    targets: readonly SimTarget[],
    planned: readonly PlannedDeparture[],
    tail: { pos: P2; face: number } | null,
  ): Ghost[] {
    if (t < this.lastT) this.reset();
    const dt = Math.min(5, t - this.lastT);
    this.lastT = t;
    const now = new Set(targets.map((a) => a.id));
    for (const [id, a] of this.last)
      if (!now.has(id) && a.kind === 'arrival' && a.pose.onGround && a.pose.aglM < 1) this.arrive(t, a);
    this.last = new Map(targets.map((a) => [a.id, a]));

    const keys = new Set(planned.map((p) => p.callsign + p.at));
    for (const e of [...this.entries]) if (e.key && (t >= e.until! || !keys.has(e.key))) this.remove(e);
    if (tail)
      for (const p of planned) {
        const key = p.callsign + p.at;
        if (this.skipped.has(key) || this.entries.some((e) => e.key === key)) continue;
        if (!this.plan(t, p, tail, false) && !this.plan(t, p, tail, true)) this.skipped.add(key);
      }
    if (tail) for (const e of this.entries) if (e.dest && e.move.end <= t) this.moveUp(t, e, tail);
    if (dt > 0) this.giveWay(t, dt, targets);
    return this.entries.map((e) => {
      const { pos, hdg } = e.move.at(t);
      return { id: e.id, type: e.type, airline: e.airline, pose: groundPose(pos, hdg) };
    });
  }

  private reset() {
    for (const e of [...this.entries]) this.remove(e);
    this.last.clear();
    this.skipped.clear();
  }
}
