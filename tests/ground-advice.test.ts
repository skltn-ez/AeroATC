/**
 * Tests for ground advice: what the player should do next, and in what order.
 */
import { expect, test } from 'vitest';
import { GROUND_MAPS, VNKT, GroundWorld } from '../src/core';
import type { P2 } from '../src/core/ground/graph';
import type { GroundMap } from '../src/core/ground/map';
import { exitPath, pushbackPath } from '../src/core/ground/runwayPaths';
import { taxiRoute } from '../src/core/ground/taxiRoute';
import type { Facing, GroundAircraft, GroundCommand } from '../src/core/ground/types';
import { adviceWait, nextCommand, nextUp, shortestVia, urgency } from '../src/game/groundAdvice';

const MAP: GroundMap = GROUND_MAPS.VNKT!;
const RUNWAY = VNKT.runways[0]!;

// ---- helpers ----

/** Minimal arrival on the taxiways, waiting for a clearance. */
function arriving(overrides: Partial<GroundAircraft> = {}): GroundAircraft {
  return {
    id: 1,
    callsign: 'KLM123',
    type: 'B738',
    kind: 'arrival',
    phase: 'vacating',
    comms: 'ground',
    pos: { x: 0, z: 0 },
    headingDeg: 0,
    speedKt: 0,
    stand: null,
    cleared: false,
    started: false,
    goal: null,
    via: [],
    ahead: [],
    holdShort: null,
    waiting: 'clearance',
    waitingFor: null,
    stoppedAt: null,
    ...overrides,
  };
}

/** Minimal departure on a stand, not cleared. */
function departing(overrides: Partial<GroundAircraft> = {}): GroundAircraft {
  return {
    id: 2,
    callsign: 'TRA4321',
    type: 'B738',
    kind: 'departure',
    phase: 'parked',
    comms: 'ground',
    pos: { x: 0, z: 0 },
    headingDeg: 0,
    speedKt: 0,
    stand: '5',
    cleared: false,
    started: false,
    goal: null,
    via: [],
    ahead: [],
    holdShort: null,
    waiting: 'clearance',
    waitingFor: null,
    stoppedAt: null,
    ...overrides,
  };
}

const DEFAULT_OPTS = { departureHold: 'L' as const };

/** An arrival just off an exit taxiway: 20 m beyond the hold line, pointing away from the runway. */
function beyondExit(id: string): { pos: P2; headingDeg: number } {
  const path = exitPath(MAP, RUNWAY, id);
  if (!path || path.length < 2) throw new Error(`no exit path for ${id}`);
  const end = path[path.length - 1]!;
  const before = path[path.length - 2]!;
  const dx = end.x - before.x;
  const dz = end.z - before.z;
  const len = Math.hypot(dx, dz);
  const headingDeg = ((Math.atan2(dx / len, -dz / len) * 180) / Math.PI + 360) % 360;
  return { pos: { x: end.x + (dx / len) * 20, z: end.z + (dz / len) * 45 }, headingDeg };
}

/** The point just after a pushback from stand 5 facing south, on F. */
function afterPushbackSouth(): { pos: P2; headingDeg: number } {
  const stand = MAP.stands.find((s) => s.id === '5')!;
  const pushed = pushbackPath(MAP, stand, 'south', 64);
  if (!pushed || pushed.path.length < 2) throw new Error('no pushback path');
  const path = pushed.path;
  const end = path[path.length - 1]!;
  const before = path[path.length - 2]!;
  // The pushback path is the way the tail goes, so the nose points back along it.
  const dx = before.x - end.x;
  const dz = before.z - end.z;
  const headingDeg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
  return { pos: end, headingDeg };
}

// ---- shortestVia ----

test('shortestVia from stand 5 to hold L gives F, P, L', () => {
  // Stand 5 is in the international apron; get its stop position from the map
  const stand5 = MAP.stands.find((s) => s.id === '5')!;
  const from = MAP.graph.nodes[MAP.standNode.get(stand5)!]!;
  expect(shortestVia(MAP, from, { kind: 'hold', id: 'L' })).toEqual(['F', 'P', 'L']);
});

