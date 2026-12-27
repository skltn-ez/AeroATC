/**
 * Ground control: the shapes shared by the simulation (src/core/ground), the phraseology and the screen.
 * Distances are metres on the ground plane (P2), speeds knots, headings degrees true, times seconds.
 */
import type { P2 } from './graph';

/** Which way along the runway: 'south' is towards the 02 end, 'north' towards the 20 end. */
export type Facing = 'north' | 'south';

/** Where a taxi clearance ends: a stand, a runway hold or an intermediate hold, by its id on the map. */
export interface TaxiGoal {
  kind: 'stand' | 'hold';
  id: string;
}

/** The only way to change a ground aircraft from outside the core. */
export type GroundCommand =
  /** Route clearance to the destination in the flight plan. */
  | { type: 'clearance' }
  | { type: 'startup' }
  /** `facing`: which way the nose points afterwards; the pilot asks when it is left out. */
  | { type: 'pushback'; facing?: Facing }
  /** `via`: taxiway names in order; empty = the pilot takes the shortest way. */
  | { type: 'taxi'; to: TaxiGoal; via: string[]; holdShort?: string }
  /** Stop before an intermediate hold (P1) or before a taxiway (F) on the way. */
  | { type: 'holdShort'; of: string }
  /** Stop where you are. */
  | { type: 'holdPosition' }
  /** Go on after 'holdPosition', 'holdShort' or 'giveWay'. */
  | { type: 'continueTaxi' }
  /** Wait until the other aircraft has passed. */
  | { type: 'giveWay'; to: string }
  /** Hand over to Tower. */
  | { type: 'contactTower' }
  /** A tug pulls the aircraft back to clear a jam (a game action, not a phrase). */
  | { type: 'towBack' }
  | { type: 'sayAgain' }
  /** "Standby": wait, I will call you. No state change. */
  | { type: 'standby' };

export type GroundPhase =
  /** Landing roll, Tower's. */
  | 'rollout'
  /** Coming off the runway, up to the first taxiway. */
  | 'vacating'
  /** On the taxiways, moving or stopped. */
  | 'taxi'
  | 'parked'
  | 'pushback'
  /** Being pulled back to clear a jam. */
  | 'tow'
  /** Tower's: from the runway hold onto the runway. */
  | 'lineup'
  | 'takeoff';

/** Why an aircraft that has somewhere to go stands still. */
export type WaitReason =
  /** At the end of its clearance, or it has none. */
  | 'clearance'
  /** Told to hold position or to hold short. */
  | 'told'
  /** At a runway hold, waiting for Tower. */
  | 'runwayHold'
  /** Behind or beside other traffic; goes on by itself. */
  | 'traffic'
  /** Giving way as told. */
  | 'giveWay'
  /** Nose to nose: nobody can go on without help. */
  | 'headOn';

export interface GroundAircraft {
  id: number;
  callsign: string;
  type: string;
  kind: 'arrival' | 'departure';
  phase: GroundPhase;
  /** Whose frequency it is on. */
  comms: 'none' | 'ground' | 'tower';
  /** The nose. */
  pos: P2;
  headingDeg: number;
  speedKt: number;
  /** The stand it is on, or going to; null when none is given yet. */
  stand: string | null;
  /** Departures: what Ground has given so far. */
  cleared: boolean;
  started: boolean;
  destination?: string;
  /** What it was last cleared to, and the taxiway names of the way there. */
  goal: TaxiGoal | null;
  via: string[];
  /** The way still ahead of the nose, first point = the nose; empty when it has none. */
  ahead: P2[];
  /** Where it will stop first, when that is before the goal ("P1", "F"). */
  holdShort: string | null;
  waiting: WaitReason | null;
  /** The aircraft it waits for ('traffic', 'giveWay', 'headOn'). */
  waitingFor: string | null;
  /** Since when it has stood still with somewhere to go, or null (for delays). */
  stoppedAt: number | null;
}

/** Why a command can't be done; `text` is what the pilot answers, without the callsign. */
export type GroundRefusal = { ok: false; text: string };
export type GroundResult = { ok: true } | GroundRefusal;

export type GroundEvent =
  /** The pilot calls Ground: off the runway, or ready at the stand. */
  | {
      type: 'call';
      ac: GroundAircraft;
      what: 'vacated' | 'clearance' | 'startup' | 'pushback' | 'taxi' | 'holding';
    }
  /** The whole aircraft is past the runway hold. */
  | { type: 'runwayVacated'; ac: GroundAircraft }
  | { type: 'parked'; ac: GroundAircraft }
  | { type: 'headOn'; a: GroundAircraft; b: GroundAircraft }
  | { type: 'pushed'; ac: GroundAircraft }
  | { type: 'takeoff'; ac: GroundAircraft }
  | { type: 'goAround'; callsign: string; because: string }
  | { type: 'removed'; ac: GroundAircraft };

/** Who holds runway 02 and why. */
export interface RunwayState {
  /** The aircraft, or null when the runway is free. */
  by: string | null;
  why: 'free' | 'landing' | 'vacating' | 'lineup' | 'takeoff';
}

/** What the screen and the session may use of the simulation. */
export interface GroundSimApi {
  readonly time: number;
  readonly aircraft: readonly Readonly<GroundAircraft>[];
  /** Arrivals on final, if the sim knows about them; eta is the sim time of touchdown. */
  readonly final?: readonly { callsign: string; eta: number; type?: string; stand?: string | null }[];
  /** Who is on the runway now, if the sim knows. */
  runwayState?(): RunwayState;
  /** The way it would take on this clearance if given now. */
  previewWay?(
    callsign: string,
    to: TaxiGoal,
    via: readonly string[],
    holdShort?: string,
  ): { ok: true; points: P2[] } | { ok: false; text: string };
  /** The way as far as it is given, before a goal is picked; null when nothing can be reached. */
  previewVia?(callsign: string, via: readonly string[]): P2[] | null;
  /** The taxiway names of the shortest way it could be given now, or none. */
  wayNames?(callsign: string, to: TaxiGoal): string[];
  command(callsign: string, cmd: GroundCommand): GroundResult;
  /** One tick of 0.5 s. */
  step(): GroundEvent[];
}
