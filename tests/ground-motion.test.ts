import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VNKT, GROUND_MAPS } from '../src/core';
import type {
  GroundAircraft,
  GroundCommand,
  GroundEvent,
  GroundResult,
  GroundSimApi,
} from '../src/core/ground/types';
import { GroundMotion } from '../src/game/groundMotion';
import { GroundSession } from '../src/game/groundSession';

function mkAc(over: Partial<GroundAircraft> & { id: number; callsign: string }): GroundAircraft {
  return {
    type: 'A320',
    kind: 'departure',
    phase: 'taxi',
    comms: 'ground',
    pos: { x: 0, z: 0 },
    headingDeg: 0,
    speedKt: 10,
    stand: 'D4',
    cleared: true,
    started: true,
    destination: 'Delhi',
    goal: null,
    via: [],
    ahead: [],
    holdShort: null,
    waiting: null,
    waitingFor: null,
    stoppedAt: null,
    ...over,
  };
}

describe('GroundMotion', () => {
  it('gives halfway position and heading', () => {
    const m = new GroundMotion();
    const prev = mkAc({ id: 1, callsign: 'A1', pos: { x: 0, z: 0 }, headingDeg: 90 });
    const cur = mkAc({ id: 1, callsign: 'A1', pos: { x: 10, z: 20 }, headingDeg: 110 });
    m.remember([prev]);
    const out = m.at([cur], 0.5);
    expect(out[0]!.pos.x).toBeCloseTo(5, 6);
    expect(out[0]!.pos.z).toBeCloseTo(10, 6);
    expect(out[0]!.headingDeg).toBeCloseTo(100, 6);
  });

  it('takes the short way round across north', () => {
    const m = new GroundMotion();
    const prev = mkAc({ id: 1, callsign: 'A1', pos: { x: 0, z: 0 }, headingDeg: 350 });
    const cur = mkAc({ id: 1, callsign: 'A1', pos: { x: 10, z: 0 }, headingDeg: 10 });
    m.remember([prev]);
    const out = m.at([cur], 0.5);
    expect(out[0]!.headingDeg).toBeCloseTo(0, 6);
  });

  it('returns a new aircraft as it is', () => {
    const m = new GroundMotion();
    m.remember([mkAc({ id: 1, callsign: 'A1', pos: { x: 0, z: 0 } })]);
    const fresh = mkAc({ id: 2, callsign: 'B1', pos: { x: 5, z: 5 }, headingDeg: 45 });
    const out = m.at([fresh], 0.5);
    expect(out[0]).toBe(fresh);
  });

  it('returns a jump of over 60 m as it is', () => {
    const m = new GroundMotion();
    const prev = mkAc({ id: 1, callsign: 'A1', pos: { x: 0, z: 0 }, headingDeg: 0 });
    const cur = mkAc({ id: 1, callsign: 'A1', pos: { x: 61, z: 0 }, headingDeg: 0 });
    m.remember([prev]);
    const out = m.at([cur], 0.5);
    expect(out[0]).toBe(cur);
  });

  it('returns an aircraft that did not move or turn as it is', () => {
    const m = new GroundMotion();
    const prev = mkAc({ id: 1, callsign: 'A1', pos: { x: 10, z: 20 }, headingDeg: 45 });
    const cur = mkAc({ id: 1, callsign: 'A1', pos: { x: 10, z: 20 }, headingDeg: 45 });
    m.remember([prev]);
    const out = m.at([cur], 0.5);
    expect(out[0]).toBe(cur);
  });

  it('does not change the inputs', () => {
    const m = new GroundMotion();
    const prev = mkAc({ id: 1, callsign: 'A1', pos: { x: 0, z: 0 }, headingDeg: 10 });
    const cur = mkAc({
      id: 1,
      callsign: 'A1',
      pos: { x: 10, z: 0 },
      headingDeg: 20,
      ahead: [
        { x: 10, z: 0 },
        { x: 20, z: 0 },
      ],
    });
    const prevCopy = JSON.parse(JSON.stringify(prev));
    const curCopy = JSON.parse(JSON.stringify(cur));
    m.remember([prev]);
    const out = m.at([cur], 0.5);
    expect(prev).toEqual(prevCopy);
    expect(cur).toEqual(curCopy);
    expect(out[0]).not.toBe(cur);
    expect(out[0]!.pos).not.toBe(cur.pos);
    expect(out[0]!.ahead).not.toBe(cur.ahead);
  });

  it('keeps the shown nose at the start of ahead', () => {
    const m = new GroundMotion();
    const prev = mkAc({ id: 1, callsign: 'A1', pos: { x: 0, z: 0 }, headingDeg: 0 });
    const cur = mkAc({
      id: 1,
      callsign: 'A1',
      pos: { x: 10, z: 0 },
      headingDeg: 0,
      ahead: [
        { x: 10, z: 0 },
        { x: 20, z: 0 },
        { x: 30, z: 0 },
      ],
    });
    m.remember([prev]);
    const out = m.at([cur], 0.5);
    expect(out[0]!.pos).toEqual({ x: 5, z: 0 });
    expect(out[0]!.ahead[0]).toEqual({ x: 5, z: 0 });
    expect(out[0]!.ahead.slice(1)).toEqual([
      { x: 20, z: 0 },
      { x: 30, z: 0 },
    ]);
  });
});

class MovingWorld implements GroundSimApi {
  time = 0;
  aircraft: GroundAircraft[] = [];

  command(_callsign: string, _cmd: GroundCommand): GroundResult {
    return { ok: true };
  }

  step(): GroundEvent[] {
    this.time += 0.5;
    for (const ac of this.aircraft) {
      ac.pos = { x: ac.pos.x + 5, z: ac.pos.z };
      ac.ahead = [
        { x: ac.pos.x, z: ac.pos.z },
        { x: ac.pos.x + 20, z: ac.pos.z },
      ];
    }
    return [];
  }
}

describe('GroundSession shownAircraft', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('moves the shown aircraft a little each update with no step backwards, and pausing leaves it in place', () => {
    const world = new MovingWorld();
    world.aircraft = [
      mkAc({
        id: 1,
        callsign: 'A1',
        pos: { x: 0, z: 0 },
        headingDeg: 90,
        ahead: [
          { x: 0, z: 0 },
          { x: 20, z: 0 },
        ],
      }),
    ];
    const session = new GroundSession({
      mode: 'beginner',
      world,
      map: GROUND_MAPS.VNKT!,
      airport: VNKT,
    });

    // One full sim tick establishes the remembered state (pos 0 -> 5).
    session.update(250);
    session.update(250);
    expect(world.time).toBe(0.5);
    // After the tick, acc is 0 so the shown position is the remembered (pre-step) position.
    expect(session.shownAircraft()[0]!.pos.x).toBeCloseTo(0, 6);

    let lastX = session.shownAircraft()[0]!.pos.x;
    for (let i = 0; i < 4; i++) {
      session.update(100);
      const x = session.shownAircraft()[0]!.pos.x;
      expect(x).toBeGreaterThan(lastX);
      lastX = x;
    }

    session.setPaused(true);
    const pausedX = session.shownAircraft()[0]!.pos.x;
    session.update(100);
    session.update(100);
    expect(session.shownAircraft()[0]!.pos.x).toBe(pausedX);
  });
});