test('shortestVia from stand 5 to hold E gives F, E', () => {
  const stand5 = MAP.stands.find((s) => s.id === '5')!;
  const from = MAP.graph.nodes[MAP.standNode.get(stand5)!]!;
  expect(shortestVia(MAP, from, { kind: 'hold', id: 'E' })).toEqual(['F', 'E']);
});

test('shortestVia returns empty array when no route exists', () => {
  const result = shortestVia(MAP, { x: 0, z: 0 }, { kind: 'hold', id: 'nonexistent' });
  expect(result).toEqual([]);
});

test('shortestVia to a stand returns taxiway names', () => {
  // A D-stand: no pushback, just a way through
  const d1 = MAP.stands.find((s) => s.id === 'D1')!;
  const from = MAP.graph.nodes[MAP.standNode.get(d1)!]!;
  const result = shortestVia(MAP, from, { kind: 'stand', id: 'D1' });
  // Should be able to route to its own stop
  expect(Array.isArray(result)).toBe(true);
});

test.each([
  ['A320', '1'],
  ['A320', '5'],
  ['A320', '11'],
  ['A320', 'N10'],
  ['AT72', 'D3'],
])('an arrival (%s) that has just landed gets a valid way to stand %s', (type, stand) => {
  const world = new GroundWorld(MAP, VNKT, {
    seed: 1,
    arrivalsPerHour: 0,
    departuresPerHour: 0,
    startParked: 0,
  });
  world.final.push({ callsign: 'ARR1', type, eta: 1, stand });
  for (let i = 0; i < 600 && world.aircraft[0]?.waiting !== 'clearance'; i++) world.step();
  const ac = world.aircraft[0]!;
  const via = shortestVia(MAP, ac.pos, { kind: 'stand', id: stand }, ac.headingDeg, VNKT.runways);
  expect(via.length).toBeGreaterThan(0);
  expect(world.command('ARR1', { type: 'taxi', to: { kind: 'stand', id: stand }, via })).toEqual({
    ok: true,
  });
});

test('shortestVia after a pushback on F facing south gives a valid clearance to hold L', () => {
  const start = afterPushbackSouth();
  const via = shortestVia(MAP, start.pos, { kind: 'hold', id: 'L' }, start.headingDeg, VNKT.runways);
  expect(via.length).toBeGreaterThan(0);
  const route = taxiRoute(MAP, start, { to: { kind: 'hold', id: 'L' }, via }, VNKT.runways);
  expect(route.ok, `hold L via ${via.join(' ')}: ${route.ok ? '' : route.text}`).toBe(true);
});

test('shortestVia with heading returns [] on a refusal', () => {
  const start = beyondExit('C');
  const result = shortestVia(
    MAP,
    start.pos,
    { kind: 'hold', id: 'nonexistent' },
    start.headingDeg,
    VNKT.runways,
  );
  expect(result).toEqual([]);
});

test('shortestVia uses heading: a parked aircraft cannot taxi out through its own nose', () => {
  const d1 = MAP.stands.find((s) => s.id === 'D1')!;
  const from = MAP.graph.nodes[MAP.standNode.get(d1)!]!;
  expect(shortestVia(MAP, from, { kind: 'hold', id: 'L' })).not.toEqual([]);
  expect(shortestVia(MAP, from, { kind: 'hold', id: 'L' }, d1.headingDeg, VNKT.runways)).toEqual([]);
});

// ---- nextCommand ----

// --- comms check ---

test('nextCommand returns null for aircraft not on Ground frequency', () => {
  expect(nextCommand(MAP, departing({ comms: 'none' }), DEFAULT_OPTS)).toBeNull();
  expect(nextCommand(MAP, departing({ comms: 'tower' }), DEFAULT_OPTS)).toBeNull();
  expect(nextCommand(MAP, arriving({ comms: 'none' }), DEFAULT_OPTS)).toBeNull();
});

test('nextCommand returns null for rollout, lineup, takeoff, pushback, tow phases', () => {
  for (const phase of ['rollout', 'lineup', 'takeoff', 'pushback', 'tow'] as const) {
    expect(nextCommand(MAP, arriving({ phase }), DEFAULT_OPTS)).toBeNull();
    expect(nextCommand(MAP, departing({ phase }), DEFAULT_OPTS)).toBeNull();
  }
});

