import { describe, expect, test } from 'vitest';
import { AIRPORTS, Rng, Sim, TICK, angleDiff } from '../src/core';
import type { Airport, Command } from '../src/core';
import type { Aircraft } from '../src/core';

function randomCommand(rng: Rng, airport: Airport): Command {
  const roll = rng.int(0, 5);
  const fixes = Object.keys(airport.fixes);
  const minAlt = Math.max(2000, airport.elevationFt + 1000);
  const ceiling = airport.airspace.ceilingFt;
  const alts: number[] = [];
  for (let a = Math.ceil(minAlt / 1000) * 1000; a <= ceiling; a += 1000) alts.push(a);
  if (alts.length === 0) alts.push(ceiling);
  switch (roll) {
    case 0: {
      const hdg = rng.int(1, 36) * 10;
      return { type: 'heading', heading: hdg, turn: rng.pick(['left', 'right'] as const) };
    }
    case 1: {
      const alt = rng.pick(alts);
      const fl = alt > airport.transitionAltitudeFt;
      return fl
        ? { type: 'altitude', altitude: alt, fl: true }
        : { type: 'altitude', altitude: alt, fl: false, qnh: airport.qnh };
    }
    case 2:
      return { type: 'speed', speed: rng.pick([180, 200, 220, 250]) };
    case 3:
      return { type: 'direct', fix: rng.pick(fixes) };
    case 4:
      return { type: 'presentHeading' };
    default:
      return { type: 'speed', speed: 200 };
  }
}

interface Snap {
  alt: number;
  hdg: number;
}

function fmt(airport: string, seed: number, time: number, callsign: string, what: string): string {
  return `${airport} seed=${seed} t=${time.toFixed(1)} ${callsign}: ${what}`;
}

describe('random play does not produce impossible states', () => {
  for (const [id, airport] of Object.entries(AIRPORTS)) {
    test(`${id}: 4 seeds, 40 minutes`, () => {
      const violations: string[] = [];
      const push = (v: string) => {
        if (violations.length < 10 && !violations.includes(v)) violations.push(v);
      };

      for (let seed = 1; seed <= 4; seed++) {
        const sim = new Sim(airport as Airport, {
          seed,
          traffic: { arrivalsPerHour: 25, departuresPerHour: 10 },
          strictIls: true,
        });
        const rng = new Rng(seed * 1000 + 7);
        const prev = new Map<number, Snap>();
        const clearedAt = new Map<number, number>();
        const totalTicks = Math.round((40 * 60) / TICK);
        let nextCommandAt = 20;

        for (let i = 0; i < totalTicks; i++) {
          sim.step();
          const t = sim.time;

          if (t + 0.001 >= nextCommandAt) {
            nextCommandAt += 20;
            const onFreq = sim.aircraft.filter((a) => a.comms === 'app');
            if (onFreq.length > 0) {
              const ac = rng.pick(onFreq) as Aircraft;
              const cmd = randomCommand(rng, airport as Airport);
              sim.command(ac.callsign, [cmd]);
            }
          }

          // track approach clearance time
          for (const ac of sim.aircraft) {
            if (ac.ilsArmed !== null || ac.nav.mode === 'loc') {
              if (!clearedAt.has(ac.id)) clearedAt.set(ac.id, t);
            }
          }

          // check callsign uniqueness
          const seen = new Set<string>();
          for (const ac of sim.aircraft) {
            if (seen.has(ac.callsign)) {
              push(fmt(id, seed, t, ac.callsign, 'duplicate callsign'));
            }
            seen.add(ac.callsign);
          }

          for (const ac of sim.aircraft) {
            const cs = ac.callsign;
            const nums: Array<[string, number]> = [
              ['pos.x', ac.pos.x],
              ['pos.y', ac.pos.y],
              ['alt', ac.alt],
              ['hdg', ac.hdg],
              ['ias', ac.ias],
              ['vs', ac.vs],
            ];
            for (const [name, value] of nums) {
              if (!Number.isFinite(value)) push(fmt(id, seed, t, cs, `${name} is not finite (${value})`));
            }
            if (Number.isFinite(ac.hdg) && (ac.hdg < 0 || ac.hdg > 360)) {
              push(fmt(id, seed, t, cs, `heading out of range (${ac.hdg})`));
            }
            if (Number.isFinite(ac.alt)) {
              const minAlt = Math.min(airport.elevationFt, ...airport.runways.map((r) => r.elevationFt)) - 50;
              if (ac.alt < minAlt)
                push(fmt(id, seed, t, cs, `altitude below field (${ac.alt.toFixed(0)} ft)`));
              if (ac.alt > 45000)
                push(fmt(id, seed, t, cs, `altitude above 45000 (${ac.alt.toFixed(0)} ft)`));
            }
            if (Number.isFinite(ac.ias) && (ac.ias < 0 || ac.ias > 400)) {
              push(fmt(id, seed, t, cs, `speed out of range (${ac.ias.toFixed(1)} kt)`));
            }

            const before = prev.get(ac.id);
            if (before) {
              const dAlt = Math.abs(ac.alt - before.alt);
              if (dAlt > 100) {
                push(
                  fmt(
                    id,
                    seed,
                    t,
                    cs,
                    `altitude changed by ${dAlt.toFixed(1)} ft in one tick (${before.alt.toFixed(0)} -> ${ac.alt.toFixed(0)})`,
                  ),
                );
              }
              const dHdg = Math.abs(angleDiff(before.hdg, ac.hdg));
              // on the ground aircraft may turn sharply
              if (dHdg > 5 && ac.ias > 100) {
                push(
                  fmt(
                    id,
                    seed,
                    t,
                    cs,
                    `heading changed by ${dHdg.toFixed(1)} deg in one tick (${before.hdg.toFixed(1)} -> ${ac.hdg.toFixed(1)})`,
                  ),
                );
              }
            }
            prev.set(ac.id, { alt: ac.alt, hdg: ac.hdg });

            const cleared = clearedAt.get(ac.id);
            if (cleared !== undefined && t - cleared > 40 * 60) {
              push(
                fmt(id, seed, t, cs, `still in sim ${(t - cleared).toFixed(0)}s after approach clearance`),
              );
            }
          }

          // drop snapshots for removed aircraft (keep clearedAt for reporting? not needed)
          const live = new Set(sim.aircraft.map((a) => a.id));
          for (const idKey of prev.keys()) {
            if (!live.has(idKey)) prev.delete(idKey);
          }
        }
      }

      expect(violations, violations.join('\n')).toEqual([]);
    }, 40000);
  }
});
