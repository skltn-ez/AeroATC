/**
 * The ground map's sound: which aircraft are heard, on what power, and where they sit left to right.
 * Keeps the spooled power per aircraft (engines answer slowly) and turns a start-up into one rising sound.
 * No Web Audio beyond calling `Sounds`; the maths in `groundModel.ts` runs in tests.
 */
import { PERF } from '../core';
import type { P2 } from '../core/ground/graph';
import type { GroundAircraft } from '../core/ground/types';
import type { MapFrame } from '../render/groundmap';
import { groundPower, listener, panOf, spool } from './groundModel';
import { loudest, loudness } from './model';
import type { Sounds } from './sounds';
import { sounds as real } from './sounds';

/** What the ground map needs of the player (a stub stands in for it in the tests). */
export type GroundPlayer = Pick<Sounds, 'ground' | 'engineStart' | 'stop'>;

/** Only these get a voice; each one costs audio nodes (as in the cab). */
const VOICES = 4;
/** A light surface wind, until the screen says otherwise (kt). */
const LIGHT_WIND_KT = 6;

interface Heard {
  id: number;
  pos: { x: number; y: number; z: number };
  type: string;
  power: number;
  reverse: boolean;
  pan: number;
  level: number;
}

export class GroundSounds {
  /** What each aircraft's engines are doing right now (spooled, not the target). */
  private power = new Map<number, number>();
  /** Speed half a second ago: the simulation moves in steps, slower than the frames. */
  private prevSpeed = new Map<number, { kt: number; at: number }>();
  /** Aircraft heard before, and whether their engines were already running. */
  private known = new Map<number, boolean>();
  private ready = false;
  private lastT = 0;

  constructor(private s: GroundPlayer = real) {}

  update(
    aircraft: readonly Readonly<GroundAircraft>[],
    frame: MapFrame,
    centre: P2,
    toPx: (p: P2) => { x: number; y: number },
    dtS: number,
    paused: boolean,
  ): void {
    const now = performance.now() / 1000;
    const dt = this.ready ? Math.max(0, now - this.lastT) : 0;
    this.ready = true;
    this.lastT = now;
    const eye = listener(frame, centre);

    const heard: Heard[] = [];
    let tugM: number | null = null;
    let apronM: number | null = null;
    const live = new Set<number>();
    for (const ac of aircraft) {
      live.add(ac.id);
      const seen = this.prevSpeed.get(ac.id);
      const prev = seen?.kt ?? ac.speedKt;
      if (!seen || now - seen.at >= 0.5) this.prevSpeed.set(ac.id, { kt: ac.speedKt, at: now });
      const what = groundPower(ac, prev);
      const was = this.power.get(ac.id) ?? what.power;
      const power = paused ? was : spool(was, what.power, dtS > 0 ? dtS : dt);
      this.power.set(ac.id, power);

      const pos = { x: ac.pos.x, y: 0, z: ac.pos.z };
      const dist = Math.hypot(pos.x - eye.x, pos.y - eye.y, pos.z - eye.z);
      // engines turning over: one rising sound, but not for one already running when we first saw it
      const before = this.known.get(ac.id);
      if (before === false && ac.started) this.s.engineStart(dist);
      this.known.set(ac.id, ac.started);

      if (what.tug) tugM = Math.min(tugM ?? Infinity, dist);
      if (what.apu) apronM = Math.min(apronM ?? Infinity, dist);
      // a parked aircraft with the engines off is heard through its APU only
      if (power <= 0) continue;
      heard.push({
        id: ac.id,
        pos,
        type: ac.type,
        power,
        reverse: what.reverse,
        pan: panOf(toPx(ac.pos).x, frame.w),
        level: loudness(power, PERF[ac.type]?.wake ?? 'M', dist),
      });
    }
    for (const id of [...this.power.keys()]) if (!live.has(id)) this.power.delete(id);
    for (const id of [...this.prevSpeed.keys()]) if (!live.has(id)) this.prevSpeed.delete(id);
    for (const id of [...this.known.keys()]) if (!live.has(id)) this.known.delete(id);

    // at most four voices, the loudest first
    const emitters = loudest(heard, VOICES).map(({ level: _level, ...e }) => e);
    this.s.ground({ listener: eye, emitters, tugM, apronM, windKt: LIGHT_WIND_KT, paused });
  }

  /** Leaving the map. */
  stop(): void {
    this.s.stop();
    this.power.clear();
    this.prevSpeed.clear();
    this.known.clear();
    this.ready = false;
    this.lastT = 0;
  }
}
