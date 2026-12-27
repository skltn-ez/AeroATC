import type { P2 } from '../core/ground/graph';
import type { GroundAircraft } from '../core/ground/types';

interface Snapshot {
  pos: P2;
  headingDeg: number;
}

function lerpAngle(a: number, b: number, t: number): number {
  const d = ((((b - a) % 360) + 540) % 360) - 180;
  const v = (a + d * t) % 360;
  return v < 0 ? v + 360 : v;
}

function dist(a: P2, b: P2): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function samePos(a: P2, b: P2): boolean {
  return a.x === b.x && a.z === b.z;
}

/** Interpolates ground aircraft between the last remembered tick and the current sim state. */
export class GroundMotion {
  private prev = new Map<number, Snapshot>();

  /** Remember the current state as the start of the next interpolation window. */
  remember(aircraft: readonly Readonly<GroundAircraft>[]): void {
    this.prev.clear();
    for (const ac of aircraft) {
      this.prev.set(ac.id, { pos: { x: ac.pos.x, z: ac.pos.z }, headingDeg: ac.headingDeg });
    }
  }

  /** Aircraft as shown `frac` (0..1) of the way from the remembered state to now. */
  at(aircraft: readonly Readonly<GroundAircraft>[], frac: number): Readonly<GroundAircraft>[] {
    const t = Math.max(0, Math.min(1, frac));
    return aircraft.map((ac) => {
      const p = this.prev.get(ac.id);
      if (!p) return ac;
      if (dist(p.pos, ac.pos) > 60) return ac;
      if (samePos(p.pos, ac.pos) && p.headingDeg === ac.headingDeg) return ac;
      const pos = {
        x: p.pos.x + (ac.pos.x - p.pos.x) * t,
        z: p.pos.z + (ac.pos.z - p.pos.z) * t,
      };
      const headingDeg = lerpAngle(p.headingDeg, ac.headingDeg, t);
      const ahead = ac.ahead.length > 0 ? [pos, ...ac.ahead.slice(1)] : ac.ahead;
      return { ...ac, pos, headingDeg, ahead };
    });
  }
}
