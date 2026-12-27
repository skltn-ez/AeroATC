import { describe, expect, test } from 'vitest';
import { AIRPORTS, transitionLevel } from '../src/core';
import type { Airport, Command } from '../src/core';
import { parse } from '../src/phraseology/parser';
import type { AcContext, ParseContext } from '../src/phraseology/parser';
import { canonicalTransmission } from '../src/phraseology/phrases';

const CALLSIGNS: Record<string, string[]> = {
  EHAM: ['KLM1234', 'BAW456', 'EZY81Q'],
  EGLL: ['BAW123', 'EZY456', 'DLH789'],
  VNKT: ['SIA321', 'RNA204', 'HIM217'],
};

function acFor(callsign: string, cmds: Command[]): AcContext {
  let alt = 5000;
  let ias = 220;
  for (const c of cmds) {
    if (c.type === 'altitude') {
      if (c.altitude < alt - 50) alt = c.altitude + 2000;
      else if (c.altitude > alt + 50) alt = Math.max(1000, c.altitude - 2000);
      else alt = c.altitude;
    } else if (c.type === 'speed') {
      if (c.speed < ias - 5) ias = c.speed + 40;
      else if (c.speed > ias + 5) ias = Math.max(100, c.speed - 40);
      else ias = c.speed;
    }
  }
  return { callsign, alt, hdg: 180, ias, qnhGiven: false, tgtAlt: alt };
}

function ctxFor(airport: Airport, callsign: string, cmds: Command[]): ParseContext {
  return {
    airport,
    qnh: airport.qnh,
    aircraft: [acFor(callsign, cmds)],
    role: 'approach',
  };
}

