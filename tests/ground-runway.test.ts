import { expect, test } from 'vitest';
import { GROUND_MAPS, VNKT } from '../src/core';
import { GroundWorld } from '../src/core/ground/groundWorld';
import type {
  GroundCommand,
  GroundEvent,
  GroundResult,
  GroundSimApi,
  RunwayState,
} from '../src/core/ground/types';
import { runwayBoard, runwayClock } from '../src/ui/groundRunway';

const map = GROUND_MAPS.VNKT!;

/** A sim that only answers what the runway board asks of it. */
class FakeSim implements GroundSimApi {
  time = 0;
  aircraft: GroundSimApi['aircraft'] = [];
  final: { callsign: string; eta: number; type?: string; stand?: string | null }[] = [];
  state: RunwayState = { by: null, why: 'free' };
  runwayState(): RunwayState {
    return this.state;
  }
  command(_callsign: string, _cmd: GroundCommand): GroundResult {
    return { ok: true };
  }
  step(): GroundEvent[] {
    return [];
  }
}

function withFinal(f: { callsign: string; eta: number; type?: string; stand?: string | null }[]): FakeSim {
  const sim = new FakeSim();
  sim.final = f;
  return sim;
}

test('a free runway with nothing on final reads Free, in the ok tone', () => {
  const board = runwayBoard(new FakeSim());
  expect(board.state).toBe('Free');
  expect(board.tone).toBe('ok');
  expect(board.by).toBeNull();
  expect(board.next).toEqual([]);
});

test('a landing and a line-up name the aircraft', () => {
  const sim = new FakeSim();
  sim.state = { by: 'BHA555', why: 'landing' };
  expect(runwayBoard(sim)).toMatchObject({ state: 'BHA555 landing', tone: 'busy', by: 'BHA555' });
  sim.state = { by: 'BHA555', why: 'vacating' };
  expect(runwayBoard(sim).state).toBe('BHA555 still on the runway: taxi it in');
  sim.state = { by: 'RNA201', why: 'lineup' };
  expect(runwayBoard(sim).state).toBe('RNA201 lining up');
  sim.state = { by: 'RNA201', why: 'takeoff' };
  expect(runwayBoard(sim).state).toBe('RNA201 taking off');
});

test('next keeps the three soonest landings inside six minutes', () => {
  const sim = withFinal([
    { callsign: 'LATE1', eta: 500, type: 'A320', stand: '6' },
    { callsign: 'FAR1', eta: 200, type: 'A320', stand: '6' },
    { callsign: 'NEAR1', eta: 40, type: 'AT72', stand: 'D2' },
    { callsign: 'MID1', eta: 130, type: 'A320', stand: '5' },
    { callsign: 'SOON1', eta: 95, type: 'B738', stand: '7' },
  ]);
  const board = runwayBoard(sim);
  expect(board.next.map((n) => n.callsign)).toEqual(['NEAR1', 'SOON1', 'MID1']);
  expect(board.next[0]).toEqual({
    callsign: 'NEAR1',
    type: 'AT72',
    stand: 'D2',
    inText: '0:40',
    soon: true,
  });
  expect(board.next[1]!.inText).toBe('1:35');
  expect(board.next[1]!.soon).toBe(false);
});

test('a landing less than 90 s away warns while an aircraft still vacates', () => {
  const sim = withFinal([{ callsign: 'NEXT1', eta: 60, type: 'A320', stand: '5' }]);
  sim.state = { by: 'BHA555', why: 'vacating' };
  expect(runwayBoard(sim).tone).toBe('warn');
  sim.final = [{ callsign: 'NEXT1', eta: 120, type: 'A320', stand: '5' }];
  expect(runwayBoard(sim).tone).toBe('busy');
});

test('times count from now, not from the start of the session', () => {
  const sim = withFinal([{ callsign: 'NEXT1', eta: 1000, type: 'A320', stand: '5' }]);
  sim.time = 925;
  expect(runwayBoard(sim).next[0]).toMatchObject({ inText: '1:15', soon: false });
});

test('the clock is m:ss and never negative', () => {
  expect(runwayClock(0)).toBe('0:00');
  expect(runwayClock(59.4)).toBe('0:59');
  expect(runwayClock(600)).toBe('10:00');
  expect(runwayClock(-12)).toBe('0:00');
});

const freshWorld = () =>
  new GroundWorld(map, VNKT, { seed: 2, arrivalsPerHour: 0, departuresPerHour: 0, startParked: 0 });

test('a real landing reads landing, then vacating, then free once taxied in', () => {
  const world = freshWorld();
  world.final.push({ callsign: 'BHA555', type: 'AT72', eta: 100, stand: 'D2' });
  const find = () => world.sim.aircraft.find((a) => a.callsign === 'BHA555');

  let landing = false;
  for (let i = 0; i < 6000 && !landing; i++) {
    world.step();
    if (world.runwayState().why === 'landing') landing = true;
  }
  expect(landing).toBe(true);
  expect(world.runwayState()).toEqual({ by: 'BHA555', why: 'landing' });

  let vacating = false;
  for (let i = 0; i < 6000 && !vacating; i++) {
    world.step();
    if (world.runwayState().why === 'vacating' && find()!.waiting) vacating = true;
  }
  expect(vacating).toBe(true);
  expect(world.runwayState().by).toBe('BHA555');
  expect(find()!.waiting).toBe('clearance');
  expect(runwayBoard(world).state).toBe('BHA555 still on the runway: taxi it in');

  expect(world.command('BHA555', { type: 'taxi', to: { kind: 'stand', id: 'D2' }, via: ['B', 'H'] })).toEqual(
    { ok: true },
  );
  let free = false;
  for (let i = 0; i < 8000 && !free; i++) {
    world.step();
    if (world.runwayState().why === 'free') free = true;
  }
  expect(free).toBe(true);
  expect(world.runwayState()).toEqual({ by: null, why: 'free' });
  expect(runwayBoard(world).tone).toBe('ok');
});
