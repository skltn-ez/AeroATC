/** Pure strip-list, state-text and action-button logic for the ground control screen (no DOM). */
import type { GroundMap } from '../core/ground/map';
import type { GroundAircraft } from '../core/ground/types';

export type StripAction =
  | 'clearance'
  | 'startup'
  | 'pushNorth'
  | 'pushSouth'
  | 'taxi'
  | 'holdPosition'
  | 'continueTaxi'
  | 'giveWay'
  | 'contactTower'
  | 'towBack';

export interface StripLists {
  arrivals: Readonly<GroundAircraft>[];
  readyAtStand: Readonly<GroundAircraft>[];
  departuresTaxiing: Readonly<GroundAircraft>[];
}

/** True when the aircraft is on Ground frequency and waiting for a player instruction. */
export function isWaitingForPlayer(ac: Readonly<GroundAircraft>): boolean {
  if (ac.comms !== 'ground') return false;
  return (
    ac.waiting === 'clearance' ||
    ac.waiting === 'headOn' ||
    ac.waiting === 'told' ||
    ac.waiting === 'runwayHold'
  );
}

/** Format a wait duration in seconds as m:ss. */
export function formatWait(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function compareStrips(a: Readonly<GroundAircraft>, b: Readonly<GroundAircraft>, towerLast: boolean): number {
  if (towerLast) {
    const at = a.comms === 'tower' ? 1 : 0;
    const bt = b.comms === 'tower' ? 1 : 0;
    if (at !== bt) return at - bt;
  }
  const aw = isWaitingForPlayer(a) ? 1 : 0;
  const bw = isWaitingForPlayer(b) ? 1 : 0;
  if (aw !== bw) return bw - aw;
  if (aw && bw) {
    const as = a.stoppedAt ?? Infinity;
    const bs = b.stoppedAt ?? Infinity;
    if (as !== bs) return as - bs;
  }
  return a.id - b.id;
}

/** Group aircraft into the three strip lists and sort each list. */
export function categorizeStrips(aircraft: readonly Readonly<GroundAircraft>[]): StripLists {
  const arrivals: Readonly<GroundAircraft>[] = [];
  const readyAtStand: Readonly<GroundAircraft>[] = [];
  const departuresTaxiing: Readonly<GroundAircraft>[] = [];

  for (const ac of aircraft) {
    if (ac.kind === 'arrival') {
      if (ac.phase !== 'parked') arrivals.push(ac);
    } else if (ac.phase === 'parked') {
      if (ac.comms === 'ground') readyAtStand.push(ac);
    } else {
      departuresTaxiing.push(ac);
    }
  }

  arrivals.sort((a, b) => compareStrips(a, b, false));
  readyAtStand.sort((a, b) => compareStrips(a, b, false));
  departuresTaxiing.sort((a, b) => compareStrips(a, b, true));

  return { arrivals, readyAtStand, departuresTaxiing };
}

/** Short route summary shown on a strip: "→ 5" or "stand 5 → L". */
export function stripRouteText(ac: Readonly<GroundAircraft>): string {
  if (ac.kind === 'arrival') {
    return `\u2192 ${ac.stand ?? ac.goal?.id ?? '?'}`;
  }
  if (ac.stand) {
    const from = `stand ${ac.stand}`;
    return ac.goal ? `${from} \u2192 ${ac.goal.id}` : from;
  }
  if (ac.goal) return `\u2192 ${ac.goal.id}`;
  if (ac.comms === 'tower') return 'with Tower';
  return 'on the taxiway';
}

/** One-line state description in plain words for a strip. */
export function stripStateText(ac: Readonly<GroundAircraft>): string {
  if (ac.waiting === 'headOn') {
    return ac.waitingFor ? `head-on with ${ac.waitingFor}` : 'head-on';
  }
  if (ac.comms === 'tower') {
    if (ac.phase === 'lineup') return 'lining up';
    if (ac.phase === 'takeoff') return 'taking off';
    return 'with Tower';
  }
  if (ac.phase === 'rollout') return 'landing roll';
  if (ac.phase === 'vacating') return 'vacating runway';
  if (ac.phase === 'tow') return 'towing back';
  if (ac.phase === 'pushback') return 'pushing back';
  if (ac.phase === 'parked') {
    if (ac.kind === 'departure') {
      if (ac.started) return 'start-up approved';
      if (ac.cleared) return 'route cleared';
      return 'waiting for you';
    }
    return 'parked';
  }

  // phase === 'taxi'
  if (ac.waiting === 'told') {
    return ac.holdShort ? `holding short of ${ac.holdShort}` : 'holding position';
  }
  if (ac.waiting === 'runwayHold') {
    return ac.goal ? `holding short of ${ac.goal.id}` : 'at runway hold';
  }
  if (ac.waiting === 'giveWay') {
    return ac.waitingFor ? `giving way to ${ac.waitingFor}` : 'giving way';
  }
  if (ac.waiting === 'traffic') {
    return ac.waitingFor ? `behind ${ac.waitingFor}` : 'behind traffic';
  }
  if (ac.waiting === 'clearance') {
    return 'waiting for you';
  }
  if (ac.via.length > 0) return `taxi via ${ac.via.join(', ')}`;
  if (ac.goal) return `taxi to ${ac.goal.id}`;
  return 'taxiing';
}

/** Action buttons that make sense for the selected aircraft right now. */
export function availableActions(ac: Readonly<GroundAircraft>, map: GroundMap): StripAction[] {
  if (ac.comms !== 'ground') return [];
  if (ac.waiting === 'headOn') return ['taxi', 'towBack'];

  const actions: StripAction[] = [];
  if (ac.kind === 'departure' && ac.phase === 'parked') {
    if (!ac.cleared) {
      actions.push('clearance');
      return actions;
    }
    if (!ac.started) {
      actions.push('startup');
      return actions;
    }
    const stand = ac.stand ? map.stands.find((s) => s.id === ac.stand) : undefined;
    if (stand?.pushback) {
      // Runway 02 is in use: facing north there is no way to its holding points.
      actions.push('pushSouth');
    } else {
      actions.push('taxi');
    }
    return actions;
  }

  if (ac.phase === 'vacating') {
    actions.push('taxi');
    return actions;
  }

  if (ac.phase === 'taxi') {
    actions.push('taxi');
    if (ac.waiting !== 'told' && ac.waiting !== 'runwayHold' && ac.waiting !== 'clearance') {
      actions.push('holdPosition');
    }
    if (ac.waiting === 'told' || ac.waiting === 'giveWay') {
      actions.push('continueTaxi');
    }
    if (ac.waiting !== 'runwayHold') {
      actions.push('giveWay');
    }
    if (ac.kind === 'departure' && ac.waiting === 'runwayHold') {
      actions.push('contactTower');
    }
  }

  return actions;
}
