import { describe, expect, test } from 'vitest';
import {
  EHAM,
  Sim,
  VNKT,
  TICK,
  detectConflicts,
  dist,
  glideslopeAlt,
  runwayById,
  runwayFrame,
  type Aircraft,
} from '../src/core';
import { approachAdvice } from '../src/game/advice';
import { parse } from '../src/phraseology/parser';
import { canonical } from '../src/phraseology/phrases';

const CALM = { dir: 0, speed: 0 };

describe('Kathmandu VNKT', () => {
  test('glideslopeAlt on runway 02 follows the VOR profile', () => {
    const rwy = runwayById(VNKT, '02');
    expect(glideslopeAlt(0, rwy)).toBe(4370);
    expect(glideslopeAlt(9.67, rwy)).toBeCloseTo(8900, 0);
    expect(glideslopeAlt(11, rwy)).toBeCloseTo(8900, 0);
    expect(glideslopeAlt(17.67, rwy)).toBeCloseTo(11500, 0);
    expect(glideslopeAlt(25, rwy)).toBe(11500);
  });

  test.each(VNKT.stars.map((s, i) => [s.id, i % 2 === 0 ? 'AT72' : 'A333'] as const))(
    'arrival from %s (%s) lands obeying advice, no go-around, no terrain',
    (starId, type) => {
      const sim = new Sim(VNKT, {
        seed: 1,
        traffic: { arrivalsPerHour: 0, departuresPerHour: 0 },
        wind: CALM,
        strictIls: true,
      });
      const rwy = runwayById(VNKT, '02');
      const callsign = 'BHA' + starId.slice(0, 3).toUpperCase();
      const ac = sim.spawn({
        kind: 'arrival',
        route: starId,
        callsign,
        type,
        alt: 16000,
        onFrequency: true,
      });
      const opts = { contacted: true, qnh: VNKT.qnh, airport: VNKT };
      const said: string[] = [];
      let landed = false;
      const terrain: string[] = [];
      for (let t = 0; t < 3600 && !landed; t += TICK) {
        if (t % 10 === 0 && sim.aircraft.includes(ac) && ac.comms === 'app') {
          const a = approachAdvice(ac, rwy, opts);
          for (const cmds of a.say) {
            if (!cmds.length || cmds.some((c) => c.type === 'handoff')) continue;
            const key = JSON.stringify(cmds);
            if (said.at(-1) !== key) {
              said.push(key);
              sim.command(ac.callsign, cmds);
            }
          }
        }
        for (const e of sim.step()) {
          if (e.type === 'terrain') terrain.push(`${e.ac.callsign}@${e.minFt}`);
          if (e.type === 'landed' && e.ac.callsign === callsign) landed = true;
          if (e.type === 'goAround' && e.ac.callsign === callsign)
            throw new Error(`go-around (${e.reason}) on ${starId} after ${said.join(' | ')}`);
        }
      }
      expect(landed, `not landed; said: ${said.join(' | ')}`).toBe(true);
      expect(terrain).toEqual([]);
    },
  );

  test('never cleared for approach, arrival ends up holding at RATAN', () => {
    const sim = new Sim(VNKT, {
      seed: 2,
      traffic: { arrivalsPerHour: 0, departuresPerHour: 0 },
      wind: CALM,
      strictIls: true,
    });
    const ac = sim.spawn({
      kind: 'arrival',
      route: 'SIMRA',
      callsign: 'BHA100',
      type: 'AT72',
      alt: 16000,
      onFrequency: true,
    });
    // give only altitude, never approach clearance
    sim.command(ac.callsign, [{ type: 'altitude', altitude: 11500, fl: false, qnh: VNKT.qnh }]);
    sim.run(40 * 60);
    const live = sim.aircraft.find((a) => a.callsign === 'BHA100');
    expect(live).toBeTruthy();
    expect(live!.nav.mode).toBe('hold');
    const ratan = VNKT.fixes['RATAN']!;
    expect(dist(live!.pos, ratan)).toBeLessThan(8);
  });

  test('left hold at RATAN stays mostly left of the inbound course', () => {
    const sim = new Sim(VNKT, {
      seed: 3,
      traffic: { arrivalsPerHour: 0, departuresPerHour: 0 },
      wind: CALM,
    });
    // Place aircraft at RATAN heading inbound 022 so it enters the hold
    const ratan = VNKT.fixes['RATAN']!;
    const ac = sim.spawn({
      kind: 'arrival',
      callsign: 'BHA200',
      type: 'AT72',
      pos: { ...ratan },
      hdg: 22,
      alt: 11500,
      ias: 200,
      onFrequency: true,
    });
    sim.command(ac.callsign, [{ type: 'hold', fix: 'RATAN' }]);
    const samples: number[] = [];
    // sample cross-track relative to inbound course 022 through RATAN
    const c = 22 * (Math.PI / 180);
    for (let i = 0; i < 600; i++) {
      sim.step();
      const live = sim.aircraft.find((a) => a.callsign === 'BHA200');
      if (!live) break;
      const dx = live.pos.x - ratan.x;
      const dy = live.pos.y - ratan.y;
      const xte = dx * Math.cos(c) - dy * Math.sin(c); // right of inbound course
      samples.push(xte);
    }
    expect(samples.length).toBeGreaterThan(100);
    const avg = samples.reduce((s, v) => s + v, 0) / samples.length;
    expect(avg).toBeLessThan(0);
  });

  test('go-around flies via KTM to DARKE and holds there at 10500', () => {
    const sim = new Sim(VNKT, {
      seed: 4,
      traffic: { arrivalsPerHour: 0, departuresPerHour: 0 },
      wind: CALM,
      strictIls: true,
    });
    const rwy = runwayById(VNKT, '02');
    // established on final
    const ac = sim.spawn({
      kind: 'arrival',
      callsign: 'BHA300',
      type: 'AT72',
      pos: {
        x: rwy.pos.x + Math.sin(((22 + 180) * Math.PI) / 180) * 6,
        y: rwy.pos.y + Math.cos(((22 + 180) * Math.PI) / 180) * 6,
      },
      hdg: 22,
      alt: 7600,
      ias: 170,
      onFrequency: true,
    });
    sim.command(ac.callsign, [{ type: 'ils', runway: '02' }]);
    // run until established
    for (let i = 0; i < 400; i++) {
      sim.step();
      const live = sim.aircraft.find((a) => a.callsign === 'BHA300');
      if (live?.nav.mode === 'loc') break;
    }
    const onFinal = sim.aircraft.find((a) => a.callsign === 'BHA300');
    expect(onFinal?.nav.mode).toBe('loc');
    sim.command('BHA300', [{ type: 'goAround' }]);
    // run until holding at DARKE
    let held = false;
    for (let i = 0; i < 2400; i++) {
      sim.step();
      const live = sim.aircraft.find((a) => a.callsign === 'BHA300');
      if (!live) break;
      if (live.nav.mode === 'hold' && live.nav.fix === 'DARKE') {
        held = true;
        expect(live.tgtAlt).toBe(10500);
        expect(dist(live.pos, VNKT.fixes['DARKE']!)).toBeLessThan(8);
        break;
      }
    }
    expect(held).toBe(true);
  });

  test('departures follow via fixes, stay above terrain', () => {
    const sim = new Sim(VNKT, {
      seed: 5,
      traffic: { arrivalsPerHour: 0, departuresPerHour: 10 },
      wind: CALM,
    });
    const darke = VNKT.fixes['DARKE']!;
    const igris = VNKT.fixes['IGRIS']!;
    const terrain: string[] = [];
    const passed = new Set<string>();
    const spawned = new Set<string>();
    for (let i = 0; i < Math.round((2 * 3600) / TICK); i++) {
      for (const e of sim.step()) {
        if (e.type === 'terrain') terrain.push(e.ac.callsign);
        if (e.type === 'spawned' && e.ac.kind === 'departure') spawned.add(e.ac.callsign);
      }
      for (const ac of sim.aircraft) {
        if (ac.kind !== 'departure') continue;
        spawned.add(ac.callsign);
        const nearDarke = dist(ac.pos, darke) < 2 && ac.alt >= 10000;
        const nearIgris = dist(ac.pos, igris) < 2 && ac.alt >= 10000;
        if (nearDarke || nearIgris) passed.add(ac.callsign);
      }
    }
    expect(spawned.size).toBeGreaterThan(0);
    for (const cs of spawned) {
      const ac = sim.aircraft.find((a) => a.callsign === cs);
      if (ac && dist(ac.pos, { x: 0, y: 0 }) < 10) continue;
      expect(passed.has(cs), `${cs} did not pass DARKE/IGRIS at >=10000ft`).toBe(true);
    }
    expect(terrain).toEqual([]);
  });

  test('single runway: no arrival on final within 8 NM when departure takes off', () => {
    const sim = new Sim(VNKT, {
      seed: 6,
      traffic: { arrivalsPerHour: 12, departuresPerHour: 10 },
      wind: CALM,
      strictIls: true,
    });
    const rwy = runwayById(VNKT, '02');
    const opts = { contacted: true, qnh: VNKT.qnh, airport: VNKT };
    const said = new Map<string, string>();
    const seenTakeoff = new Set<number>();
    let takeoffs = 0;
    for (let t = 0; t < 2 * 3600; t += TICK) {
      for (const ac of sim.aircraft) {
        if (ac.kind !== 'arrival' || ac.comms !== 'app') continue;
        if (t % 10 !== 0) continue;
        const a = approachAdvice(ac, rwy, opts);
        for (const cmds of a.say) {
          if (!cmds.length || cmds.some((c) => c.type === 'handoff')) continue;
          const key = JSON.stringify(cmds);
          if (said.get(ac.callsign) !== key) {
            said.set(ac.callsign, key);
            sim.command(ac.callsign, cmds);
          }
        }
      }
      sim.step();
      for (const ac of sim.aircraft) {
        if (ac.kind === 'departure' && ac.nav.mode === 'takeoff' && !seenTakeoff.has(ac.id)) {
          seenTakeoff.add(ac.id);
          takeoffs++;
          for (const a of sim.aircraft) {
            if (a.nav.mode === 'loc') {
              const along = runwayFrame(a.pos, rwy).along;
              expect(
                along > 8 || along < 0,
                `arrival ${a.callsign} at ${along.toFixed(1)} NM on takeoff`,
              ).toBe(true);
            }
          }
          const occupants = sim.runwayOccupants('02').filter((a) => a.kind === 'arrival');
          expect(occupants.length).toBe(0);
        }
      }
    }
    expect(takeoffs).toBeGreaterThan(0);
  });

  test('terrain fires once for a low arrival south of the field, not on final', () => {
    const sim = new Sim(VNKT, {
      seed: 7,
      traffic: { arrivalsPerHour: 0, departuresPerHour: 0 },
      wind: CALM,
    });
    // south of field, low, on a heading (not on final/loc)
    sim.spawn({
      kind: 'arrival',
      callsign: 'BHA900',
      type: 'AT72',
      pos: { x: 0, y: -20 },
      hdg: 180,
      alt: 9000,
      ias: 200,
      onFrequency: true,
    });
    const terrain: number[] = [];
    for (let i = 0; i < 400; i++) {
      for (const e of sim.step())
        if (e.type === 'terrain' && e.ac.callsign === 'BHA900') terrain.push(e.minFt);
    }
    expect(terrain.length).toBe(1);
  });

  test('phraseology and parsing for VOR approach', () => {
    const ctx = {
      airport: VNKT,
      qnh: VNKT.qnh,
      aircraft: [{ callsign: 'BHA123', alt: 11500, hdg: 22, ias: 200, qnhGiven: false }],
    };
    const ok = parse('BHA123, cleared VOR approach runway 02', ctx);
    expect(ok.issues).toEqual([]);
    expect(ok.commands).toContainEqual({ type: 'ils', runway: '02' });

    const wrong = parse('BHA123, cleared ILS approach runway 02', ctx);
    expect(wrong.commands).toContainEqual({ type: 'ils', runway: '02' });
    expect(wrong.issues.some((i) => i.rule === 'approach-type')).toBe(true);

    const spoken = parse('BHA123, cleared v o r approach runway zero two', ctx);
    expect(spoken.commands).toContainEqual({ type: 'ils', runway: '02' });

    const eham = parse('KLM123, cleared ILS approach runway 18R', {
      airport: EHAM,
      qnh: 1013,
      aircraft: [{ callsign: 'KLM123', alt: 3000, hdg: 180, ias: 200, qnhGiven: true }],
    });
    expect(eham.issues).toEqual([]);
  });

  test('VOR clearance phrase at VNKT is canonical', () => {
    const cmd = { type: 'ils' as const, runway: '02' };
    const text = canonical(cmd, { airport: VNKT, qnh: VNKT.qnh });
    expect(text).toBe('cleared VOR approach runway 02');
  });

  test('detectConflicts uses sepNm', () => {
    const rwy = runwayById(VNKT, '02');
    const a = {
      id: 1,
      callsign: 'A',
      pos: { x: 0, y: 0 },
      alt: 10000,
      gs: 200,
      track: 0,
      hdg: 0,
      ias: 200,
      nav: { mode: 'heading' as const },
      perf: { wake: 'M' as const },
      comms: 'app',
      kind: 'arrival',
      tgtAlt: 10000,
      vs: 0,
      gsEstablished: false,
    } as unknown as Aircraft;
    const b = { ...a, id: 2, callsign: 'B', pos: { x: 4, y: 0 } } as unknown as Aircraft;
    const def = detectConflicts([a, b], rwy, 120, 3);
    expect(def.some((c) => c.kind === 'loss')).toBe(false);
    const vnkt = detectConflicts([a, b], rwy, 120, 5);
    expect(vnkt.some((c) => c.kind === 'loss')).toBe(true);
  });
});