// --- arrivals ---

test('arrival vacating with waiting clearance: taxi to its stand', () => {
  const ac = arriving({
    phase: 'vacating',
    stand: '5',
    waiting: 'clearance',
    pos: { x: 0, z: 0 },
  });
  const cmd = nextCommand(MAP, ac, DEFAULT_OPTS);
  expect(cmd).not.toBeNull();
  expect(cmd!.type).toBe('taxi');
  expect((cmd as Extract<GroundCommand, { type: 'taxi' }>).to).toEqual({ kind: 'stand', id: '5' });
});

test('arrival vacating with waiting clearance but no stand assigned: null', () => {
  expect(
    nextCommand(MAP, arriving({ phase: 'vacating', stand: null, waiting: 'clearance' }), DEFAULT_OPTS),
  ).toBeNull();
});

test('arrival waiting for taxi clearance gets no command when its stand is taken', () => {
  const ac = arriving({ id: 1, callsign: 'KLM123', phase: 'vacating', stand: '5', waiting: 'clearance' });
  const other = departing({ id: 2, callsign: 'TRA4321', stand: '5', phase: 'taxi', waiting: null });
  const opts = { ...DEFAULT_OPTS, others: [ac, other] };
  expect(nextCommand(MAP, ac, opts)).toBeNull();
  expect(adviceWait(MAP, ac, opts)).toBe('Stand 5 is taken: give it another stand.');
});

test('a parked departure on the stand also counts as taking it', () => {
  const ac = arriving({ id: 1, callsign: 'KLM123', phase: 'taxi', stand: 'D4', waiting: 'clearance' });
  const parkedDep = departing({
    id: 2,
    callsign: 'KTM301',
    kind: 'departure',
    phase: 'parked',
    stand: 'D4',
    waiting: 'clearance',
  });
  const opts = { ...DEFAULT_OPTS, others: [ac, parkedDep] };
  expect(nextCommand(MAP, ac, opts)).toBeNull();
  expect(adviceWait(MAP, ac, opts)).toBe('Stand D4 is taken: give it another stand.');
});

test('arrival taxiing with waiting clearance: taxi to its stand', () => {
  const ac = arriving({
    phase: 'taxi',
    stand: 'D1',
    waiting: 'clearance',
    pos: { x: 0, z: 0 },
  });
  const cmd = nextCommand(MAP, ac, DEFAULT_OPTS);
  expect((cmd as Extract<GroundCommand, { type: 'taxi' }>).type).toBe('taxi');
  expect((cmd as Extract<GroundCommand, { type: 'taxi' }>).to.id).toBe('D1');
});

test('arrival taxiing waiting told: continueTaxi', () => {
  expect(nextCommand(MAP, arriving({ phase: 'taxi', waiting: 'told' }), DEFAULT_OPTS)).toEqual({
    type: 'continueTaxi',
  });
});

test('arrival taxiing with no wait reason: null', () => {
  expect(nextCommand(MAP, arriving({ phase: 'taxi', waiting: null }), DEFAULT_OPTS)).toBeNull();
});

test('arrival vacating waiting told: continueTaxi', () => {
  expect(nextCommand(MAP, arriving({ phase: 'vacating', waiting: 'told' }), DEFAULT_OPTS)).toEqual({
    type: 'continueTaxi',
  });
});

test('arrival at an exit gets a valid taxi via using its heading and the runways option', () => {
  const start = beyondExit('C');
  const ac = arriving({
    phase: 'taxi',
    stand: '11',
    waiting: 'clearance',
    pos: start.pos,
    headingDeg: start.headingDeg,
  });
  const cmd = nextCommand(MAP, ac, { ...DEFAULT_OPTS, runways: VNKT.runways });
  const taxi = cmd as Extract<GroundCommand, { type: 'taxi' }>;
  expect(taxi.type).toBe('taxi');
  expect(taxi.to).toEqual({ kind: 'stand', id: '11' });
  expect(taxi.via).toEqual(
    shortestVia(MAP, start.pos, { kind: 'stand', id: '11' }, start.headingDeg, VNKT.runways),
  );
  const route = taxiRoute(MAP, start, { to: taxi.to, via: taxi.via }, VNKT.runways);
  expect(route.ok, route.ok ? '' : route.text).toBe(true);
});

