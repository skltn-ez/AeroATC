import { describe, expect, test } from 'vitest';
import type { GroundAircraft, GroundSimApi } from '../src/core/ground/types';
import type { GroundStats } from '../src/game/groundSessionApi';
import { groundPrompt } from '../src/speech/prompt';
import { groundDebriefRows, groundPhrasePct, isGroundSessionEmpty } from '../src/ui/groundDebrief';

function ac(overrides: Partial<GroundAircraft> = {}): GroundAircraft {
  return {
    id: 1,
    callsign: 'BHA205',
    type: 'AT72',
    kind: 'departure',
    phase: 'parked',
    comms: 'ground',
    pos: { x: 0, z: 0 },
    headingDeg: 0,
    speedKt: 0,
    stand: '5',
    cleared: false,
    started: false,
    goal: { kind: 'hold', id: 'L' },
    via: [],
    ahead: [],
    holdShort: null,
    waiting: null,
    waitingFor: null,
    stoppedAt: null,
    ...overrides,
  };
}

const simWith = (aircraft: GroundAircraft[]): GroundSimApi => ({
  time: 0,
  aircraft,
  command: () => ({ ok: true }),
  step: () => [],
});

describe('groundPrompt', () => {
  test('includes callsigns on ground frequency in spoken form and excludes tower aircraft', () => {
    const prompt = groundPrompt({
      sim: simWith([
        ac({ id: 1, callsign: 'BHA205', comms: 'ground' }),
        ac({ id: 2, callsign: 'QTR648', comms: 'ground' }),
        ac({ id: 3, callsign: 'IGO201', comms: 'tower' }),
      ]),
    });
    expect(prompt).toContain('Buddha Air two zero five');
    expect(prompt).toContain('Qatari six four eight');
    expect(prompt).not.toContain('Ifly two zero one');
  });

  test('includes phonetic taxiways, stand and holding point runway zero two', () => {
    const prompt = groundPrompt({ sim: simWith([]) });
    for (const tw of [
      'Kilo',
      'Lima',
      'Echo',
      'Delta',
      'Charlie',
      'Bravo',
      'Uniform',
      'Tango',
      'Sierra',
      'Foxtrot',
      'Papa',
      'Hotel',
    ]) {
      expect(prompt).toContain(tw);
    }
    expect(prompt).toContain('stand');
    expect(prompt).toContain('holding point Lima runway zero two');
  });
});

describe('groundDebrief helpers', () => {
  const emptyStats: GroundStats = {
    arrivals: 0,
    departures: 0,
    headOns: 0,
    towBacks: 0,
    goArounds: 0,
    waitedS: 0,
    phraseSum: 0,
    phraseCount: 0,
  };

  test('groundPhrasePct formats em-dash when empty and rounded percent otherwise', () => {
    expect(groundPhrasePct(emptyStats)).toBe('—');
    expect(groundPhrasePct({ ...emptyStats, phraseSum: 175, phraseCount: 2 })).toBe('88%');
  });

  test('groundDebriefRows returns expected labels and formatted values', () => {
    const rows = groundDebriefRows(
      {
        arrivals: 3,
        departures: 2,
        headOns: 1,
        towBacks: 1,
        goArounds: 0,
        waitedS: 90,
        phraseSum: 180,
        phraseCount: 2,
      },
      1250,
    );
    expect(rows).toEqual([
      { label: 'Score', value: '1,250' },
      { label: 'Landings parked', value: 3 },
      { label: 'Departures sent', value: 2 },
      { label: 'Minutes waited', value: '1.5 min' },
      { label: 'Head-ons', value: 1 },
      { label: 'Tow-backs', value: 1 },
      { label: 'Go-arounds', value: 0 },
      { label: 'Phraseology', value: '90%' },
    ]);
  });

  test('isGroundSessionEmpty detects whether anything happened', () => {
    expect(isGroundSessionEmpty({ stats: emptyStats, log: [] })).toBe(true);
    expect(
      isGroundSessionEmpty({
        stats: emptyStats,
        log: [{ kind: 'system', id: 1, time: 0, text: 'info', tone: 'info' }],
      }),
    ).toBe(true);
    expect(isGroundSessionEmpty({ stats: { ...emptyStats, arrivals: 1 }, log: [] })).toBe(false);
    expect(
      isGroundSessionEmpty({
        stats: emptyStats,
        log: [
          {
            kind: 'you',
            id: 1,
            time: 10,
            text: 'BHA205 start up approved',
            callsign: 'BHA205',
            chips: ['START UP'],
            issues: [],
            understood: true,
          },
        ],
      }),
    ).toBe(false);
  });
});
