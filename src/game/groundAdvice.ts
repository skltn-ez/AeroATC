/**
 * Ground control: what the player should do next for each aircraft, pure logic (no DOM, no RNG, no Date).
 */
import type { Runway } from '../core/airport/types';
import { nearestNode, namesAlong, routeNodes, type P2 } from '../core/ground/graph';
import type { GroundMap } from '../core/ground/map';
import { taxiRoute } from '../core/ground/taxiRoute';
import type { Facing, GroundAircraft, GroundCommand } from '../core/ground/types';

/** The node of a hold is the graph node nearest the middle of its line. */
function holdNode(map: Pick<GroundMap, 'graph' | 'holds'>, id: string): number | null {
  const h = map.holds.find((x) => x.id === id);
  if (!h) return null;
  return nearestNode(map.graph, { x: (h.a.x + h.b.x) / 2, z: (h.a.z + h.b.z) / 2 });
}

/**
 * Shortest open route from near `from` to the goal, as taxiway names.
 * Returns [] when no route exists or the goal is a stand with no graph entry.
 * With a heading, use the directed router so the aircraft does not need a U-turn; runways are avoided.
 */
export function shortestVia(
  map: GroundMap,
  from: P2,
  goal: { kind: 'stand' | 'hold'; id: string },
  headingDeg?: number,
  runways?: Runway[],
): string[] {
  if (headingDeg !== undefined) {
    const route = taxiRoute(map, { pos: from, headingDeg }, { to: goal, via: [] }, runways ?? []);
    return route.ok ? route.names : [];
  }

  const startNode = nearestNode(map.graph, from);
  if (startNode < 0) return [];

  let endNode: number | null = null;
  if (goal.kind === 'hold') {
    endNode = holdNode(map, goal.id);
  } else {
    const stand = map.stands.find((s) => s.id === goal.id);
    if (stand) endNode = map.standNode.get(stand) ?? null;
  }

  if (endNode === null || endNode < 0) return [];

  const nodes = routeNodes(map.graph, startNode, endNode);
  if (!nodes) return [];

  return namesAlong(map.graph, nodes);
}

/** Options for `nextCommand`. */
export interface NextCommandOptions {
  /** The runway hold taxiway name to send departures to (e.g. 'L'). */
  departureHold: string;
  /** How the aircraft faces after pushback: 'north' (towards runway 20) or 'south' (towards runway 02). */
  facing?: Facing;
  /** Runways in play, so routes do not cross them. */
  runways?: Runway[];
  /**
   * Other aircraft currently in play. Used to avoid sending aircraft into each other
   * and to decide who backs up in a head-on.
   */
  others?: readonly Readonly<GroundAircraft>[];
  /** The shortest way an aircraft could be given now (GroundSimApi.wayNames). */
  wayNames?: (callsign: string, to: { kind: 'hold' | 'stand'; id: string }) => string[];
  /** Arrivals on final; eta in seconds from now. */
  final?: readonly { callsign: string; eta: number }[];
}

function headingVecP2(deg: number): P2 {
  const r = (deg * Math.PI) / 180;
  return { x: Math.sin(r), z: -Math.cos(r) };
}

function northOf(p: P2, runwayHeadingDeg: number): number {
  const h = headingVecP2(runwayHeadingDeg);
  return p.x * h.x + p.z * h.z;
}

function runwayHeading(opts: NextCommandOptions): number {
  return opts.runways?.[0]?.heading ?? 22;
}

function goalPos(map: GroundMap, ac: Readonly<GroundAircraft>, id: string): P2 {
  const stand = map.stands.find((s) => s.id === id);
  if (stand) return stand.stop;
  const hold = map.holds.find((h) => h.id === id);
  return hold ? { x: (hold.a.x + hold.b.x) / 2, z: (hold.a.z + hold.b.z) / 2 } : ac.pos;
}

function acWay(map: GroundMap, ac: Readonly<GroundAircraft>, opts: NextCommandOptions): 'north' | 'south' {
  const hdg = runwayHeading(opts);
  if (ac.kind === 'departure') return 'south';
  const goal = ac.goal?.kind === 'stand' ? ac.goal.id : (ac.stand ?? '');
  return northOf(goalPos(map, ac, goal), hdg) < northOf(ac.pos, hdg) ? 'south' : 'north';
}

function isMovingOnLane(ac: Readonly<GroundAircraft>): boolean {
  return (
    ac.comms === 'ground' &&
    ac.waiting !== 'runwayHold' &&
    (ac.phase === 'pushback' || (ac.phase === 'taxi' && (ac.goal !== null || ac.kind === 'departure')))
  );
}

function conflictWith(
  ac: Readonly<GroundAircraft>,
  other: Readonly<GroundAircraft>,
  map: GroundMap,
  opts: NextCommandOptions,
): boolean {
  if (other.callsign === ac.callsign) return false;
  if (!isMovingOnLane(other)) return false;
  const w = acWay(map, ac, opts);
  const ow = acWay(map, other, opts);
  if (ow === w) return false;
  const hdg = runwayHeading(opts);
  const [s, n] = w === 'south' ? [ac, other] : [other, ac];
  return northOf(s.pos, hdg) > northOf(n.pos, hdg) - 60;
}

