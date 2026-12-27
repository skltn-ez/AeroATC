import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest';
import { EHAM, GROUND_MAPS, VNKT, type Command } from '../src/core';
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
import { parseGround, type GroundParseContext } from '../src/phraseology/ground';
import { parse, type AcContext } from '../src/phraseology/parser';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const map = GROUND_MAPS.VNKT!;
const aircraft = [
  { callsign: 'BHA205', type: 'AT72', kind: 'arrival' as const, stand: '5', destination: 'Delhi' },
  { callsign: 'RNA893', type: 'A320', kind: 'departure' as const, stand: '4', destination: 'Kathmandu' },
  { callsign: 'BHA360', type: 'AT72', kind: 'departure' as const, stand: 'N12', destination: 'Pokhara' },
  { callsign: 'IGO201', type: 'A320', kind: 'departure' as const, stand: 'D1', destination: 'Dubai' },
];

const ctx: GroundParseContext = {
  map,
  airlines: VNKT.airlines,
  aircraft,
  towerName: 'Kathmandu Tower',
  towerMhz: '118.1',
  defaultCallsign: 'BHA205',
};

function g(text: string, extra: Partial<GroundParseContext> = {}) {
  return parseGround(text, { ...ctx, ...extra });
}

describe('ground standby parser', () => {
  test('standby alone', () => {
    expect(g('Buddha Air 205 standby').commands).toEqual([{ type: 'standby' }]);
  });

  test('standby for pushback gives only standby', () => {
    expect(g('Buddha Air 205 standby for pushback').commands).toEqual([{ type: 'standby' }]);
  });

  test('standby for start up gives only standby', () => {
    expect(g('Buddha Air 205 standby for start up').commands).toEqual([{ type: 'standby' }]);
  });

  test('standby, start up approved gives only standby', () => {
    expect(g('Buddha Air 205 standby start up approved').commands).toEqual([{ type: 'standby' }]);
  });

  test('pushback, standby gives only standby', () => {
    expect(g('Buddha Air 205 pushback standby').commands).toEqual([{ type: 'standby' }]);
  });

  test('start up approved, standby for pushback gives startup + standby', () => {
    expect(g('Buddha Air 205 start up approved standby for pushback').commands).toEqual([
      { type: 'startup' },
      { type: 'standby' },
    ]);
  });

  test('after standby keep only holdPosition and holdShort', () => {
    expect(g('Buddha Air 205 standby hold position').commands).toEqual([
      { type: 'standby' },
      { type: 'holdPosition' },
    ]);
    expect(g('Buddha Air 205 standby hold short of Papa 2').commands).toEqual([
      { type: 'standby' },
      { type: 'holdShort', of: 'P2' },
    ]);
    expect(g('Buddha Air 205 standby taxi to stand 4 via Foxtrot').commands).toEqual([{ type: 'standby' }]);
  });

  test('before standby drop clearance unless cleared to ...', () => {
    expect(g('Buddha Air 205 cleared to Delhi standby').commands).toEqual([
      { type: 'clearance' },
      { type: 'standby' },
    ]);
    expect(g('Buddha Air 205 route clearance standby').commands).toEqual([{ type: 'standby' }]);
  });

  test('standby for pushback, hold position keeps the hold', () => {
    expect(g('Buddha Air 205 standby for pushback, hold position').commands).toEqual([
      { type: 'standby' },
      { type: 'holdPosition' },
    ]);
  });

  test('only one standby in result', () => {
    expect(g('Buddha Air 205 standby standby').commands).toEqual([{ type: 'standby' }]);
  });

  test('misheard standby forms', () => {
    const r1 = g('Royal Nepal eight niner, three start by.', { defaultCallsign: undefined });
    expect(r1.callsign).toBe('RNA893');
    expect(r1.commands).toEqual([{ type: 'standby' }]);

    const r2 = g('Royal Nepal eight nine or three is stand by.', { defaultCallsign: undefined });
    expect(r2.callsign).toBe('RNA893');
    expect(r2.commands).toEqual([{ type: 'standby' }]);

    const r3 = g('Buddha Air three six zero, stand away.', { defaultCallsign: undefined });
    expect(r3.callsign).toBe('BHA360');
    expect(r3.commands).toEqual([{ type: 'standby' }]);
  });

  test('start up approved and taxi to stand five unchanged', () => {
    expect(g('Buddha Air 205 start up approved').commands).toEqual([{ type: 'startup' }]);
    expect(g('Buddha Air 205 taxi to stand 5 via Foxtrot').commands).toEqual([
      { type: 'taxi', to: { kind: 'stand', id: '5' }, via: ['F'] },
    ]);
  });
});

const ac: AcContext[] = [
  { callsign: 'KLM1426', alt: 5000, hdg: 270, ias: 220, qnhGiven: false, tgtAlt: 3000 },
  { callsign: 'TRA6015', alt: 0, hdg: 240, ias: 0, qnhGiven: false },
];

function ap(text: string, role: 'approach' | 'tower' = 'approach') {
  return parse(text, { airport: EHAM, qnh: 1013, aircraft: ac, role });
}

