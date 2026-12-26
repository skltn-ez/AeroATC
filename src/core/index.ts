import ehamJson from '../../data/airports/EHAM.json';
import egllJson from '../../data/airports/EGLL.json';
import vnktJson from '../../data/airports/VNKT.json';
import { loadAirport, type AirportJson } from './airport/load';
import type { Airport } from './airport/types';
import vnktGround from '../../data/ground/VNKT.json';
import { loadGroundMap, type GroundMap, type GroundMapJson } from './ground/map';

export * from './sim';
export { Rng } from './rng';
export * from './geo';
export * from './commands/commands';
export * from './airport/types';
export {
  transitionLevel,
  runwayById,
  topLevel,
  loadAirport,
  reciprocalRunway,
  approachName,
  minimumAltitude,
} from './airport/load';
export type { Aircraft, NavMode, Phase, Priority } from './aircraft/aircraft';
export {
  priorityTag,
  runwayFrame,
  glideslopeAlt,
  isOnGround,
  onRadar,
  pickExit,
  brakeRate,
  holdEntry,
} from './aircraft/aircraft';
export { perfFor, PERF, type Wake } from './aircraft/perf';
export * from './rules/separation';
export * from './ground/graph';
export * from './ground/map';
export * from './ground/groundTraffic';
export * from './ground/types';
export * from './ground/runwayPaths';
export * from './aircraft/size';
export type { TrafficConfig, SpawnSpec, PlannedDeparture } from './traffic/spawner';

export const EHAM = loadAirport(ehamJson as unknown as AirportJson);
export const EGLL = loadAirport(egllJson as unknown as AirportJson);
export const VNKT = loadAirport(vnktJson as unknown as AirportJson);
/** Airports the app can run; a test may add another. */
export const AIRPORTS: Record<string, Airport> = { EHAM, EGLL, VNKT };
/** Ground maps by airport: only where the player can be Ground. */
export const GROUND_MAPS: Record<string, GroundMap> = {
  VNKT: loadGroundMap(VNKT, vnktGround as unknown as GroundMapJson),
};
export { typeName, typeMatches } from './commands/apply';
export * from './ground/taxiRoute';
export * from './ground/groundSim';
export * from './ground/groundWorld';
