import { expect, test } from 'vitest';
import { GROUND_MAPS } from '../src/core';
import type { GroundAircraft } from '../src/core/ground/types';
import {
  availableActions,
  categorizeStrips,
  formatWait,
  isWaitingForPlayer,
  stripRouteText,
  stripStateText,
} from '../src/ui/groundStrips';

const map = GROUND_MAPS.VNKT!;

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

test('categorizeStrips splits into the three lists and excludes parked arrivals / none comms', () => {
  const arrTaxi = ac({ id: 1, callsign: 'AIC215', kind: 'arrival', phase: 'taxi', stand: '3' });
  const arrParked = ac({ id: 2, callsign: 'QTR650', kind: 'arrival', phase: 'parked', stand: '4' });
  const depNone = ac({ id: 3, callsign: 'THY727', kind: 'departure', phase: 'parked', comms: 'none' });
  const depReady = ac({ id: 4, callsign: 'BHA205', kind: 'departure', phase: 'parked', comms: 'ground' });
  const depTaxi = ac({ id: 5, callsign: 'RNA401', kind: 'departure', phase: 'taxi', comms: 'ground' });
  const depTower = ac({ id: 6, callsign: 'UAE230', kind: 'departure', phase: 'lineup', comms: 'tower' });

  const lists = categorizeStrips([arrTaxi, arrParked, depNone, depReady, depTaxi, depTower]);
  expect(lists.arrivals.map((a) => a.callsign)).toEqual(['AIC215']);
  expect(lists.readyAtStand.map((a) => a.callsign)).toEqual(['BHA205']);
  expect(lists.departuresTaxiing.map((a) => a.callsign)).toEqual(['RNA401', 'UAE230']);
});

test('categorizeStrips sorts waiting longest first, then by id, with tower last in departuresTaxiing', () => {
  const moving = ac({ id: 1, callsign: 'A1', phase: 'taxi', waiting: null });
  const waitShort = ac({ id: 2, callsign: 'A2', phase: 'taxi', waiting: 'clearance', stoppedAt: 100 });
  const waitLong = ac({ id: 3, callsign: 'A3', phase: 'taxi', waiting: 'headOn', stoppedAt: 40 });
  const tower = ac({
    id: 0,
    callsign: 'A0',
    phase: 'taxi',
    comms: 'tower',
    waiting: 'runwayHold',
    stoppedAt: 10,
  });
  const moving2 = ac({ id: 4, callsign: 'A4', phase: 'taxi', waiting: 'traffic', stoppedAt: 20 });

  const lists = categorizeStrips([moving, waitShort, waitLong, tower, moving2]);
  expect(lists.departuresTaxiing.map((a) => a.callsign)).toEqual(['A3', 'A2', 'A1', 'A4', 'A0']);
});

test('isWaitingForPlayer and formatWait', () => {
  expect(isWaitingForPlayer(ac({ comms: 'ground', waiting: 'clearance' }))).toBe(true);
  expect(isWaitingForPlayer(ac({ comms: 'ground', waiting: 'headOn' }))).toBe(true);
  expect(isWaitingForPlayer(ac({ comms: 'ground', waiting: 'told' }))).toBe(true);
  expect(isWaitingForPlayer(ac({ comms: 'ground', waiting: 'runwayHold' }))).toBe(true);
  expect(isWaitingForPlayer(ac({ comms: 'ground', waiting: 'traffic' }))).toBe(false);
  expect(isWaitingForPlayer(ac({ comms: 'tower', waiting: 'runwayHold' }))).toBe(false);

  expect(formatWait(0)).toBe('0:00');
  expect(formatWait(5)).toBe('0:05');
  expect(formatWait(65)).toBe('1:05');
});

test('stripRouteText and stripStateText produce expected words', () => {
  expect(stripRouteText(ac({ kind: 'arrival', stand: '5' }))).toBe('→ 5');
  expect(stripRouteText(ac({ kind: 'departure', stand: '5', goal: { kind: 'hold', id: 'L' } }))).toBe(
    'stand 5 → L',
  );

  expect(stripStateText(ac({ phase: 'parked', cleared: false }))).toBe('waiting for you');
  expect(stripStateText(ac({ phase: 'parked', cleared: true, started: true }))).toBe('start-up approved');
  expect(stripStateText(ac({ phase: 'taxi', via: ['F', 'P'] }))).toBe('taxi via F, P');
  expect(stripStateText(ac({ phase: 'taxi', waiting: 'told', holdShort: 'P2' }))).toBe('holding short of P2');
  expect(stripStateText(ac({ phase: 'taxi', waiting: 'headOn', waitingFor: 'BHA205' }))).toBe(
    'head-on with BHA205',
  );
  expect(stripStateText(ac({ phase: 'vacating', kind: 'arrival' }))).toBe('vacating runway');
});

test('availableActions returns only sensible actions for the current state', () => {
  expect(availableActions(ac({ comms: 'tower' }), map)).toEqual([]);
  expect(availableActions(ac({ phase: 'taxi', waiting: 'headOn' }), map)).toEqual(['taxi', 'towBack']);

  // Parked departure progression: clearance -> startup -> pushback (stand 5) or taxi (stand D1)
  expect(availableActions(ac({ phase: 'parked', cleared: false }), map)).toEqual(['clearance']);
  expect(availableActions(ac({ phase: 'parked', cleared: true, started: false }), map)).toEqual(['startup']);
  expect(availableActions(ac({ phase: 'parked', cleared: true, started: true, stand: '5' }), map)).toEqual([
    'pushNorth',
    'pushSouth',
  ]);
  expect(availableActions(ac({ phase: 'parked', cleared: true, started: true, stand: 'D1' }), map)).toEqual([
    'taxi',
  ]);

  // Arrival vacating
  expect(availableActions(ac({ kind: 'arrival', phase: 'vacating' }), map)).toEqual(['taxi']);

  // Taxiing, holding, and at runway hold
  expect(availableActions(ac({ phase: 'taxi', waiting: null }), map)).toEqual([
    'taxi',
    'holdPosition',
    'giveWay',
  ]);
  expect(availableActions(ac({ phase: 'taxi', waiting: 'told' }), map)).toEqual([
    'taxi',
    'continueTaxi',
    'giveWay',
  ]);
  expect(availableActions(ac({ phase: 'taxi', waiting: 'runwayHold' }), map)).toEqual([
    'taxi',
    'contactTower',
  ]);
});

test('stripRouteText shows taxiway state when a departure left its stand', () => {
  expect(
    stripRouteText(ac({ kind: 'departure', phase: 'taxi', stand: null, goal: { kind: 'hold', id: 'L' } })),
  ).toBe('→ L');
  expect(
    stripRouteText(ac({ kind: 'departure', phase: 'taxi', stand: null, goal: null, comms: 'ground' })),
  ).toBe('on the taxiway');
  expect(
    stripRouteText(
      ac({
        kind: 'departure',
        phase: 'lineup',
        stand: null,
        goal: { kind: 'hold', id: 'L' },
        comms: 'tower',
      }),
    ),
  ).toBe('→ L');
  expect(
    stripRouteText(ac({ kind: 'departure', phase: 'lineup', stand: null, goal: null, comms: 'tower' })),
  ).toBe('with Tower');
});
