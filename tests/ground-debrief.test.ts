import { describe, expect, test } from 'vitest';
import { GROUND_MAPS, VNKT } from '../src/core';
import type { GroundSimApi } from '../src/core/ground/types';
import { GroundSession } from '../src/game/groundSession';
import { groundScore } from '../src/game/groundScore';
import type {
  GroundLogEntry,
  GroundLogSystem,
  GroundLogYou,
  GroundStats,
} from '../src/game/groundSessionApi';
import { groundMoments, groundPhraseNotes, groundScoreRows, groundTip } from '../src/ui/groundDebrief';

const MAP = GROUND_MAPS.VNKT!;

function makeSession(mode: 'beginner' | 'pro', stats: GroundStats): GroundSession {
  const world: GroundSimApi = {
    time: 0,
    aircraft: [],
    command: () => ({ ok: true }),
    step: () => [],
  };
  const session = new GroundSession({ mode, world, map: MAP, airport: VNKT });
  Object.assign(session.stats, stats);
  return session;
}

const emptyStats: GroundStats = {
  arrivals: 0,
  departures: 0,
  headOns: 0,
  towBacks: 0,
  goArounds: 0,
  waitedS: 0,
  phraseSum: 0,
  phraseCount: 0,
  readbackErrors: 0,
  readbackCaught: 0,
  readbackMissed: 0,
};

function sys(id: number, time: number, tone: GroundLogSystem['tone'], text = 'system'): GroundLogSystem {
  return { kind: 'system', id, time, tone, text };
}

function you(id: number, issues: GroundLogYou['issues'], text = 'said'): GroundLogYou {
  return {
    kind: 'you',
    id,
    time: id,
    text,
    callsign: 'BHA205',
    chips: [],
    issues,
    understood: true,
  };
}

describe('groundScoreRows', () => {
  const samples: GroundStats[] = [
    emptyStats,
    {
      ...emptyStats,
      arrivals: 3,
      departures: 2,
      headOns: 1,
      towBacks: 1,
      goArounds: 1,
      waitedS: 37,
      readbackErrors: 3,
      readbackCaught: 1,
      readbackMissed: 2,
      phraseSum: 165,
      phraseCount: 2,
    },
    {
      ...emptyStats,
      arrivals: 1,
      waitedS: 13,
      phraseSum: 181,
      phraseCount: 3,
    },
    {
      ...emptyStats,
      arrivals: 5,
      departures: 4,
      waitedS: 61,
      phraseSum: 400,
      phraseCount: 4,
    },
  ];

  for (const mode of ['beginner', 'pro'] as const) {
    test(`rows add up to the session score in ${mode}`, () => {
      for (const stats of samples) {
        const session = makeSession(mode, stats);
        const rows = groundScoreRows(stats, mode, session.score);
        expect(session.score).toBe(groundScore(stats, mode));
        expect(rows.reduce((sum, row) => sum + row.points, 0)).toBe(session.score);
        expect(rows.map((r) => r.label)).toEqual([
          'Landings parked',
          'Departures sent',
          'Head-ons',
          'Tow-backs',
          'Go-arounds',
          ...(stats.readbackErrors ? ['Readback errors missed'] : []),
          'Waiting time',
          'Phraseology',
        ]);
      }
    });
  }

  test('waiting time differs by mode and absorbs rounding', () => {
    const stats: GroundStats = {
      ...emptyStats,
      arrivals: 1,
      waitedS: 13,
      phraseSum: 181,
      phraseCount: 3,
    };
    const session = makeSession('beginner', stats);
    const rows = groundScoreRows(stats, 'beginner', session.score);
    const waiting = rows.find((r) => r.label === 'Waiting time')!;
    // Raw parts are 100, -2.6 and -11.8: rounded rows total 85, the score is 86.
    expect(session.score).toBe(86);
    expect(waiting.points).toBe(-2);
    expect(waiting.count).toBe('0.2 min');

    const pro = makeSession('pro', stats);
    const proRows = groundScoreRows(stats, 'pro', pro.score);
    expect(proRows.find((r) => r.label === 'Waiting time')!.points).toBe(-6);
  });

  test('keeps the existing ground session score result', () => {
    const stats: GroundStats = {
      ...emptyStats,
      arrivals: 1,
      departures: 1,
      headOns: 1,
      goArounds: 1,
      waitedS: 10,
    };
    expect(makeSession('pro', stats).score).toBe(-155);
  });
});