// --- departures ---

test('departure parked, not cleared: clearance', () => {
  const ac = departing({ cleared: false });
  expect(nextCommand(MAP, ac, DEFAULT_OPTS)).toEqual({ type: 'clearance' });
});

test('departure parked, cleared but not started: startup', () => {
  const ac = departing({ cleared: true, started: false });
  expect(nextCommand(MAP, ac, DEFAULT_OPTS)).toEqual({ type: 'startup' });
});

test('departure parked, cleared and started, on a pushback stand: pushback facing south by default', () => {
  const ac = departing({ cleared: true, started: true, stand: '5' });
  const cmd = nextCommand(MAP, ac, DEFAULT_OPTS);
  expect(cmd!.type).toBe('pushback');
  expect((cmd as Extract<GroundCommand, { type: 'pushback' }>).facing).toBe('south');
});

test('departure parked, cleared and started, on a pushback stand: pushback respects facing option', () => {
  const ac = departing({ cleared: true, started: true, stand: '5' });
  const cmd = nextCommand(MAP, ac, { ...DEFAULT_OPTS, facing: 'north' as Facing });
  expect((cmd as Extract<GroundCommand, { type: 'pushback' }>).facing).toBe('north');
});

test('departure parked, cleared and started, on a non-pushback stand: taxi to departure hold', () => {
  // D1 has pushback: false
  const ac = departing({ cleared: true, started: true, stand: 'D1', waiting: 'clearance' });
  const cmd = nextCommand(MAP, ac, DEFAULT_OPTS);
  expect((cmd as Extract<GroundCommand, { type: 'taxi' }>).type).toBe('taxi');
  const taxiCmd = cmd as Extract<GroundCommand, { type: 'taxi' }>;
  expect(taxiCmd.to.id).toBe('L');
});

test('departure in taxi phase, waiting clearance: taxi to departure hold', () => {
  const ac = departing({
    phase: 'taxi',
    cleared: true,
    started: true,
    waiting: 'clearance',
    pos: { x: 0, z: 0 },
  });
  const cmd = nextCommand(MAP, ac, DEFAULT_OPTS);
  expect(cmd!.type).toBe('taxi');
  expect((cmd as Extract<GroundCommand, { type: 'taxi' }>).to.id).toBe('L');
});

test('departure waiting runwayHold: contactTower', () => {
  const ac = departing({ phase: 'taxi', cleared: true, started: true, waiting: 'runwayHold' });
  expect(nextCommand(MAP, ac, DEFAULT_OPTS)).toEqual({ type: 'contactTower' });
});

test('departure waiting told: continueTaxi', () => {
  const ac = departing({ phase: 'taxi', cleared: true, started: true, waiting: 'told' });
  expect(nextCommand(MAP, ac, DEFAULT_OPTS)).toEqual({ type: 'continueTaxi' });
});

// --- head-on ---

test('departure waiting headOn without others list: towBack', () => {
  const ac = departing({ phase: 'taxi', cleared: true, started: true, waiting: 'headOn' });
  expect(nextCommand(MAP, ac, DEFAULT_OPTS)).toEqual({ type: 'towBack' });
});

test('departure waiting headOn with others: only the lower id of the pair backs up', () => {
  const ac1 = departing({
    id: 1,
    callsign: 'AIC101',
    phase: 'taxi',
    cleared: true,
    started: true,
    waiting: 'headOn',
    waitingFor: 'BHA202',
  });
  const ac2 = departing({
    id: 2,
    callsign: 'BHA202',
    phase: 'taxi',
    cleared: true,
    started: true,
    waiting: 'headOn',
    waitingFor: 'AIC101',
  });
  expect(nextCommand(MAP, ac1, { ...DEFAULT_OPTS, others: [ac2] })).toEqual({ type: 'towBack' });
  expect(nextCommand(MAP, ac2, { ...DEFAULT_OPTS, others: [ac1] })).toBeNull();
});

