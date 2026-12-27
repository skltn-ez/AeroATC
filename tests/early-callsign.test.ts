import { describe, expect, it } from 'vitest';
import { GROUND_MAPS, VNKT } from '../src/core';
import type {
  GroundAircraft,
  GroundCommand,
  GroundEvent,
  GroundResult,
  GroundSimApi,
} from '../src/core/ground/types';
import { GroundSession } from '../src/game/groundSession';
import { scenarioById } from '../src/game/scenarios';
import { Session } from '../src/game/session';
import { DEFAULT_SETTINGS } from '../src/game/settings';
import { earlyCallsign } from '../src/phraseology/callsign';
import { words } from '../src/phraseology/normalize';

const AIR = VNKT.airlines;

describe('earlyCallsign', () => {
  it('recognises a half-said airline name when exactly one aircraft fits', () => {
    expect(earlyCallsign(words('Buddha'), ['BHA602', 'YTE671'], AIR)).toBe('BHA602');
    expect(earlyCallsign(words('Buddha'), ['BHA602', 'NYT671'], AIR)).toBe('BHA602');
    expect(earlyCallsign(words('Buddha Air'), ['BHA602', 'NYT671'], AIR)).toBe('BHA602');
    expect(earlyCallsign(words('Buddha Air 602'), ['BHA602', 'NYT671'], AIR)).toBe('BHA602');
    expect(earlyCallsign(words('Yeti'), ['BHA602', 'NYT671'], AIR)).toBe('NYT671');
    expect(earlyCallsign(words('NYT'), ['BHA602', 'NYT671'], AIR)).toBe('NYT671');
  });

  it('waits for enough of a flight number to tell similar callsigns apart', () => {
    const on = ['BHA602', 'BHA655'];
    expect(earlyCallsign(words('Buddha'), on, AIR)).toBeNull();
    expect(earlyCallsign(words('Buddha 6'), on, AIR)).toBeNull();
    expect(earlyCallsign(words('Buddha 60'), on, AIR)).toBe('BHA602');
    expect(earlyCallsign(words('Buddha six'), on, AIR)).toBeNull();
    expect(earlyCallsign(words('Buddha six zero'), on, AIR)).toBe('BHA602');
  });

  it('follows flight numbers that contain letters', () => {
    const on = ['THY3HM', 'THY3KC'];
    expect(earlyCallsign(words('Turkish 3'), on, AIR)).toBeNull();
    expect(earlyCallsign(words('Turkish 3 hotel'), on, AIR)).toBe('THY3HM');
  });

  it('recognises a full callsign with words after it', () => {
    const on = ['BHA602', 'BHA655'];
    expect(earlyCallsign(words('Buddha 602 taxi to stand'), on, AIR)).toBe('BHA602');
    expect(earlyCallsign(words('Buddha Air 602, taxi to stand 5'), on, AIR)).toBe('BHA602');
  });

  it('rejects short names, stray digits, trailing words and an empty frequency', () => {
    expect(earlyCallsign(words('Bu'), ['BHA602'], AIR)).toBeNull();
    expect(earlyCallsign(words('BH'), ['BHA602'], AIR)).toBeNull();
    expect(earlyCallsign(words('Buddha 9'), ['BHA602'], AIR)).toBeNull();
    expect(earlyCallsign(words('Buddha taxi'), ['BHA602'], AIR)).toBeNull();
    expect(earlyCallsign(words('Buddha Air taxi'), ['BHA602'], AIR)).toBeNull();
    expect(earlyCallsign(words('Buddha'), [], AIR)).toBeNull();
    expect(earlyCallsign([], ['BHA602'], AIR)).toBeNull();
  });
});

function mkAc(over: Partial<GroundAircraft> & { callsign: string; id: number }): GroundAircraft {
  return {
    type: 'A320',
    kind: 'departure',
    phase: 'parked',
    comms: 'ground',
    pos: { x: 0, z: 0 },
    headingDeg: 0,
    speedKt: 0,
    stand: 'D4',
    cleared: true,
    started: true,
    destination: 'Delhi',
    goal: null,
    via: [],
    ahead: [],
    holdShort: null,
    waiting: 'clearance',
    waitingFor: null,
    stoppedAt: 0,
    ...over,
  };
}

