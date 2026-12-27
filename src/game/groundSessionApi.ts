/** Ground control: what the screen may use of a running game (GroundSession). */
import type { GroundAircraft, GroundCommand, GroundEvent, GroundSimApi } from '../core/ground/types';
import type { Issue } from '../phraseology/parser';
import type { Frequency } from '../radio/frequency';

export interface GroundLogYou {
  kind: 'you';
  id: number;
  time: number;
  text: string;
  callsign: string | null;
  /** Short labels of what was understood ("TAXI L via F P"). */
  chips: string[];
  issues: Issue[];
  understood: boolean;
  /** The correct phrase, when the player's differed. */
  expected?: string;
}
export interface GroundLogPilot {
  kind: 'pilot';
  id: number;
  time: number;
  callsign: string;
  text: string;
  speech: string;
}
export interface GroundLogSystem {
  kind: 'system';
  id: number;
  time: number;
  text: string;
  tone: 'info' | 'good' | 'warn' | 'bad';
}
export type GroundLogEntry = GroundLogYou | GroundLogPilot | GroundLogSystem;

export interface GroundStats {
  arrivals: number;
  departures: number;
  headOns: number;
  towBacks: number;
  /** Landings that had to go around because the runway was still occupied. */
  goArounds: number;
  /** Seconds aircraft stood waiting for the player, all together. */
  waitedS: number;
  phraseSum: number;
  phraseCount: number;
  readbackErrors: number;
  readbackCaught: number;
  /** Not caught in time. An error still open is in neither, so the score doesn't give it away. */
  readbackMissed: number;
}

export interface GroundSessionApi {
  readonly sim: GroundSimApi;
  readonly mode: 'beginner' | 'pro';
  readonly radio: Frequency;
  readonly log: readonly GroundLogEntry[];
  readonly stats: Readonly<GroundStats>;
  readonly score: number;
  /** Local time at Kathmandu, hh:mm:ss. */
  readonly clock: string;
  /** Local time at Kathmandu for a sim time, hh:mm:ss. */
  clockAt(simTime: number): string;
  readonly station: { name: string; mhz: string };
  /** Readback errors the player did not catch, for the debrief. */
  readonly readbackMisses: readonly { time: number; callsign: string; detail: string }[];
  paused: boolean;
  speed: number;
  readonly finished: boolean;
  /** Selected aircraft. */
  selected: string | null;
  /** Callsign just recognised while the player is still talking. */
  heard: string | null;
  /** Bumps on every change the panels re-render for. */
  readonly version: number;
  subscribe(fn: () => void): () => void;
  listen(fn: (e: GroundEvent) => void): () => void;
  /** Move time on to an animation frame's timestamp. */
  frame(now: number): void;
  /** Aircraft positions interpolated for the current frame. */
  shownAircraft(): readonly Readonly<GroundAircraft>[];
  select(callsign: string | null): void;
  setPaused(p: boolean): void;
  setSpeed(s: number): void;
  /** What the player typed or said. */
  transmit(text: string, source: 'typed' | 'voice'): void;
  /** The same by clicking: says the correct phrase and does it. */
  send(callsign: string, commands: readonly GroundCommand[]): void;
  /** The phrase a click would say, for hints and buttons. */
  phraseFor(callsign: string, commands: readonly GroundCommand[]): string;
  /** Beginner help: what to say next to this aircraft, or null. */
  advice(callsign: string): GroundCommand | null;
  /** Why the player should wait before moving this aircraft, or null. */
  adviceWait(callsign: string): string | null;
  /** Why a departure would refuse a clearance to this hold, or null. Null for arrivals. */
  holdRefusal(callsign: string, holdId: string): string | null;
  /** The holding point the beginner advice sends departures to, or null in Professional. */
  advisedHold(): string | null;
  finish(): void;
}
