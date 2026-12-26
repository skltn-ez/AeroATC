import { describe, expect, test } from 'vitest';
import { dist, EHAM, runwayById, runwayFrame, Sim, VNKT, type Command } from '../src/core';
import { approachAdvice } from '../src/game/advice';
import { phraseScore } from '../src/game/scoring';
import { parse, type ParseContext } from '../src/phraseology/parser';
import { asrPrompt } from '../src/speech/prompt';

const RWY = runwayById(VNKT, '02');
const RATAN = VNKT.fixes.RATAN!;
const CS = 'SHA6615';
const ctx: ParseContext = {
  airport: VNKT,
  qnh: 1016,
  aircraft: [{ callsign: CS, alt: 11500, hdg: 22, ias: 250, qnhGiven: true }],
};

function arrival(route: string, strictIls: boolean, wind = VNKT.wind) {
  const sim = new Sim(VNKT, {
    seed: 1,
    traffic: { arrivalsPerHour: 0, departuresPerHour: 0 },
    wind,
    strictIls,
  });
  const ac = sim.spawn({ kind: 'arrival', route, callsign: CS, type: 'DH8D', alt: 15000, onFrequency: true });
  sim.command(CS, [{ type: 'altitude', altitude: 11500, fl: false }]);
  return { sim, ac };
}
const lands = (sim: Sim) => {
  const types = sim.run(2400).map((e) => e.type);
  expect(types).not.toContain('goAround');
  expect(types).not.toContain('terrain');
  return types.includes('landed');
};

describe('VOR approach clearance as speech recognition writes it', () => {
  test.each(['BOR', 'VOR', 'V O R', 'B-O-R', 'V.O.R.', 'VR', 'bore', 'VOR DME', 'v or'])('"%s"', (said) => {
    const r = parse(`Shree Air 6615, turn right heading 355, cleared ${said} approach, runway 02.`, ctx);
    expect(r.commands).toEqual([
      { type: 'heading', heading: 355, turn: 'right' },
      { type: 'ils', runway: '02' },
    ]);
    expect(r.issues).toEqual([]);
  });

  test('a clearance that is not understood is flagged, without costing points', () => {
    const r = parse('Shree Air 6615, turn right heading 355, cleared banana approach, runway 02', ctx);
    expect(r.commands).toHaveLength(1);
    expect(r.issues).toEqual([expect.objectContaining({ rule: 'unknown-words', severity: 'warn' })]);
    expect(phraseScore(r.issues)).toBe(phraseScore([]));
  });

  test('"direct contact" is a misheard "radar contact"', () => {
    expect(parse('Shree Air 6615, direct contact', ctx).commands).toEqual([{ type: 'identify' }]);
  });

  test('the recogniser is told to expect VOR here, ILS at Schiphol', () => {
    expect(asrPrompt(ctx)).toContain('cleared VOR approach runway 02');
    expect(asrPrompt(ctx)).not.toContain('ILS');
    expect(asrPrompt({ ...ctx, airport: EHAM })).toContain('cleared ILS approach runway 18R');
  });
});

describe.each([false, true])('joining at RATAN, Professional %s', (strict) => {
  const routes = VNKT.stars.map((s) => s.iaf);
  const cases = routes.flatMap((r) => [8, 5, 2, 0.8].map((d) => [r, d] as const));
  test.each(cases)('%s cleared %s NM before RATAN lands', (route, before) => {
    const { sim, ac } = arrival(route, strict);
    for (let i = 0; i < 4000 && dist(ac.pos, RATAN) >= before; i++) sim.run(0.5);
    expect(approachAdvice(ac, RWY, { contacted: true, qnh: sim.qnh, airport: VNKT }).say[0]).toEqual([
      { type: 'ils', runway: '02' },
    ]);
    sim.command(CS, [{ type: 'ils', runway: '02' } as Command]);
    expect(lands(sim)).toBe(true);
  });

  test.each(routes)('%s holds at RATAN when not cleared, and lands when cleared from the hold', (route) => {
    for (const wind of [VNKT.wind, { dir: 90, speed: 22 }]) {
      const { sim, ac } = arrival(route, strict, wind);
      sim.run(2400);
      expect(ac.nav.mode).toBe('hold');
      expect(dist(ac.pos, RATAN)).toBeLessThan(10);
      sim.command(CS, [{ type: 'ils', runway: '02' }]);
      expect(lands(sim)).toBe(true);
    }
  });
});

test('Beginner: the call a player made just before RATAN (heading 355 with the clearance) lands', () => {
  const { sim, ac } = arrival('SIMRA', false);
  for (let i = 0; i < 4000 && dist(ac.pos, RATAN) >= 1; i++) sim.run(0.5);
  expect(runwayFrame(ac.pos, RWY).along).toBeGreaterThan(20);
  sim.command(
    CS,
    parse('Shree Air 6615, turn right heading 355, cleared BOR approach, runway 02.', ctx).commands,
  );
  expect(lands(sim)).toBe(true);
});
