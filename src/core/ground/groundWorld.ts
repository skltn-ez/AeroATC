import type { Airport } from '../airport/types';
import type { GroundMap } from './map';
import type { GroundAircraft, GroundCommand, GroundEvent, GroundResult, GroundSimApi } from './types';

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
  eta: number;
  stand: string | null;
}

/** STAND-IN: no traffic yet. */
export class GroundWorld implements GroundSimApi {
  time = 0;
  readonly aircraft: GroundAircraft[] = [];
  readonly final: GroundFinal[] = [];
  constructor(
    readonly map: GroundMap,
    readonly airport: Airport,
    readonly opts: GroundWorldOptions,
  ) {}
  command(_callsign: string, _cmd: GroundCommand): GroundResult {
    return { ok: false, text: 'unable' };
  }
  step(): GroundEvent[] {
    this.time += 0.5;
    return [];
  }
}
