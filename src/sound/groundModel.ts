/**
 * What ground control hears, as numbers: engine power per aircraft, the prop blade tone, and where the
 * listener hangs over the map. No Web Audio (runs in tests); `sounds.ts` turns it into sound.
 */
import type { P2 } from '../core/ground/graph';
import type { GroundAircraft } from '../core/ground/types';

/** What the aircraft is doing, as far as its sound goes. */
export interface GroundPower {
  /** Engine power 0 (off) to 1 (take-off). */
  power: number;
  reverse: boolean;
  /** Its APU is running (parked and shut down). */
  apu: boolean;
  /** A tug is pushing or towing it. */
  tug: boolean;
}

/** Ground idle (parked and started, pushback). */
const IDLE = 0.12;
/** Below this the aircraft is standing still (kt). */
const STANDING_KT = 1;
/** Under this it is still picking up speed from a stop (kt). */
const PICKING_UP_KT = 8;
/** A target at or above this is a take-off: the engines answer quicker. */
const TAKEOFF = 0.9;

type Sounding = Pick<GroundAircraft, 'phase' | 'started' | 'speedKt' | 'waiting' | 'kind'>;

/** Engine power for what the aircraft is doing. `prevSpeedKt`: its speed on the last tick. */
export function groundPower(ac: Sounding, prevSpeedKt: number): GroundPower {
  const shut = !ac.started;
  const at = (power: number, extra: Partial<GroundPower> = {}): GroundPower => ({
    power,
    reverse: false,
    apu: false,
    tug: false,
    ...extra,
  });
  switch (ac.phase) {
    case 'parked':
      return at(shut ? 0 : IDLE, { apu: shut });
    case 'pushback':
    case 'tow':
      return at(shut ? 0 : IDLE, { apu: shut, tug: true });
    case 'taxi': {
      if (ac.speedKt < STANDING_KT) return at(0.1);
      // pulling away from a stop takes more than rolling along
      if (prevSpeedKt < PICKING_UP_KT && ac.speedKt > prevSpeedKt) return at(0.3);
      return at(0.14);
    }
    case 'vacating':
      return at(0.12);
    case 'rollout':
      // reverse thrust down to about 70 kt, then idle (as in the tower)
      return ac.speedKt > 70 ? at(0.6, { reverse: true }) : at(0.1);
    case 'lineup':
      return at(0.16);
    case 'takeoff':
      return at(1);
  }
}

/** Engines answer slowly: up at most 0.12 per second, quicker for a take-off; down 0.25 per second. */
export function spool(now: number, target: number, dtS: number): number {
  const rate = target > now ? (target >= TAKEOFF ? 0.35 : 0.12) : 0.25;
  const step = rate * Math.max(0, dtS);
  const d = target - now;
  return Math.abs(d) <= step ? target : now + Math.sign(d) * step;
}

/** Turboprops: they hum rather than whine. */
const PROPS = new Set(['AT72', 'DH8D', 'DHC6', 'D228']);

export const isProp = (type: string): boolean => PROPS.has(type);

/** ATR 72 and Dash 8: six blades at about 1000 to 1200 rpm. */
const PROP_TAXI_HZ = 100;
const PROP_FULL_HZ = 120;
/** The Twin Otter and Dornier turn a little faster. */
const SMALL_PROP = 1.1;

/** Blade tone (Hz) at this power. */
export function propHz(type: string, power: number): number {
  const f = (power - IDLE) / (1 - IDLE);
  const hz = PROP_TAXI_HZ + (PROP_FULL_HZ - PROP_TAXI_HZ) * Math.min(1, Math.max(0, f));
  return hz * (type === 'AT72' || type === 'DH8D' ? 1 : SMALL_PROP);
}

/** The eye hangs 60 m up when the map is close, and rises as it is zoomed out (capped, or the far view is dead). */
const NEAR_SCALE = 2;
const NEAR_M = 60;
const FAR_MAX_M = 1500;

export function listener(frame: { scale: number }, centre: P2): { x: number; y: number; z: number } {
  const scale = frame.scale > 0 ? frame.scale : NEAR_SCALE;
  const height = Math.min(FAR_MAX_M, NEAR_M * (NEAR_SCALE / scale));
  return { x: centre.x, y: Math.max(NEAR_M, height), z: centre.z };
}

/** Where it sounds from, -0.7 (left) to 0.7 (right) by its place across the screen. */
export function panOf(xPx: number, w: number): number {
  if (w <= 0) return 0;
  return Math.max(-0.7, Math.min(0.7, ((xPx / w) * 2 - 1) * 0.7));
}