function commandLists(airport: Airport): { name: string; cmds: Command[] }[] {
  const rwy = airport.config.landing;
  const ta = airport.transitionAltitudeFt;
  const tl = transitionLevel(airport, airport.qnh);
  const below = Math.max(2000, ta - 1000);
  const iafs = [...new Set(airport.stars.map((s) => s.iaf))];
  const fixes = Object.keys(airport.fixes);
  const handoffTos = (['tower', 'radar'] as const).filter((k) => airport.frequencies[k]);

  const lists: { name: string; cmds: Command[] }[] = [
    { name: 'hdg-005-left', cmds: [{ type: 'heading', heading: 5, turn: 'left' }] },
    { name: 'hdg-090-right', cmds: [{ type: 'heading', heading: 90, turn: 'right' }] },
    { name: 'hdg-360-left', cmds: [{ type: 'heading', heading: 360, turn: 'left' }] },
    { name: 'present-heading', cmds: [{ type: 'presentHeading' }] },
    { name: 'alt-below-ta', cmds: [{ type: 'altitude', altitude: below, fl: false, qnh: airport.qnh }] },
    { name: 'alt-at-ta', cmds: [{ type: 'altitude', altitude: ta, fl: false, qnh: airport.qnh }] },
    { name: 'fl', cmds: [{ type: 'altitude', altitude: tl * 100, fl: true }] },
    { name: 'speed-220', cmds: [{ type: 'speed', speed: 220 }] },
    { name: 'speed-180-until-4', cmds: [{ type: 'speed', speed: 180, untilDme: 4 }] },
    { name: 'resume-speed', cmds: [{ type: 'resumeSpeed' }] },
    { name: 'resume-no-restrictions', cmds: [{ type: 'resumeSpeed', noRestrictions: true }] },
    { name: 'minimum-speed', cmds: [{ type: 'minimumSpeed' }] },
    { name: 'expedite-climb', cmds: [{ type: 'expedite', climb: true }] },
    { name: 'expedite-descent', cmds: [{ type: 'expedite', climb: false }] },
    { name: 'rate-2000', cmds: [{ type: 'rate', fpm: 2000 }] },
    { name: 'report-heading', cmds: [{ type: 'report', what: 'heading' }] },
    { name: 'report-level', cmds: [{ type: 'report', what: 'level' }] },
    { name: 'report-speed', cmds: [{ type: 'report', what: 'speed' }] },
    { name: 'approach', cmds: [{ type: 'ils', runway: rwy }] },
    { name: 'go-around', cmds: [{ type: 'goAround' }] },
    { name: 'identify', cmds: [{ type: 'identify' }] },
    { name: 'acknowledge-pan', cmds: [{ type: 'acknowledge', what: 'pan' }] },
    { name: 'acknowledge-fuel', cmds: [{ type: 'acknowledge', what: 'fuel' }] },
    { name: 'say-again', cmds: [{ type: 'sayAgain' }] },
    { name: 'qnh', cmds: [{ type: 'qnh', qnh: airport.qnh }] },
    // 6 combinations
    {
      name: 'combo-hdg-alt',
      cmds: [
        { type: 'heading', heading: 210, turn: 'left' },
        { type: 'altitude', altitude: below, fl: false, qnh: airport.qnh },
      ],
    },
    {
      name: 'combo-hdg-alt-spd',
      cmds: [
        { type: 'heading', heading: 210, turn: 'right' },
        { type: 'altitude', altitude: below, fl: false, qnh: airport.qnh },
        { type: 'speed', speed: 180 },
      ],
    },
    {
      name: 'combo-hdg-spd',
      cmds: [
        { type: 'heading', heading: 90, turn: 'right' },
        { type: 'speed', speed: 220 },
      ],
    },
    {
      name: 'combo-alt-spd',
      cmds: [
        { type: 'altitude', altitude: tl * 100, fl: true },
        { type: 'speed', speed: 200 },
      ],
    },
    {
      name: 'combo-direct-alt',
      cmds: [
        { type: 'direct', fix: iafs[0] ?? fixes[0]! },
        { type: 'altitude', altitude: below, fl: false, qnh: airport.qnh },
      ],
    },
    {
      name: 'combo-hdg-approach',
      cmds: [
        { type: 'heading', heading: 180, turn: 'left' },
        { type: 'ils', runway: rwy },
      ],
    },
  ];

  for (const fix of fixes) lists.push({ name: `direct-${fix}`, cmds: [{ type: 'direct', fix }] });
  for (const iaf of iafs) lists.push({ name: `hold-${iaf}`, cmds: [{ type: 'hold', fix: iaf }] });
  for (const to of handoffTos) lists.push({ name: `handoff-${to}`, cmds: [{ type: 'handoff', to }] });

  return lists;
}

describe('canonical transmission round-trips through the parser', () => {
  for (const [id, airport] of Object.entries(AIRPORTS)) {
    const callsigns = CALLSIGNS[id] ?? ['KLM123', 'BAW456', 'EZY789'];
    test(`${id}: every radar command list round-trips`, () => {
      const failures: string[] = [];
      const lists = commandLists(airport);
      // sanity: we covered the named families the task asked for
      expect(lists.length).toBeGreaterThanOrEqual(25);

      for (const callsign of callsigns) {
        for (const item of lists) {
          const ctx = ctxFor(airport, callsign, item.cmds);
          const text = canonicalTransmission(callsign, item.cmds, ctx);
          const res = parse(text, ctx);
          const issues = res.issues
            .filter((i) => i.severity === 'warn' || i.severity === 'error')
            .map((i) => i.rule);
          const sameCs = res.callsign === callsign;
          const sameCmds = JSON.stringify(res.commands) === JSON.stringify(item.cmds);
          if (!sameCs || !sameCmds || issues.length > 0) {
            failures.push(
              `${id} | ${item.name} | ${text} | got cs=${res.callsign} cmds=${JSON.stringify(res.commands)} issues=${issues.join('+')}`,
            );
          }
        }
      }
      expect(failures, failures.join('\n')).toEqual([]);
    });
  }
});