function blockingOther(
  ac: Readonly<GroundAircraft>,
  map: GroundMap,
  opts: NextCommandOptions,
): Readonly<GroundAircraft> | null {
  for (const other of opts.others ?? []) {
    if (conflictWith(ac, other, map, opts)) return other;
  }
  return null;
}

function taxiwayNameAt(map: GroundMap, p: P2): string | null {
  let bestD = Infinity;
  let best: string | null = null;
  for (let i = 0; i < map.graph.nodes.length; i++) {
    for (const e of map.graph.adj[i]!) {
      if (!e.ref || e.to <= i) continue;
      const a = map.graph.nodes[i]!;
      const b = map.graph.nodes[e.to]!;
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const l2 = abx * abx + abz * abz;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.z - a.z) * abz) / l2)) : 0;
      const d = Math.hypot(p.x - (a.x + abx * t), p.z - (a.z + abz * t));
      if (d < bestD) {
        bestD = d;
        best = e.ref;
      }
    }
  }
  return bestD <= 20 ? best : null;
}

function arrivalBlocking(
  opts: NextCommandOptions,
): { callsign: string; reason: 'landing' | 'onRunway' | 'vacating' } | null {
  for (const f of opts.final ?? []) {
    if (f.eta < 60) return { callsign: f.callsign, reason: 'landing' };
  }
  for (const a of opts.others ?? []) {
    if (a.phase === 'rollout') return { callsign: a.callsign, reason: 'onRunway' };
    if (a.phase === 'vacating') return { callsign: a.callsign, reason: 'vacating' };
  }
  return null;
}

function hasSomeoneBehind(
  ac: Readonly<GroundAircraft>,
  others: readonly Readonly<GroundAircraft>[],
): boolean {
  const hdg = (ac.headingDeg * Math.PI) / 180;
  const fx = Math.sin(hdg);
  const fz = -Math.cos(hdg);
  for (const o of others) {
    if (o.callsign === ac.callsign) continue;
    if (o.comms !== 'ground') continue;
    const dx = o.pos.x - ac.pos.x;
    const dz = o.pos.z - ac.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 150 || dist < 1) continue;
    const dotp = dx * fx + dz * fz;
    if (dotp < -5) return true;
  }
  return false;
}

/** Who backs up in a head-on. */
function headOnBacksUp(ac: Readonly<GroundAircraft>, others?: readonly Readonly<GroundAircraft>[]): boolean {
  if (!others) return true;
  const other = others.find(
    (o) => o.id !== ac.id && (o.callsign === ac.waitingFor || String(o.id) === ac.waitingFor),
  );
  if (!other) return true;
  const meBehind = hasSomeoneBehind(ac, others);
  const otherBehind = hasSomeoneBehind(other, others);
  if (meBehind !== otherBehind) return !meBehind;
  // Both or neither: the departure backs up; if same kind, lower id is stable.
  if (ac.kind !== other.kind) return ac.kind === 'departure';
  return ac.id < other.id;
}

function departureTaxiVia(
  map: GroundMap,
  ac: Readonly<GroundAircraft>,
  to: { kind: 'hold' | 'stand'; id: string },
  opts: NextCommandOptions,
): string[] {
  // The simulation knows the way out of a stand.
  const names = opts.wayNames?.(ac.callsign, to);
  if (names?.length) return names;
  let via = shortestVia(map, ac.pos, to, ac.headingDeg, opts.runways);
  if (via.length === 0) via = shortestVia(map, ac.pos, to);
  return via;
}

function takenStand(ac: Readonly<GroundAircraft>, opts: NextCommandOptions): string | null {
  if (ac.kind !== 'arrival') return null;
  if (!((ac.phase === 'vacating' || ac.phase === 'taxi') && ac.waiting === 'clearance')) return null;
  if (!ac.stand) return null;
  const taken = (opts.others ?? []).some((o) => o.callsign !== ac.callsign && o.stand === ac.stand);
  return taken ? ac.stand : null;
}

