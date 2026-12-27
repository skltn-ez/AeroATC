import { describe, expect, test } from 'vitest';
import { EHAM, EGLL, VNKT } from '../src/core';
import { words } from '../src/phraseology/normalize';
import { parse, type AcContext } from '../src/phraseology/parser';

const KLM: AcContext = { callsign: 'KLM1234', alt: 7000, hdg: 90, ias: 250, qnhGiven: false };
const EHAM_CTX = { airport: EHAM, qnh: 1013, aircraft: [KLM] };

const HANDOFF = { type: 'handoff', to: 'tower' } as const;
const REF = 'KLM1234, contact Schiphol Tower 118.280';

function expectHandoff(input: string, ctx = EHAM_CTX) {
  const r = parse(input, ctx);
  expect(r.callsign).toBe(ctx.aircraft[0]!.callsign);
  expect(r.commands).toEqual([HANDOFF]);
  // No issue except the benign unknown-words bucket is not expected here.
  expect(r.issues).toEqual([]);
}

describe('frequency forms (Whisper artefacts)', () => {
  test('reference parses cleanly', () => {
    expectHandoff(REF);
  });

  test.each([
    'KLM1234, contact Schiphol Tower 118, decimal 280',
    'KLM1234, contact Schiphol Tower 118, decimal, 280',
    'KLM1234, contact Schiphol Tower 118 decimal 280',
    'KLM1234, contact Schiphol Tower 118, 280',
    'KLM1234, contact Schiphol Tower 118.28',
    'KLM1234, contact Schiphol Tower one one eight, decimal two eight zero',
  ])('same handoff with no extra issue: %s', (input) => {
    expectHandoff(input);
  });

  test('skiphol tower is understood as Schiphol Tower', () => {
    expectHandoff('KLM1234, contact skiphol tower 118.280');
  });

  test('skip hol tower is understood as Schiphol Tower', () => {
    expectHandoff('KLM1234, contact skip hol tower 118.280');
  });

  test.each(['Clear dials approach', 'Clear ILS approach', 'cleared ILS approach'])(
    '%s is the ILS clearance',
    (said) => {
      const r = parse(`KLM1234, turn right heading 155. ${said} runway 18R.`, EHAM_CTX);
      expect(r.commands.map((c) => c.type)).toEqual(['heading', 'ils']);
    },
  );

  test('numbers that are not a frequency are left alone', () => {
    const r = parse('KLM1234, fly heading 120, reduce speed 180', EHAM_CTX);
    expect(r.commands.map((c) => c.type)).toEqual(['heading', 'speed']);
    expect(words('fly heading 120, 280')).not.toContain('decimal');
    expect(words('contact tower 118, 280')).toContain('decimal');
  });

  test('Heathrow tower frequency form parses with EGLL name and frequency', () => {
    const ctx = {
      airport: EGLL,
      qnh: 1013,
      aircraft: [{ callsign: 'BAW123', alt: 7000, hdg: 270, ias: 250, qnhGiven: false } as AcContext],
    };
    // "118, decimal 505" is a Whisper-style split of 118.505 (Heathrow Tower).
    expectHandoff('BAW123, contact Heathrow Tower 118, decimal 505', ctx);
  });

  test('Kathmandu tower frequency form parses with VNKT name and frequency', () => {
    const ctx = {
      airport: VNKT,
      qnh: VNKT.qnh,
      aircraft: [{ callsign: 'BHA123', alt: 15000, hdg: 22, ias: 200, qnhGiven: false } as AcContext],
    };
    // "118, decimal 100" is a Whisper-style split of 118.100 (Kathmandu Tower).
    expectHandoff('BHA123, contact Kathmandu Tower 118, decimal 100', ctx);
  });
});
