import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import type { GroundAircraft } from '../src/core/ground/types';
import { phoneShape } from '../src/ui/phone';
import {
  callingBadge,
  initialPanel,
  latestCall,
  panelAfterTab,
  panelAfterTurn,
  runwayBadge,
  waitingBadge,
} from '../src/ui/phoneParts';

test('a tab tap closes the open sheet upright and keeps it open sideways', () => {
  expect(panelAfterTab('aircraft', 'aircraft', false)).toBe('none');
  expect(panelAfterTab('aircraft', 'radio', false)).toBe('radio');
  expect(panelAfterTab('none', 'aircraft', false)).toBe('aircraft');
  expect(panelAfterTab('aircraft', 'aircraft', true)).toBe('aircraft');
  expect(panelAfterTab('aircraft', 'radio', true)).toBe('radio');
});

test('turning sideways with no panel opens the aircraft list, except in a lesson', () => {
  expect(panelAfterTurn('none', true)).toBe('aircraft');
  expect(panelAfterTurn('radio', true)).toBe('radio');
  expect(panelAfterTurn('none', false)).toBe('none');
  expect(panelAfterTurn('none', true, true)).toBe('none');
});

test('a phone game starts with no panel upright and the aircraft list sideways', () => {
  expect(initialPanel(false)).toBe('none');
  expect(initialPanel(true)).toBe('aircraft');
  expect(initialPanel(true, true)).toBe('none');
});

test('the call strip shows the latest non-system call, or who is on the air now', () => {
  const log = [
    { kind: 'pilot' as const, callsign: 'KLM1426', text: 'turning left heading 270' },
    { kind: 'system' as const, text: 'handed off to Tower' },
    { kind: 'you' as const, callsign: null, text: 'KLM1426 descend altitude 3000' },
    { kind: 'system' as const, text: 'readback correct' },
  ];
  const quiet = { playerKeyed: false, current: null };
  expect(latestCall(log, quiet)).toEqual({ text: 'YOU: KLM1426 descend altitude 3000', tx: '' });
  expect(latestCall(log.slice(0, 2), quiet)).toEqual({
    text: 'KLM1426: turning left heading 270',
    tx: '',
  });
  expect(latestCall([], quiet)).toEqual({ text: 'No radio calls yet', tx: '' });
  expect(latestCall(log, { playerKeyed: true, current: null })).toEqual({
    text: 'YOU transmitting',
    tx: 'me',
  });
  expect(latestCall(log, { playerKeyed: false, current: { from: 'KLM1426' } })).toEqual({
    text: 'KLM1426 transmitting',
    tx: 'busy',
  });
});

test('the aircraft badge counts only aircraft calling the player', () => {
  const fleet = [
    { callsign: 'KLM1', comms: 'app' },
    { callsign: 'KLM2', comms: 'app', landClear: true },
    { callsign: 'KLM3', comms: 'app', takeoffClear: true },
    { callsign: 'KLM4', comms: 'app' },
    { callsign: 'KLM5', comms: 'departure' },
  ];
  const contacted = new Set(['KLM4']);
  expect(callingBadge(fleet, 'app', (cs) => contacted.has(cs))).toBe(1);
  expect(callingBadge(fleet.slice(1), 'app', () => false)).toBe(1);
  expect(callingBadge([], 'app', () => false)).toBeNull();
});

function ac(overrides: Partial<GroundAircraft> = {}): GroundAircraft {
  return {
    id: 1,
    callsign: 'BHA205',
    type: 'A320',
    kind: 'departure',
    phase: 'parked',
    comms: 'ground',
    pos: { x: 0, z: 0 },
    headingDeg: 0,
    speedKt: 0,
    stand: '5',
    cleared: true,
    started: false,
    goal: null,
    via: [],
    ahead: [],
    holdShort: null,
    waiting: null,
    waitingFor: null,
    stoppedAt: null,
    ...overrides,
  };
}

test('the ground aircraft badge counts aircraft waiting for the player', () => {
  const fleet = [
    ac({ waiting: 'clearance' }),
    ac({ waiting: 'headOn' }),
    ac({ waiting: 'traffic' }),
    ac({ comms: 'tower', waiting: 'clearance' }),
    ac({ waiting: 'told' }),
  ];
  expect(waitingBadge(fleet)).toBe(3);
  expect(waitingBadge([ac({ waiting: 'traffic' })])).toBeNull();
  expect(waitingBadge([ac({ phase: 'parked', kind: 'departure', cleared: false })])).toBe(1);
});

test('the runway badge shows a bang when the runway is busy or warns', () => {
  expect(runwayBadge('ok')).toBeNull();
  expect(runwayBadge('busy')).toBe('!');
  expect(runwayBadge('warn')).toBe('!');
});

test('phoneShape spots sideways phones and the on-screen keyboard', () => {
  expect(phoneShape({ w: 360, h: 740, visualH: 740, visualTop: 0, zoom: 1 })).toEqual({
    wide: false,
    kb: false,
    height: 740,
    top: 0,
  });
  expect(phoneShape({ w: 863, h: 360, visualH: 360, visualTop: 0, zoom: 1 }).wide).toBe(true);
  expect(phoneShape({ w: 360, h: 740, visualH: 420, visualTop: 120, zoom: 1 })).toEqual({
    wide: false,
    kb: true,
    height: 420,
    top: 120,
  });
  expect(phoneShape({ w: 360, h: 740, visualH: 300, visualTop: 0, zoom: 1.5 }).kb).toBe(false);
});

test('every selector in phone.css starts with html.phone or html.touch', () => {
  const css = readFileSync(new URL('../src/ui/phone.css', import.meta.url), 'utf8');
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...stripped.matchAll(/([^{}]+)\{/g)].flatMap((m) =>
    m[1]!.split(',').map((s) => s.trim()),
  );
  expect(selectors.length).toBeGreaterThan(50);
  expect(selectors.filter((s) => !s.startsWith('html.phone') && !s.startsWith('html.touch'))).toEqual([]);
});