function baseCommand(
  map: GroundMap,
  ac: Readonly<GroundAircraft>,
  opts: NextCommandOptions,
): GroundCommand | null {
  if (ac.comms !== 'ground') return null;
  if (
    ac.phase === 'rollout' ||
    ac.phase === 'lineup' ||
    ac.phase === 'takeoff' ||
    ac.phase === 'pushback' ||
    ac.phase === 'tow'
  )
    return null;

  // --- Arrivals ---
  if (ac.kind === 'arrival') {
    if ((ac.phase === 'vacating' || ac.phase === 'taxi') && ac.waiting === 'clearance') {
      if (!ac.stand) return null;
      if (takenStand(ac, opts)) return null;
      const via = shortestVia(map, ac.pos, { kind: 'stand', id: ac.stand }, ac.headingDeg, opts.runways);
      return { type: 'taxi', to: { kind: 'stand', id: ac.stand }, via };
    }
  } else {
    // --- Departures ---
    if (ac.phase === 'parked') {
      if (!ac.cleared) {
        return { type: 'clearance' };
      }
      if (!ac.started) {
        return { type: 'startup' };
      }
      const stand = map.stands.find((s) => s.id === ac.stand);
      if (stand?.pushback) {
        return { type: 'pushback', facing: opts.facing ?? 'south' };
      }
      const to = { kind: 'hold' as const, id: opts.departureHold };
      return { type: 'taxi', to, via: departureTaxiVia(map, ac, to, opts) };
    }

    if (ac.phase === 'taxi' && ac.waiting === 'clearance') {
      const to = { kind: 'hold' as const, id: opts.departureHold };
      let via = shortestVia(map, ac.pos, to, ac.headingDeg, opts.runways);
      if (via.length === 0) via = shortestVia(map, ac.pos, to);
      return { type: 'taxi', to, via };
    }

    if (ac.waiting === 'runwayHold') {
      return { type: 'contactTower' };
    }
  }

  if (ac.waiting === 'told') {
    return { type: 'continueTaxi' };
  }

  if (ac.waiting === 'headOn') {
    if (headOnBacksUp(ac, opts.others)) return { type: 'towBack' };
    return null;
  }

  return null;
}

function isNewEntryMove(ac: Readonly<GroundAircraft>, cmd: GroundCommand): boolean {
  if (cmd.type === 'pushback') return true;
  if (cmd.type !== 'taxi') return false;
  // Taxi from a parked stand or from vacating/clearance is entering the lane.
  if (ac.kind === 'departure' && ac.phase === 'parked') return true;
  if (ac.kind === 'departure' && ac.phase === 'taxi' && ac.waiting === 'clearance') return true;
  if (ac.kind === 'arrival' && (ac.phase === 'vacating' || ac.phase === 'taxi') && ac.waiting === 'clearance')
    return true;
  return false;
}

function isDepartureStart(ac: Readonly<GroundAircraft>, cmd: GroundCommand): boolean {
  if (ac.kind !== 'departure') return false;
  return cmd.type === 'pushback' || (cmd.type === 'taxi' && ac.phase === 'parked');
}

/** Why the player should wait before moving this aircraft, or null. */
export function adviceWait(
  map: GroundMap,
  ac: Readonly<GroundAircraft>,
  opts: NextCommandOptions,
): string | null {
  const stand = takenStand(ac, opts);
  if (stand) return `Stand ${stand} is taken: give it another stand.`;

  const cmd = baseCommand(map, ac, opts);
  if (!cmd) return null;
  if (!isNewEntryMove(ac, cmd)) return null;

  if (isDepartureStart(ac, cmd)) {
    const block = arrivalBlocking(opts);
    if (block) {
      if (block.reason === 'landing') return `Wait: ${block.callsign} is about to land.`;
      if (block.reason === 'onRunway') return `Wait: ${block.callsign} is still on the runway.`;
      return `Wait: ${block.callsign} is vacating the runway.`;
    }
  }

  const other = blockingOther(ac, map, opts);
  if (other) {
    const name = taxiwayNameAt(map, other.pos) ?? taxiwayNameAt(map, ac.pos);
    if (name) return `Wait: ${other.callsign} is coming the other way on ${name}.`;
    return `Wait: ${other.callsign} is coming the other way.`;
  }

  return null;
}

/**
 * What Ground should say next to this aircraft, or null when there is nothing to do now.
 */
export function nextCommand(
  map: GroundMap,
  ac: Readonly<GroundAircraft>,
  opts: NextCommandOptions,
): GroundCommand | null {
  const cmd = baseCommand(map, ac, opts);
  if (!cmd) return null;
  if (!isNewEntryMove(ac, cmd)) return cmd;

  if (isDepartureStart(ac, cmd)) {
    if (arrivalBlocking(opts)) return null;
  }
  if (blockingOther(ac, map, opts)) return null;

  return cmd;
}

/**
 * How urgent it is to deal with this aircraft: seconds waiting plus bonuses.
 * 0 means nothing is wanted from the player right now.
 */
export function urgency(ac: Readonly<GroundAircraft>, now: number): number {
  if (ac.waiting !== 'clearance' && ac.waiting !== 'runwayHold' && ac.waiting !== 'headOn') return 0;
  const waited = ac.stoppedAt != null ? now - ac.stoppedAt : 0;
  const bonus = ac.kind === 'arrival' && ac.phase === 'vacating' ? 60 : ac.waiting === 'headOn' ? 300 : 0;
  return waited + bonus;
}

/**
 * The aircraft most needing attention, or null if none have waiting work.
 * Ties are broken by lower aircraft id.
 */
export function nextUp(list: readonly Readonly<GroundAircraft>[], now: number): GroundAircraft | null {
  let best: GroundAircraft | null = null;
  let bestScore = -1;
  for (const ac of list) {
    const s = urgency(ac, now);
    if (s > 0 && (bestScore < 0 || s > bestScore || (s === bestScore && ac.id < best!.id))) {
      best = ac as GroundAircraft;
      bestScore = s;
    }
  }
  return best;
}