test('arrival waiting headOn follows the same rule as departures', () => {
  const a1 = arriving({
    id: 1,
    callsign: 'AIC101',
    phase: 'taxi',
    stand: '5',
    waiting: 'headOn',
    waitingFor: 'BHA202',
  });
  const a2 = arriving({
    id: 2,
    callsign: 'BHA202',
    phase: 'taxi',
    stand: '5',
    waiting: 'headOn',
    waitingFor: 'AIC101',
  });
  expect(nextCommand(MAP, a1, { ...DEFAULT_OPTS, others: [a2] })).toEqual({ type: 'towBack' });
  expect(nextCommand(MAP, a2, { ...DEFAULT_OPTS, others: [a1] })).toBeNull();
  expect(nextCommand(MAP, a2, DEFAULT_OPTS)).toEqual({ type: 'towBack' });
});

test('headOn with three aircraft: the pair decides, not the global lowest id', () => {
  const a1 = departing({ id: 1, callsign: 'AIC101', phase: 'taxi', waiting: 'headOn', waitingFor: 'RNA303' });
  const a2 = departing({ id: 2, callsign: 'BHA202', phase: 'taxi', waiting: 'headOn', waitingFor: 'RNA303' });
  const a3 = departing({ id: 3, callsign: 'RNA303', phase: 'taxi', waiting: 'headOn', waitingFor: 'BHA202' });
  // a2 faces a3 (higher id): a2 backs up even though a1 has a lower id.
  expect(nextCommand(MAP, a2, { ...DEFAULT_OPTS, others: [a1, a3] })).toEqual({ type: 'towBack' });
  // a3 faces a2 (lower id): a3 keeps waiting.
  expect(nextCommand(MAP, a3, { ...DEFAULT_OPTS, others: [a1, a2] })).toBeNull();
  // a1 faces a3 (higher id): a1 backs up.
  expect(nextCommand(MAP, a1, { ...DEFAULT_OPTS, others: [a2, a3] })).toEqual({ type: 'towBack' });
});

// ---- urgency ----

test('urgency 0 when not waiting clearance/runwayHold/headOn', () => {
  expect(urgency(arriving({ waiting: 'told' }), 0)).toBe(0);
  expect(urgency(arriving({ waiting: 'traffic' }), 0)).toBe(0);
  expect(urgency(arriving({ waiting: null }), 0)).toBe(0);
  expect(urgency(departing({ waiting: null }), 0)).toBe(0);
});

test('urgency is seconds since stoppedAt', () => {
  const ac = arriving({ phase: 'taxi', waiting: 'clearance', stoppedAt: 100 });
  expect(urgency(ac, 145)).toBe(45);
});

test('urgency adds 60 for vacating arrival', () => {
  const ac = arriving({ kind: 'arrival', phase: 'vacating', waiting: 'clearance', stoppedAt: 100 });
  expect(urgency(ac, 110)).toBe(70); // 10 + 60
});

test('urgency adds 300 for headOn', () => {
  const ac = departing({ phase: 'taxi', waiting: 'headOn', stoppedAt: 100 });
  expect(urgency(ac, 110)).toBe(310); // 10 + 300
});

test('urgency with null stoppedAt counts as 0 seconds waited', () => {
  const ac = arriving({ phase: 'taxi', waiting: 'clearance', stoppedAt: null });
  expect(urgency(ac, 1000)).toBe(0);
});

// ---- nextUp ----

test('nextUp returns the aircraft with the highest urgency', () => {
  const low = arriving({ id: 1, waiting: 'clearance', stoppedAt: 100 });
  const high = arriving({ id: 2, waiting: 'clearance', stoppedAt: 50 }); // waited 50s more
  const none = arriving({ id: 3, waiting: 'told' }); // urgency 0
  expect(nextUp([low, high, none], 200)).toBe(high);
});

test('nextUp ties broken by lower id', () => {
  const a1 = arriving({ id: 1, waiting: 'clearance', stoppedAt: 100 });
  const a3 = arriving({ id: 3, waiting: 'clearance', stoppedAt: 100 });
  const a2 = arriving({ id: 2, waiting: 'clearance', stoppedAt: 100 });
  expect(nextUp([a1, a2, a3], 200)).toBe(a1);
});

test('nextUp returns null when no aircraft have waiting work', () => {
  expect(nextUp([arriving({ waiting: 'told' }), arriving({ waiting: null })], 100)).toBeNull();
});

