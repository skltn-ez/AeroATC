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
   * Other aircraft currently in play. Used to decide who backs up first in a head-on.
   * Each element is a `Readonly<GroundAircraft>`.
   */
  others?: readonly Readonly<GroundAircraft>[];
}

/** Who backs up in a head-on: without the other aircraft, this one does; otherwise the lower id. */
function headOnBacksUp(ac: Readonly<GroundAircraft>, others?: readonly Readonly<GroundAircraft>[]): boolean {
  if (!others) return true;
  const other = others.find(
    (o) => o.id !== ac.id && (o.callsign === ac.waitingFor || String(o.id) === ac.waitingFor),
  );
  return !other || ac.id < other.id;
}

/**
 * What Ground should say next to this aircraft, or null when there is nothing to do now.
 */
export function nextCommand(
  map: GroundMap,
  ac: Readonly<GroundAircraft>,
  opts: NextCommandOptions,
): GroundCommand | null {
  // Only aircraft on Ground frequency in ground-control phases need Ground's attention
  if (ac.comms !== 'ground') return null;
  if (ac.phase === 'rollout' || ac.phase === 'lineup' || ac.phase === 'takeoff' || ac.phase === 'pushback' || ac.phase === 'tow')
    return null;

  // --- Arrivals ---
  if (ac.kind === 'arrival') {
    // Vacating the runway onto the taxiways, or already taxiing, waiting for a clearance
    if ((ac.phase === 'vacating' || ac.phase === 'taxi') && ac.waiting === 'clearance') {
      if (!ac.stand) return null;
      const via = shortestVia(map, ac.pos, { kind: 'stand', id: ac.stand }, ac.headingDeg, opts.runways);
      return { type: 'taxi', to: { kind: 'stand', id: ac.stand }, via };
    }
  } else {
    // --- Departures ---
    // Parked: needs clearance first, then startup, then pushback or taxi
    if (ac.phase === 'parked') {
      if (!ac.cleared) {
        return { type: 'clearance' };
      }
      if (!ac.started) {
        return { type: 'startup' };
      }
      // Started but still on the stand
      const stand = map.stands.find((s) => s.id === ac.stand);
      if (stand?.pushback) {
        return { type: 'pushback', facing: opts.facing ?? 'south' };
      }
      // No pushback needed: taxi straight to the runway hold
      const via = shortestVia(map, ac.pos, { kind: 'hold', id: opts.departureHold }, ac.headingDeg, opts.runways);
      return { type: 'taxi', to: { kind: 'hold', id: opts.departureHold }, via };
    }

    // Taxiing: needs a destination clearance
    if (ac.phase === 'taxi' && ac.waiting === 'clearance') {
      const via = shortestVia(map, ac.pos, { kind: 'hold', id: opts.departureHold }, ac.headingDeg, opts.runways);
      return { type: 'taxi', to: { kind: 'hold', id: opts.departureHold }, via };
    }

    // At the runway hold, waiting for Tower
    if (ac.waiting === 'runwayHold') {
      return { type: 'contactTower' };
    }
  }

  // Told to hold position or hold short: applies to both arrivals and departures
  if (ac.waiting === 'told') {
    return { type: 'continueTaxi' };
  }

  // Nose-to-nose: of the pair, only the lower-id aircraft backs up
  if (ac.waiting === 'headOn') {
    if (headOnBacksUp(ac, opts.others)) return { type: 'towBack' };
    return null;
  }

  return null;
}

/**
 * How urgent it is to deal with this aircraft: seconds waiting plus bonuses.
 * 0 means nothing is wanted from the player right now.
 */
export function urgency(ac: Readonly<GroundAircraft>, now: number): number {
  if (ac.waiting !== 'clearance' && ac.waiting !== 'runwayHold' && ac.waiting !== 'headOn') return 0;
  const waited = ac.stoppedAt != null ? now - ac.stoppedAt : 0;
  const bonus =
    ac.kind === 'arrival' && ac.phase === 'vacating' ? 60 : ac.waiting === 'headOn' ? 300 : 0;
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