describe('groundMoments', () => {
  test('keeps bad and warn system lines in order, with time and tone', () => {
    const log: GroundLogEntry[] = [
      sys(1, 5, 'info'),
      sys(2, 10, 'warn', 'warn one'),
      sys(3, 15, 'good', 'good one'),
      you(4, [{ severity: 'warn', rule: 'stopWord', said: 'stop', expected: 'hold position' }]),
      sys(5, 20, 'bad', 'bad one'),
      sys(6, 25, 'bad', 'bad one'),
    ];
    expect(groundMoments(log)).toEqual([
      { time: 10, tone: 'warn', text: 'warn one', count: 1 },
      { time: 20, tone: 'bad', text: 'bad one', count: 2 },
    ]);
  });

  test('caps the list at 12 lines', () => {
    const log: GroundLogEntry[] = [];
    for (let i = 0; i < 20; i++) log.push(sys(i + 1, i * 2, 'warn', `w${i}`));
    const moments = groundMoments(log);
    expect(moments).toHaveLength(12);
    expect(moments[0]!.text).toBe('w0');
    expect(moments[11]!.text).toBe('w11');
  });
});

describe('groundPhraseNotes', () => {
  test('groups player issues by rule, most frequent first, with one example', () => {
    const log: GroundLogEntry[] = [
      sys(1, 1, 'info'),
      you(2, [
        { severity: 'info', rule: 'stopWord', said: 'stop', expected: 'hold position' },
        { severity: 'info', rule: 'viaMissing', said: 'taxi D4', expected: 'taxi to stand D4 via F' },
      ]),
      you(3, [
        { severity: 'info', rule: 'stopWord', said: 'stop now', expected: 'hold position' },
        { severity: 'info', rule: 'viaMissing', said: 'taxi D4 via F', expected: 'taxi to stand D4 via F' },
        {
          severity: 'warn',
          rule: 'pushbackCleared',
          said: 'pushback cleared',
          expected: 'pushback approved',
        },
      ]),
      you(4, [
        { severity: 'info', rule: 'stopWord', said: 'stop please', expected: 'hold position' },
        {
          severity: 'info',
          rule: 'runwayMissing',
          said: 'holding point Lima',
          expected: 'holding point Lima runway 02',
        },
        {
          severity: 'info',
          rule: 'frequencyMissing',
          said: 'contact tower',
          expected: 'contact Kathmandu Tower 118.1',
        },
        { severity: 'error', rule: 'unknownPlace', said: 'stand Z9', expected: '' },
        { severity: 'info', rule: 'viaMissing', said: 'taxi D4 again', expected: 'taxi to stand D4 via F' },
      ]),
    ];
    const notes = groundPhraseNotes(log);
    expect(notes).toHaveLength(5);
    expect(notes[0]).toEqual({
      rule: 'stopWord',
      count: 3,
      said: 'stop',
      expected: 'hold position',
    });
    expect(notes[1]).toEqual({
      rule: 'viaMissing',
      count: 3,
      said: 'taxi D4',
      expected: 'taxi to stand D4 via F',
    });
    // Ties keep first-seen order.
    expect(notes[2]!.rule).toBe('pushbackCleared');
    expect(notes[3]!.rule).toBe('runwayMissing');
    expect(notes[4]!.rule).toBe('frequencyMissing');
  });
});

describe('groundTip', () => {
  test('gives a compliment when nothing cost points', () => {
    const tip = groundTip({ ...emptyStats, arrivals: 2, departures: 1 }, 'beginner');
    expect(tip).toContain('Clean session');
  });

  test('picks the costliest problem', () => {
    const waiting: GroundStats = { ...emptyStats, arrivals: 1, waitedS: 300 };
    expect(groundTip(waiting, 'beginner')).toMatch(/waited/);

    const headOns: GroundStats = { ...emptyStats, arrivals: 1, headOns: 1 };
    expect(groundTip(headOns, 'pro')).toMatch(/nose to nose/);

    const goArounds: GroundStats = { ...emptyStats, arrivals: 1, goArounds: 1 };
    expect(groundTip(goArounds, 'pro')).toContain('goes around');

    const towBacks: GroundStats = { ...emptyStats, arrivals: 1, towBacks: 1 };
    expect(groundTip(towBacks, 'pro')).toMatch(/tow-back/);

    const phrase: GroundStats = { ...emptyStats, arrivals: 1, phraseSum: 0, phraseCount: 5 };
    expect(groundTip(phrase, 'pro')).toMatch(/phraseology|ICAO/);

    // Go-arounds (200) cost more than head-ons (150).
    const both: GroundStats = { ...emptyStats, arrivals: 1, headOns: 1, goArounds: 1 };
    expect(groundTip(both, 'pro')).toContain('goes around');
  });
});