class FakeWorld implements GroundSimApi {
  time = 0;
  aircraft: GroundAircraft[] = [];
  command(_callsign: string, _cmd: GroundCommand): GroundResult {
    return { ok: true };
  }
  step(): GroundEvent[] {
    this.time += 0.5;
    return [];
  }
}

function makeGroundSession(world: FakeWorld) {
  return new GroundSession({
    mode: 'beginner',
    world,
    map: GROUND_MAPS.VNKT!,
    airport: VNKT,
  });
}

describe('early callsign in sessions', () => {
  it('GroundSession.partial highlights from earlyCallsign and clears on null or empty', () => {
    const world = new FakeWorld();
    world.aircraft = [mkAc({ id: 1, callsign: 'BHA602' }), mkAc({ id: 2, callsign: 'BHA655' })];
    const s = makeGroundSession(world);

    s.partial('Buddha');
    expect(s.heard).toBeNull();
    s.partial('Buddha 6');
    expect(s.heard).toBeNull();
    s.partial('Buddha 60');
    expect(s.heard).toBeNull(); // one transcript may be a guess: two Buddhas are on frequency
    s.partial('Buddha 602');
    expect(s.heard).toBe('BHA602');
    s.partial('Buddha 60 taxi');
    expect(s.heard).toBeNull();
    s.partial('Buddha taxi');
    expect(s.heard).toBeNull();
    s.partial('Buddha 602 taxi');
    s.partial('Buddha 602 taxi to');
    expect(s.heard).toBe('BHA602');
    s.partial(null);
    expect(s.heard).toBeNull();
    // Whisper guesses a number before it is said, then takes it back
    s.partial('Buddha 655');
    s.partial('Buddha');
    s.partial('Buddha 602');
    expect(s.heard).toBeNull();
    s.partial('Buddha 602 hold');
    expect(s.heard).toBe('BHA602');
    s.partial('');
    expect(s.heard).toBeNull();
  });

  it('GroundSession.partial uses the real Kathmandu airlines', () => {
    const world = new FakeWorld();
    world.aircraft = [mkAc({ id: 1, callsign: 'BHA602' }), mkAc({ id: 2, callsign: 'NYT671' })];
    const s = makeGroundSession(world);

    s.partial('Buddha');
    expect(s.heard).toBe('BHA602');
    s.partial('Yeti');
    expect(s.heard).toBe('NYT671');
    s.partial(null);
    expect(s.heard).toBeNull();
  });

  it('Session.hear highlights from a half-said callsign and clears on empty text', () => {
    const s = new Session(scenarioById('tut-heading'), DEFAULT_SETTINGS);
    const ac = s.sim.byCallsign('KLM1426')!;

    const r = s.hear('KLM one');
    expect(Array.isArray(r.commands)).toBe(true);
    expect(s.heardId).toBe(ac.id);

    s.hear('Speedbird four');
    expect(s.heardId).toBeNull();

    s.hear('KLM 14');
    expect(s.heardId).toBe(ac.id);

    s.hear('');
    expect(s.heardId).toBeNull();
  });

  it('Session.hear waits when two similar callsigns fit', () => {
    const s = new Session(scenarioById('tut-heading'), DEFAULT_SETTINGS);
    const ac = s.sim.byCallsign('KLM1426')!;
    const other = s.sim.spawn({
      kind: 'arrival',
      callsign: 'KLM1455',
      type: 'B738',
      onFrequency: true,
    });

    s.hear('KLM 14');
    expect(s.heardId).toBeNull();
    s.hear('KLM 145');
    expect(s.heardId).toBeNull(); // may be a guess: wait for the next transcript to agree
    s.hear('KLM 1455');
    expect(s.heardId).toBe(other.id);
    s.hear('KLM 142', true); // typed text is no guess
    expect(s.heardId).toBe(ac.id);
    s.hear('');
    expect(s.heardId).toBeNull();
  });
});
