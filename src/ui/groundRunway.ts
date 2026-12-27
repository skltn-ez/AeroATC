/** Pure runway 02 panel data for the ground control screen (no DOM). */
import type { GroundSimApi } from '../core/ground/types';

export interface RunwayBoardNext {
  callsign: string;
  type: string;
  stand: string | null;
  /** Time to go, m:ss. */
  inText: string;
  /** Under a minute to go. */
  soon: boolean;
}

export interface RunwayBoard {
  /** Plain words: Free, BHA555 landing, and so on. */
  state: string;
  tone: 'ok' | 'busy' | 'warn';
  /** The aircraft holding the runway, if one is. */
  by: string | null;
  /** At most three landings, soonest first. */
  next: RunwayBoardNext[];
}

/** How far ahead the panel looks, in seconds. */
const HORIZON = 360;
/** A landing this close while the runway is still being vacated is a warning. */
const WARN_IN = 90;

/** m:ss for a time to go, never negative. */
export function runwayClock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** What runway 02 is doing and who is next, for the panel above the arrivals. */
export function runwayBoard(sim: GroundSimApi): RunwayBoard {
  const rw = sim.runwayState?.() ?? { by: null, why: 'free' as const };
  const final = (sim.final ?? [])
    .map((f) => ({ ...f, inS: f.eta - sim.time }))
    .filter((f) => f.inS <= HORIZON)
    .sort((a, b) => a.inS - b.inS);

  const next: RunwayBoardNext[] = final.slice(0, 3).map((f) => ({
    callsign: f.callsign,
    type: f.type ?? '',
    stand: f.stand ?? null,
    inText: runwayClock(f.inS),
    soon: f.inS < 60,
  }));

  let state: string;
  switch (rw.why) {
    case 'free':
      state = 'Free';
      break;
    case 'landing':
      state = `${rw.by} landing`;
      break;
    case 'vacating':
      state = `${rw.by} still on the runway: taxi it in`;
      break;
    case 'lineup':
      state = `${rw.by} lining up`;
      break;
    case 'takeoff':
      state = `${rw.by} taking off`;
      break;
  }

  const warn = rw.why === 'vacating' && final.length > 0 && final[0]!.inS < WARN_IN;
  const tone: RunwayBoard['tone'] = warn ? 'warn' : rw.why === 'free' ? 'ok' : 'busy';

  return { state, tone, by: rw.by, next };
}