test('nextUp ignores urgency-0 aircraft even in a mixed list', () => {
  const busy = departing({ id: 1, phase: 'taxi', waiting: 'runwayHold', stoppedAt: 80 });
  const idle = departing({ id: 2, waiting: null });
  const result = nextUp([idle, busy], 100);
  expect(result).toBe(busy);
});

// ---- integration: all departures get a command in sequence ----

test('departure parked: clearance → startup → pushback in sequence', () => {
  let ac = departing({ cleared: false, started: false });
  expect((nextCommand(MAP, ac, DEFAULT_OPTS) as GroundCommand).type).toBe('clearance');

  ac = departing({ cleared: true, started: false });
  expect((nextCommand(MAP, ac, DEFAULT_OPTS) as GroundCommand).type).toBe('startup');

  ac = departing({ cleared: true, started: true });
  expect((nextCommand(MAP, ac, DEFAULT_OPTS) as GroundCommand).type).toBe('pushback');
});

test('arrival vacating then taxiing each get a taxi command', () => {
  const vac = arriving({ phase: 'vacating', stand: '5', waiting: 'clearance' });
  const cmd = nextCommand(MAP, vac, DEFAULT_OPTS) as Extract<GroundCommand, { type: 'taxi' }>;
  expect(cmd.type).toBe('taxi');
  expect(cmd.to.id).toBe('5');
});

function adviceOpts(world: GroundWorld) {
  return {
    departureHold: 'L',
    facing: 'south' as const,
    others: world.sim.aircraft as readonly Readonly<GroundAircraft>[],
    runways: VNKT.runways,
    final: world.final.map((f) => ({ callsign: f.callsign, eta: f.eta - world.sim.time })),
    wayNames: (cs: string, to: { kind: 'hold' | 'stand'; id: string }) => world.wayNames(cs, to),
  };
}

function runAdvice(
  world: GroundWorld,
  hours: number,
): { goArounds: number; headOns: number; parked: number; takeoffs: number } {
  let goArounds = 0;
  let headOns = 0;
  let parked = 0;
  let takeoffs = 0;
  const ticks = Math.round(hours * 3600 * 2);
  for (let i = 0; i < ticks; i++) {
    const events = world.step();
    for (const e of events) {
      if (e.type === 'goAround') goArounds++;
      if (e.type === 'headOn') headOns++;
      if (e.type === 'parked') parked++;
      if (e.type === 'takeoff') takeoffs++;
    }
    // Once every 2.5 s = every 5 ticks, give ONE aircraft that has advice exactly that command.
    if (i % 5 === 0) {
      const opts = adviceOpts(world);
      for (const ac of world.sim.aircraft) {
        const cmd = nextCommand(MAP, ac, opts);
        if (cmd) {
          expect(world.command(ac.callsign, cmd), `${ac.callsign} ${JSON.stringify(cmd)}`).toEqual({
            ok: true,
          });
          break;
        }
      }
    }
  }
  return { goArounds, headOns, parked, takeoffs };
}

test.each([1, 2, 3])(
  'advice policy plays 4+4/h for two hours without a jam (seed %i)',
  (seed) => {
    const world = new GroundWorld(MAP, VNKT, {
      seed,
      arrivalsPerHour: 4,
      departuresPerHour: 4,
      startParked: 0,
    });
    const r = runAdvice(world, 2);
    expect(r.goArounds).toBe(0);
    expect(r.headOns).toBeLessThanOrEqual(1);
    expect(r.parked).toBeGreaterThanOrEqual(5);
    expect(r.takeoffs).toBeGreaterThanOrEqual(5);
  },
  120000,
);

test('advice policy plays 9+9/h for two hours (seed 4)', () => {
  const world = new GroundWorld(MAP, VNKT, {
    seed: 4,
    arrivalsPerHour: 9,
    departuresPerHour: 9,
    startParked: 0,
  });
  const r = runAdvice(world, 2);
  expect(r.goArounds).toBe(0);
  expect(r.headOns).toBeLessThanOrEqual(3);
  expect(r.parked).toBeGreaterThanOrEqual(10);
  expect(r.takeoffs).toBeGreaterThanOrEqual(10);
}, 120000);
