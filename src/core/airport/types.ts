import type { Vec } from '../geo';

/** A taxiway leaving the runway: path from the centreline to the holding position (projected). */
export interface RunwayExit {
  name: string;
  /** Metres from the landing threshold where it leaves the centreline. */
  distM: number;
  side: 'L' | 'R';
  path: Vec[];
  /** Entry only: the taxiway back from the holding point (first point), along which departures queue. */
  queue?: Vec[];
}

export interface Runway {
  id: string;
  lat: number;
  lon: number;
  /** Landing threshold, projected. */
  pos: Vec;
  /** True heading of the landing direction. v1 treats true = magnetic (see DECISIONS.md). */
  heading: number;
  lengthFt: number;
  widthFt: number;
  elevationFt: number;
  ils?: { glideslopeDeg: number; rangeNm: number; tchFt: number };
  /**
   * A VOR/DME approach instead of an ILS: height by distance to the threshold, [NM, ft], nearest first.
   * The first point is over the threshold; level beyond the last one.
   */
  vor?: { rangeNm: number; profile: [number, number][] };
  /** Exits a landing aircraft can take, nearest the threshold first. */
  exits?: RunwayExit[];
  /** Where departures enter: the last point of `path` is their holding point. */
  entry?: RunwayExit;
}

export interface Frequency {
  name: string;
  mhz: string;
  /** Not checked against the AIP: feedback never calls a readback of it wrong. */
  placeholder?: boolean;
}

export interface Airline {
  icao: string;
  telephony: string;
  /** Extra spoken names accepted by the callsign matcher (recognition only). */
  aliases?: string[];
  weight: number;
  types: string[];
}

/** A control tower cab the player can look out of (tower mode). */
export interface Tower {
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** Projected position. */
  pos: Vec;
  /** Eye height above the aerodrome, feet. */
  eyeHeightFt: number;
  /** Runways watched from this cab. */
  runways: string[];
  /** Default view direction, degrees true. */
  viewBearing: number;
}

export interface Airport {
  icao: string;
  name: string;
  lat: number;
  lon: number;
  elevationFt: number;
  transitionAltitudeFt: number;
  transitionLevels: { minQnh: number; fl: number }[];
  qnh: number;
  wind: { dir: number; speed: number };
  atis: string;
  frequencies: {
    approach: Frequency;
    tower: Frequency;
    radar: Frequency;
    ground: Frequency;
    departure: Frequency;
  };
  airspace: { floorFt: number; ceilingFt: number; poly: Vec[] };
  config: { landing: string; departure: string };
  missedApproachAltFt: number;
  /** Missed approach route: these fixes, then hold at the last one. Without it: runway heading. */
  missedApproachFixes?: string[];
  /** Radar separation where it is not the usual 3 NM. */
  separationNm?: number;
  /** Professional: the largest angle at which aircraft join the final (default 30°). */
  maxInterceptDeg?: number;
  /** VOR approach: where arrivals join the final, and the altitude to have there. */
  approachGate?: { fix: string; altitudeFt: number };
  /** Lowest and highest altitude arrivals appear at (default 7000 to 10000 ft). */
  arrivalFt?: [number, number];
  /** Traffic rates of the scenarios are multiplied by this. */
  trafficScale?: number;
  /** Lowest safe altitudes, by bearing from a point (sector limits clockwise). */
  minimumAltitudes?: { pos: Vec; sectors: { from: number; to: number; ft: number }[] };
  runways: Runway[];
  towers: Tower[];
  fixes: Record<string, Vec>;
  /** `then`: fixes flown after the IAF, ending in the hold at the last one. */
  stars: { id: string; iaf: string; via: string[]; then?: string[] }[];
  holds: Record<string, { inbound: number; turn?: 'left'; maxKt?: number }>;
  /** `via`: fixes a departure flies before its exit. */
  departures: { initialClimbFt: number; exits: string[]; via?: Record<string, string[]> };
  /** Fixes the Modern scope names at every zoom, besides the IAFs and departure exits. */
  majorFixes?: string[];
  airlines: Airline[];
}