describe('approach/tower standby parser', () => {
  test('approach standby alone', () => {
    const r = ap('KLM1426 standby');
    expect(r.callsign).toBe('KLM1426');
    expect(r.commands).toEqual([{ type: 'standby' } as Command]);
  });

  test('approach standby for ... swallows rest', () => {
    const r = ap('KLM1426 standby for descent');
    expect(r.commands).toEqual([{ type: 'standby' } as Command]);
  });

  test('approach standby on ... swallows rest', () => {
    const r = ap('KLM1426 standby on that');
    expect(r.commands).toEqual([{ type: 'standby' } as Command]);
  });

  test('tower standby drops lineUp/takeoff/land after it', () => {
    const r = ap('TRA6015 standby runway 24 cleared for takeoff', 'tower');
    expect(r.commands.map((c) => c.type)).toEqual(['standby']);
  });

  test('tower standby keeps other instructions after it', () => {
    const r = ap('TRA6015 standby contact departure 119.055', 'tower');
    expect(r.commands.map((c) => c.type)).toEqual(['standby', 'handoff']);
  });

  test('tower standby for swallows rest', () => {
    const r = ap('TRA6015 standby for lineup', 'tower');
    expect(r.commands).toEqual([{ type: 'standby' } as Command]);
  });
});

// --- GroundSession ---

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
  pendingEvents: GroundEvent[] = [];
  commands: { callsign: string; cmd: GroundCommand }[] = [];
  command(callsign: string, cmd: GroundCommand): GroundResult {
    this.commands.push({ callsign, cmd });
    return { ok: true };
  }
  step(): GroundEvent[] {
    this.time += 0.5;
    const ev = this.pendingEvents;
    this.pendingEvents = [];
    return ev;
  }
}

function makeSession(world: FakeWorld) {
  return new GroundSession({ mode: 'beginner', world, map: GROUND_MAPS.VNKT!, airport: VNKT });
}

function tick(session: GroundSession, n = 1) {
  for (let i = 0; i < n * 2; i++) {
    vi.advanceTimersByTime(250);
    session.update(250);
  }
  session.radio.update();
}

async function drain(session: GroundSession, ms = 8000) {
  for (let t = 0; t < ms; t += 100) {
    await vi.advanceTimersByTimeAsync(100);
    session.radio.update();
  }
}

describe('GroundSession standby', () => {
  it('standby readback, no approval, no repeat within 170s, repeat afterwards', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({
      id: 1,
      callsign: 'THY3HM',
      kind: 'departure',
      phase: 'parked',
      waiting: 'clearance',
    });
    world.aircraft = [pilot];
    world.pendingEvents.push({ type: 'call', ac: pilot, what: 'startup' });
    const s = makeSession(world);

    tick(s, 1);
    await drain(s);
    const calls = () => s.log.filter((e) => e.kind === 'pilot' && e.callsign === 'THY3HM');
    expect(calls().length).toBe(1);
    expect(calls()[0]!.text.toLowerCase()).toContain('request start up');

    s.select('THY3HM');
    s.transmit('standby', 'typed');
    await drain(s);

    const pilotLines = calls();
    // original call + standby readback
    expect(pilotLines.length).toBe(2);
    expect(pilotLines[1]!.text).toBe('Standing by, THY3HM');
    // no approval/startup command applied
    expect(world.commands).toEqual([{ callsign: 'THY3HM', cmd: { type: 'standby' } }]);

    // no repeat within 170s
    tick(s, 340); // 170 seconds
    await drain(s, 500);
    expect(calls().filter((e) => e.text.toLowerCase().includes('request start up')).length).toBe(1);

    // repeat afterwards (180s total from standby)
    tick(s, 30); // +15s
    await drain(s);
    expect(calls().filter((e) => e.text.toLowerCase().includes('request start up')).length).toBe(2);
  });
});

// --- Approach/Tower Session ---

async function settle(s: Session, ms = 15000) {
  for (let t = 0; t < ms; t += 100) {
    await vi.advanceTimersByTimeAsync(100);
    s.update(100);
  }
}

describe('Session standby', () => {
  it('standby readback', async () => {
    const s = new Session(scenarioById('tut-heading'), DEFAULT_SETTINGS);
    s.transmit('KLM1426, standby', 'typed');
    await settle(s);
    expect(s.log.some((e) => e.kind === 'pilot' && e.text === 'Standing by, KLM1426')).toBe(true);
  });

  it('standby does not answer a pilot request and restarts waiting time', async () => {
    const s = new Session({ ...scenarioById('tut-handoff'), lesson: undefined }, DEFAULT_SETTINGS);
    s.sim.spawn({ kind: 'arrival', callsign: 'KLM9', type: 'B738', onFrequency: true });
    (
      s as unknown as { requests: Map<string, { kind: 'higher' | 'lower' | 'direct'; at: number }> }
    ).requests.set('KLM9', { kind: 'lower', at: s.sim.time - 50 });
    const before = s.sim.time;
    s.transmit('KLM9, standby', 'typed');
    await settle(s);
    const req = (
      s as unknown as { requests: Map<string, { kind: 'higher' | 'lower' | 'direct'; at: number }> }
    ).requests.get('KLM9');
    expect(req).toBeDefined();
    expect(req!.at).toBeGreaterThanOrEqual(before);
    expect(req!.at).toBeLessThan(before + 1);
    expect(s.stats.requestsAnswered).toBe(0);
    expect(s.log.some((e) => e.kind === 'pilot' && e.text === 'Standing by, KLM9')).toBe(true);
  });
});
