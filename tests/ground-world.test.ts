import { expect, test } from 'vitest';
import { GROUND_MAPS, VNKT } from '../src/core';
import { GroundSim } from '../src/core/ground/groundSim';
import { GroundWorld } from '../src/core/ground/groundWorld';
import { lineUpPath, pushbackPath } from '../src/core/ground/runwayPaths';
import { taxiRoute } from '../src/core/ground/taxiRoute';
import { sizeFor } from '../src/core/aircraft/size';
import type { GroundAircraft, GroundEvent } from '../src/core/ground/types';
import type { P2 } from '../src/core/ground/graph';

const map = GROUND_MAPS.VNKT!;
const fresh = () => new GroundSim(map, VNKT.runways);
const freshWorld = (seed = 1, arrivalsPerHour = 0, departuresPerHour = 0, startParked = 0) =>
  new GroundWorld(map, VNKT, { seed, arrivalsPerHour, departuresPerHour, startParked });

function headingVec(deg: number): P2 {
  const r = (deg * Math.PI) / 180;
  return { x: Math.sin(r), z: -Math.cos(r) };
}
function tailOf(ac: GroundAircraft): P2 {
  const size = sizeFor(ac.type);
  const f = headingVec(ac.headingDeg);
  return { x: ac.pos.x - f.x * size.len, z: ac.pos.z - f.z * size.len };
}
function segDist(a: P2, b: P2, c: P2, d: P2): number {
  const cross = (u: P2, v: P2) => u.x * v.z - u.z * v.x;
  const sub = (u: P2, v: P2) => ({ x: u.x - v.x, z: u.z - v.z });
  const p1 = (p: P2, q: P2, r: P2) => {
    const qp = sub(q, p);
    const rp = sub(r, p);
    const l2 = qp.x * qp.x + qp.z * qp.z;
    const t = l2 ? Math.max(0, Math.min(1, (rp.x * qp.x + rp.z * qp.z) / l2)) : 0;
    return Math.hypot(r.x - p.x - qp.x * t, r.z - p.z - qp.z * t);
  };
  const r = sub(b, a);
  const s = sub(d, c);
  const den = cross(r, s);
  if (Math.abs(den) > 1e-9) {
    const qp = sub(c, a);
    const t = cross(qp, s) / den;
    const u = cross(qp, r) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
  }
  return Math.min(p1(a, b, c), p1(a, b, d), p1(c, d, a), p1(c, d, b));
}
function overlapCount(sim: GroundSim): number {
  return overlapPairs(sim).length;
}
function overlapPairs(sim: GroundSim): string[] {
  const moving = sim.aircraft.filter((a) => a.phase !== 'parked');
  const bad: string[] = [];
  for (let i = 0; i < moving.length; i++)
    for (let j = i + 1; j < moving.length; j++) {
      const a = moving[i]!;
      const b = moving[j]!;
      if (segDist(tailOf(a), a.pos, tailOf(b), b.pos) < 0.2)
        bad.push(
          `${a.callsign}(${a.phase},${a.pos.x.toFixed(0)},${a.pos.z.toFixed(0)},h${a.headingDeg.toFixed(0)})/` +
            `${b.callsign}(${b.phase},${b.pos.x.toFixed(0)},${b.pos.z.toFixed(0)},h${b.headingDeg.toFixed(0)})`,
        );
    }
  return bad;
}
function runUntilSim(sim: GroundSim, pred: (events: GroundEvent[]) => boolean, max = 4000): GroundEvent[] {
  const all: GroundEvent[] = [];
  for (let i = 0; i < max; i++) {
    const ev = sim.step();
    all.push(...ev);
    if (pred(ev)) return all;
  }
  return all;
}
function runUntilWorld(
  world: GroundWorld,
  pred: (events: GroundEvent[]) => boolean,
  max = 8000,
): GroundEvent[] {
  const all: GroundEvent[] = [];
  for (let i = 0; i < max; i++) {
    const ev = world.step();
    all.push(...ev);
    if (pred(ev)) return all;
  }
  return all;
}
function distToRef(p: P2, ref: string): number {
  let m = Infinity;
  const g = map.graph;
  for (let i = 0; i < g.nodes.length; i++)
    for (const e of g.adj[i]!) {
      if (e.closed || e.ref !== ref) continue;
      const a = g.nodes[i]!;
      const b = g.nodes[e.to]!;
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const l2 = abx * abx + abz * abz;
      const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.z - a.z) * abz) / l2)) : 0;
      m = Math.min(m, Math.hypot(p.x - a.x - abx * t, p.z - a.z - abz * t));
    }
  return m;
}
/** The way F runs towards the 02 (south) end on average, in degrees. */
/** Direction the named taxiway runs at `p`, oriented towards the 02 (south) end. */
function pointAlong(pts: readonly P2[], dist: number): { p: P2; h: number } {
  let left = dist;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    if (left <= d || i === pts.length - 1) {
      const t = d ? Math.min(1, left / d) : 0;
      return {
        p: { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t },
        h: ((Math.atan2(b.x - a.x, -(b.z - a.z)) * 180) / Math.PI + 360) % 360,
      };
    }
    left -= d;
  }
  const last = pts[pts.length - 1]!;
  const prev = pts[pts.length - 2] ?? last;
  return { p: last, h: ((Math.atan2(last.x - prev.x, -(last.z - prev.z)) * 180) / Math.PI + 360) % 360 };
}
function pathLen(pts: readonly P2[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.z - pts[i - 1]!.z);
  return s;
}
function departureAt(sim: GroundSim, callsign: string, stand: string, type = 'A320'): GroundAircraft {
  return sim.add({ callsign, type, kind: 'departure', stand, destination: 'Delhi' });
}
function startEngines(sim: GroundSim, callsign: string): void {
  expect(sim.command(callsign, { type: 'clearance' })).toEqual({ ok: true });
  expect(sim.command(callsign, { type: 'startup' })).toEqual({ ok: true });
}
const refusals = new Map<string, string>();
function cmd(world: GroundWorld, callsign: string, c: Parameters<GroundWorld['command']>[1]): void {
  const r = world.command(callsign, c);
  if (!r.ok) {
    const ac = world.sim.aircraft.find((a) => a.callsign === callsign);
    refusals.set(
      `${callsign}:${c.type}`,
      `${r.text} @${ac ? `${ac.pos.x.toFixed(0)},${ac.pos.z.toFixed(0)} h${ac.headingDeg.toFixed(0)} ${ac.phase} ${ac.kind} ${ac.type} stand${ac.stand}` : '?'}`,
    );
  } else refusals.delete(`${callsign}:${c.type}`);
}
/** Answers every waiting aircraft with a shortest route, as the spec's soak describes. */
/** Metres along the runway: which of two places is further north. */
const northOf = (p: P2) => {
  const r = VNKT.runways.find((x) => x.id === '02')!;
  const h = headingVec(r.heading);
  return p.x * h.x + p.z * h.z;
};

/** A sensible controller: F and P are used one way at a time, and an arrival on the runway goes first. */
function bot(world: GroundWorld): void {
  const goalPos = (ac: Readonly<GroundAircraft>, id: string): P2 => {
    const stand = map.stands.find((s) => s.id === id);
    if (stand) return stand.stop;
    const hold = map.holds.find((h) => h.id === id);
    return hold ? hold.a : ac.pos;
  };
  const way = (ac: Readonly<GroundAircraft>): 'north' | 'south' =>
    ac.kind === 'departure' || northOf(goalPos(ac, ac.stand ?? '')) < northOf(ac.pos) ? 'south' : 'north';
  const moving = new Map<string, 'north' | 'south'>();
  for (const ac of world.sim.aircraft)
    if (
      ac.comms === 'ground' &&
      ac.waiting !== 'runwayHold' &&
      (ac.phase === 'pushback' || (ac.phase === 'taxi' && (ac.goal !== null || ac.kind === 'departure')))
    )
      moving.set(ac.callsign, way(ac));
  const clear = (ac: Readonly<GroundAircraft>) => {
    const w = way(ac);
    for (const [cs, other] of moving) {
      const o = world.sim.aircraft.find((a) => a.callsign === cs)!;
      // The two only meet when the one going south is still north of the other.
      const [s, n] = w === 'south' ? [ac, o] : [o, ac];
      if (cs !== ac.callsign && other !== w && northOf(s.pos) > northOf(n.pos) - 60) return false;
    }
    return true;
  };
  const go = (ac: Readonly<GroundAircraft>, c: Parameters<GroundWorld['command']>[1]) => {
    cmd(world, ac.callsign, c);
    moving.set(ac.callsign, way(ac));
  };
  const arrivalWaits =
    world.final.some((f) => f.eta - world.sim.time < 60) ||
    world.sim.aircraft.some((a) => a.phase === 'rollout' || a.phase === 'vacating');
  for (const ac of world.sim.aircraft) {
    if (ac.comms !== 'ground') continue;
    if (ac.kind === 'departure') {
      if (ac.phase === 'parked') {
        if (!ac.cleared) cmd(world, ac.callsign, { type: 'clearance' });
        else if (!ac.started) cmd(world, ac.callsign, { type: 'startup' });
        else if (!arrivalWaits && clear(ac)) {
          if (map.stands.find((s) => s.id === ac.stand)?.pushback)
            go(ac, { type: 'pushback', facing: 'south' });
          else go(ac, { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: [] });
        }
      } else if (ac.phase === 'taxi') {
        if (ac.waiting === 'runwayHold') cmd(world, ac.callsign, { type: 'contactTower' });
        else if (!ac.goal) go(ac, { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: [] });
      }
    } else if (ac.waiting === 'clearance' && ac.stand && clear(ac)) {
      go(ac, { type: 'taxi', to: { kind: 'stand', id: ac.stand }, via: [] });
    }
    if (ac.waiting === 'headOn') {
      const other = world.sim.aircraft.find((a) => a.callsign === ac.waitingFor);
      if (other && ac.id < other.id) cmd(world, ac.callsign, { type: 'towBack' });
    }
  }
}

test('a push from stand 5 facing south ends on F heading for the 02 end, stand free', () => {
  const sim = fresh();
  const ac = departureAt(sim, 'PUSH1', '5');
  startEngines(sim, 'PUSH1');
  expect(sim.command('PUSH1', { type: 'pushback', facing: 'south' })).toEqual({ ok: true });
  const ev = runUntilSim(sim, (e) => e.some((x) => x.type === 'pushed'), 1200);
  expect(ev.some((x) => x.type === 'pushed')).toBe(true);
  expect(ac.phase).toBe('taxi');
  expect(ac.stand).toBeNull();
  // On F, within 5 degrees of the way F runs here towards the 02 end.
  const want = 202;
  const diff = Math.abs(((ac.headingDeg - want + 540) % 360) - 180);
  const dF = distToRef(ac.pos, 'F');
  expect(dF).toBeLessThan(30);
  expect(diff).toBeLessThan(5);
});

test('every stand in play can be left for hold L, and no push ends across a taxiway', () => {
  for (const stand of map.stands.filter((s) => !s.unused && (s.pushback || s.out.length))) {
    const sim = fresh();
    const ac = departureAt(sim, 'OUT1', stand.id, stand.maxSpan > 30 ? 'A320' : 'AT72');
    startEngines(sim, 'OUT1');
    if (stand.pushback) {
      expect(sim.command('OUT1', { type: 'pushback', facing: 'south' }), stand.id).toEqual({ ok: true });
      runUntilSim(sim, () => ac.phase === 'taxi', 600);
    }
    expect(sim.command('OUT1', { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: [] }), stand.id).toEqual({
      ok: true,
    });
    runUntilSim(sim, () => ac.waiting === 'runwayHold', 4000);
    expect(ac.waiting, stand.id).toBe('runwayHold');
  }
}, 60000);

test('departure commands refuse with their texts', () => {
  const sim = fresh();
  sim.add({
    callsign: 'ARRV1',
    type: 'A320',
    kind: 'arrival',
    at: { pos: { x: -151, z: -309 }, headingDeg: 21 },
  });
  expect(sim.command('ARRV1', { type: 'clearance' })).toEqual({ ok: false, text: 'unable, we are inbound' });

  departureAt(sim, 'REFU1', '5');
  expect(sim.command('REFU1', { type: 'startup' })).toEqual({
    ok: false,
    text: 'unable, we still need our clearance',
  });
  expect(sim.command('REFU1', { type: 'pushback', facing: 'south' })).toEqual({
    ok: false,
    text: 'unable, not ready yet',
  });
  expect(sim.command('REFU1', { type: 'pushback' })).toEqual({
    ok: false,
    text: 'unable, not ready yet',
  });
  startEngines(sim, 'REFU1');
  expect(sim.command('REFU1', { type: 'pushback' })).toEqual({
    ok: false,
    text: 'which way shall we face?',
  });

  // A stand that needs no push.
  departureAt(sim, 'REFU2', 'D1', 'AT72');
  startEngines(sim, 'REFU2');
  expect(sim.command('REFU2', { type: 'pushback', facing: 'south' })).toEqual({
    ok: false,
    text: "we don't need a push, ready to taxi",
  });
  // Taxi from a no-pushback stand before start-up.
  departureAt(sim, 'REFU3', 'D2', 'AT72');
  expect(sim.command('REFU3', { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: [] })).toEqual({
    ok: false,
    text: 'unable, engines are not running',
  });
});

test('a push waits for a passing aircraft, then finishes', () => {
  const sim = fresh();
  const pusher = departureAt(sim, 'WAIT1', '5');
  startEngines(sim, 'WAIT1');
  expect(sim.command('WAIT1', { type: 'pushback', facing: 'south' })).toEqual({ ok: true });
  // An aircraft sitting on the taxiway part of the push path, able to continue to a hold.
  const stand5 = map.stands.find((s) => s.id === '5')!;
  const got = pushbackPath(map, stand5, 'south', sizeFor('A320').len);
  expect(got).not.toBeNull();
  const path = got!.path;
  const total = pathLen(path);
  let placed: { pos: P2; hdg: number; hold: string } | null = null;
  for (const frac of [0.85, 0.75, 0.65, 0.55, 0.45]) {
    const { p, h } = pointAlong(path, total * frac);
    for (const hold of ['L', 'E', 'D', 'C', 'B']) {
      const r = taxiRoute(
        map,
        { pos: p, headingDeg: h },
        { to: { kind: 'hold', id: hold }, via: [] },
        VNKT.runways,
      );
      if (r.ok) {
        placed = { pos: p, hdg: h, hold };
        break;
      }
    }
    if (placed) break;
  }
  expect(placed).not.toBeNull();
  sim.add({
    callsign: 'BLOCK1',
    type: 'A320',
    kind: 'departure',
    at: { pos: placed!.pos, headingDeg: placed!.hdg },
  });
  const ok = sim.command('BLOCK1', { type: 'taxi', to: { kind: 'hold', id: placed!.hold }, via: [] });
  expect(ok.ok).toBe(true);
  let waited = false;
  let done = false;
  for (let i = 0; i < 4000 && !done; i++) {
    const ev = sim.step();
    if (pusher.phase === 'pushback' && pusher.speedKt < 0.5 && pusher.waiting !== null) waited = true;
    if (pusher.waiting === 'headOn') sim.command('BLOCK1', { type: 'towBack' });
    if (ev.some((e) => e.type === 'pushed')) done = true;
  }
  expect(waited).toBe(true);
  expect(done).toBe(true);
  expect(pusher.phase).toBe('taxi');
  expect(overlapCount(sim)).toBe(0);
});

test('a departure from stand 5 clears, starts, pushes, taxis to L and takes off', () => {
  const world = freshWorld(7);
  const ac = world.sim.add({
    callsign: 'DEP5',
    type: 'A320',
    kind: 'departure',
    stand: '5',
    destination: 'Delhi',
  });
  const seen: string[] = [];
  let tookOff = false;
  for (let i = 0; i < 9000 && !tookOff; i++) {
    for (const e of world.step()) {
      if ('ac' in e && e.ac.callsign === 'DEP5' && (e.type === 'call' || e.type === 'pushed'))
        seen.push(e.type === 'call' ? e.what : 'pushed');
      if (e.type === 'takeoff' && e.ac.callsign === 'DEP5') tookOff = true;
    }
    if (ac.phase === 'parked' && !ac.cleared) world.command('DEP5', { type: 'clearance' });
    else if (ac.phase === 'parked' && ac.cleared && !ac.started) world.command('DEP5', { type: 'startup' });
    else if (ac.phase === 'parked' && ac.started)
      world.command('DEP5', { type: 'pushback', facing: 'south' });
    else if (ac.phase === 'taxi' && !ac.goal)
      world.command('DEP5', { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'] });
    else if (ac.waiting === 'runwayHold' && ac.comms === 'ground')
      world.command('DEP5', { type: 'contactTower' });
  }
  expect(tookOff).toBe(true);
  expect(seen).toContain('pushed');
  expect(!world.sim.aircraft.some((a) => a.callsign === 'DEP5')).toBe(true);
});

test('commands to an aircraft with Tower are refused', () => {
  const world = freshWorld(3);
  world.sim.add({
    callsign: 'TOW1',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: -151, z: -309 }, headingDeg: 201 },
  });
  expect(world.command('TOW1', { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: [] })).toEqual({
    ok: true,
  });
  runUntilWorld(world, () => world.sim.aircraft[0]!.waiting === 'runwayHold', 3000);
  expect(world.command('TOW1', { type: 'contactTower' })).toEqual({ ok: true });
  expect(world.command('TOW1', { type: 'taxi', to: { kind: 'hold', id: 'D' }, via: [] })).toEqual({
    ok: false,
    text: 'unable, we are with Tower',
  });
  expect(world.command('TOW1', { type: 'contactTower' })).toEqual({ ok: true });
});

test('an arrival left on the runway blocks the next one, which goes around', () => {
  const world = freshWorld(11);
  world.final.push({ callsign: 'ARRB1', type: 'A388', eta: 100, stand: '5' });
  world.final.push({ callsign: 'ARRB2', type: 'A320', eta: 200, stand: '6' });
  const events = runUntilWorld(world, (e) => e.some((x) => x.type === 'goAround'), 3000);
  const go = events.find((e) => e.type === 'goAround');
  expect(go).toBeDefined();
  if (go?.type === 'goAround') {
    expect(go.callsign).toBe('ARRB2');
    expect(go.because).toBe('ARRB1');
  }
  // ARR1 is still holding the runway short of the taxiway.
  expect(world.sim.runwayHeld()).toBe(true);
  const f2 = world.final.find((f) => f.callsign === 'ARRB2');
  expect(f2).toBeDefined();
  expect(f2!.eta).toBeGreaterThan(200);
});

test.each([42, 7, 3, 23, 105])(
  'soak: two hours at 10 + 10 an hour stays safe and keeps moving (seed %i)',
  (seed) => {
    const world = freshWorld(seed, 10, 10);
    let goArounds = 0;
    const landed = new Set<string>();
    let takeoffs = 0;
    for (let i = 0; i < 14400; i++) {
      const events = world.step();
      for (const e of events) {
        if (e.type === 'takeoff') takeoffs++;
        if (e.type === 'goAround') goArounds++;
      }
      for (const ac of world.sim.aircraft) if (ac.phase === 'rollout') landed.add(ac.callsign);
      const onRunway = world.sim.aircraft.filter(
        (a) => a.phase === 'rollout' || a.phase === 'lineup' || a.phase === 'takeoff',
      );
      const held = world.sim.runwayHeld() && onRunway.length === 0 ? 1 : 0;
      expect(onRunway.length + held).toBeLessThanOrEqual(1);
      expect(overlapCount(world.sim)).toBe(0);
      bot(world);
    }
    expect(landed.size).toBeGreaterThanOrEqual(12);
    expect(takeoffs).toBeGreaterThanOrEqual(12);
    expect(goArounds).toBeLessThanOrEqual(3);
  },
  120000,
);

test('same seed gives the same world', () => {
  const run = () => {
    const trace: string[] = [];
    const world = freshWorld(99, 6, 6, 2);
    for (let i = 0; i < 3600; i++) {
      const ev = world.step();
      trace.push(
        `${world.time.toFixed(1)}|${ev
          .map((e) => `${e.type}:${'ac' in e ? e.ac.callsign : ''}`)
          .join(',')}|${world.sim.aircraft
          .map((a) => `${a.callsign}@${a.pos.x.toFixed(1)},${a.pos.z.toFixed(1)},${a.phase}`)
          .join(';')}`,
      );
    }
    return trace;
  };
  expect(run()).toEqual(run());
}, 120000);

test('a departure refuses what would leave it with no way to depart', () => {
  const w = new GroundWorld(map, VNKT, {
    seed: 5,
    arrivalsPerHour: 0,
    departuresPerHour: 12,
    startParked: 0,
  });
  let bay: (typeof w.aircraft)[number] | undefined;
  for (let i = 0; i < 7200 && !bay; i++) {
    w.step();
    bay = w.aircraft.find(
      (a) => a.kind === 'departure' && a.comms === 'ground' && /^\d+$/.test(a.stand ?? ''),
    );
  }
  const cs = bay!.callsign;
  expect(w.command(cs, { type: 'clearance' }).ok).toBe(true);
  expect(w.command(cs, { type: 'startup' }).ok).toBe(true);
  for (let i = 0; i < 300; i++) w.step();
  expect(w.command(cs, { type: 'pushback', facing: 'north' })).toEqual({
    ok: false,
    text: 'unable, we need to face south for runway 02',
  });
  expect(w.command(cs, { type: 'pushback', facing: 'south' }).ok).toBe(true);
  // Hold U has under 1 km of runway 02 ahead; an intermediate hold is fine.
  expect(w.command(cs, { type: 'taxi', to: { kind: 'hold', id: 'U' }, via: [] })).toEqual({
    ok: false,
    text: 'unable, not enough runway for us from U',
  });
  expect(w.command(cs, { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'] })).toEqual({
    ok: true,
  });
});

test('every runway hold that can depart also has a line-up path', () => {
  const rwy = VNKT.runways.find((r) => r.id === '02') ?? VNKT.runways[0]!;
  const rwyLenM = rwy.lengthFt * 0.3048;
  const h = (rwy.heading * Math.PI) / 180;
  const axis = { x: Math.sin(h), z: -Math.cos(h) };
  const thr = { x: rwy.pos.x * 1852, z: -rwy.pos.y * 1852 };
  const OUT_OF_PLAY = new Set(['Q', 'R', 'J']);
  const TAKEOFF_ROOM = 1700;
  for (const hold of map.holds) {
    if (hold.kind !== 'runway' || OUT_OF_PLAY.has(hold.taxiway)) continue;
    const mid = { x: (hold.a.x + hold.b.x) / 2, z: (hold.a.z + hold.b.z) / 2 };
    const along = (mid.x - thr.x) * axis.x + (mid.z - thr.z) * axis.z;
    const canDepart = rwyLenM - along >= TAKEOFF_ROOM;
    if (canDepart) {
      expect(
        lineUpPath(map, rwy, hold.id),
        `hold ${hold.id} can depart but has no line-up path`,
      ).not.toBeNull();
    }
  }
});

interface Plan {
  path: P2[];
  exitId: string;
}
const planFor = (world: GroundWorld, type: string, stand: string): Plan =>
  (world as unknown as { landingPlan(type: string, stand: string): Plan }).landingPlan(type, stand);

test('Domestic arrivals exit at B, with a way over B and H to every stand', () => {
  const world = freshWorld(1);
  for (const id of ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7']) {
    const { path, exitId } = planFor(world, 'AT72', id);
    expect(exitId, id).toBe('B');
    const end = path[path.length - 1]!;
    const before = path[path.length - 2]!;
    const headingDeg = ((Math.atan2(end.x - before.x, before.z - end.z) * 180) / Math.PI + 360) % 360;
    const way = taxiRoute(
      map,
      { pos: end, headingDeg },
      { to: { kind: 'stand', id }, via: [] },
      VNKT.runways,
    );
    expect(way.ok && way.names, id).toEqual(['B', 'H']);
  }
});

test('International arrivals keep their exits', () => {
  const world = freshWorld(1);
  for (let n = 1; n <= 11; n++) {
    expect(planFor(world, 'AT72', String(n)).exitId, `AT72 ${n}`).toBe('D');
    expect(planFor(world, 'A320', String(n)).exitId, `A320 ${n}`).toBe(n === 5 ? 'B' : 'C');
  }
});

test('an ATR for D2 waits at B, then taxis in and frees the runway', () => {
  const world = freshWorld(2);
  world.final.push({ callsign: 'BHA555', type: 'AT72', eta: 100, stand: 'D2' });
  const find = () => world.sim.aircraft.find((a) => a.callsign === 'BHA555');
  runUntilWorld(world, () => find()?.waiting === 'clearance', 6000);
  expect(find()!.waiting).toBe('clearance');
  expect(distToRef(find()!.pos, 'B')).toBeLessThan(5);
  expect(distToRef(find()!.pos, 'F')).toBeGreaterThan(30);
  expect(world.command('BHA555', { type: 'taxi', to: { kind: 'stand', id: 'D2' }, via: ['B', 'H'] })).toEqual(
    {
      ok: true,
    },
  );
  const events = runUntilWorld(world, (ev) => ev.some((e) => e.type === 'parked'), 8000);
  expect(events.some((e) => e.type === 'runwayVacated')).toBe(true);
  expect(find()!.stand).toBe('D2');
  expect(find()!.phase).toBe('parked');
});

function distAlongPath(path: readonly P2[], pos: P2): number {
  let best = 0;
  let bestD = Infinity;
  let cum = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const seg = Math.hypot(dx, dz);
    const l2 = dx * dx + dz * dz;
    const t = l2 ? Math.max(0, Math.min(1, ((pos.x - a.x) * dx + (pos.z - a.z) * dz) / l2)) : 0;
    const d = Math.hypot(pos.x - (a.x + dx * t), pos.z - (a.z + dz * t));
    const s = cum + seg * t;
    if (d < bestD) {
      bestD = d;
      best = s;
    }
    cum += seg;
  }
  return best;
}

test('an ATR for D2 slows at the turn-off and vacates quickly', () => {
  const world = freshWorld(2);
  world.final.push({ callsign: 'BHA555', type: 'AT72', eta: 100, stand: 'D2' });
  const find = () => world.sim.aircraft.find((a) => a.callsign === 'BHA555');

  runUntilWorld(world, () => find()?.phase === 'rollout', 6000);
  const touchdownAt = world.sim.time;
  expect(find()?.phase).toBe('rollout');

  const plan = (
    world as unknown as {
      landingPlan(
        type: string,
        stand: string,
      ): { path: P2[]; exitId: string; holdS: number; turnOffS: number };
    }
  ).landingPlan('AT72', 'D2');
  const lenM = sizeFor('AT72').len;
  const turnOffTrailS = lenM + plan.turnOffS;
  const holdTrailS = lenM + plan.holdS;

  let speedAtTurnOff = -1;
  let minBeforeHold = Infinity;
  let vacatingAt = -1;
  for (let i = 0; i < 4000; i++) {
    world.step();
    const ac = find();
    if (!ac) break;
    const trailS = lenM + distAlongPath(plan.path, ac.pos);
    if (speedAtTurnOff < 0 && trailS >= turnOffTrailS) speedAtTurnOff = ac.speedKt;
    if (trailS < holdTrailS && (ac.phase === 'rollout' || ac.phase === 'vacating')) {
      minBeforeHold = Math.min(minBeforeHold, ac.speedKt);
    }
    if (ac.phase === 'vacating' && vacatingAt < 0) {
      vacatingAt = world.sim.time;
      break;
    }
  }

  expect(vacatingAt).toBeGreaterThan(0);
  expect(vacatingAt - touchdownAt).toBeLessThan(85);
  expect(speedAtTurnOff).toBeGreaterThan(14);
  expect(speedAtTurnOff).toBeLessThan(17); // one tick of braking is 1.7 kt
  expect(minBeforeHold).toBeGreaterThanOrEqual(14);
});

test('an A320 for stand 6 still lands and parks', () => {
  const world = freshWorld(2);
  world.final.push({ callsign: 'DLH101', type: 'A320', eta: 100, stand: '6' });
  const find = () => world.sim.aircraft.find((a) => a.callsign === 'DLH101');
  runUntilWorld(world, () => find()?.waiting === 'clearance', 8000);
  expect(find()).toBeDefined();
  expect(world.command('DLH101', { type: 'taxi', to: { kind: 'stand', id: '6' }, via: [] })).toEqual({
    ok: true,
  });
  runUntilWorld(world, (ev) => ev.some((e) => e.type === 'parked' && e.ac.callsign === 'DLH101'), 12000);
  expect(find()?.phase).toBe('parked');
  expect(find()?.stand).toBe('6');
});

// 2: a pushback into an aircraft behind it. 45: two leaving neighbouring stands.
test.each([2, 45])(
  'busy hours without aircraft touching (seed %i)',
  (seed) => {
    const world = new GroundWorld(map, VNKT, {
      seed,
      arrivalsPerHour: 12,
      departuresPerHour: 12,
      startParked: 2,
      landing: '02',
    });
    for (let i = 0; i < 10800; i++) {
      world.step();
      bot(world);
      if (overlapCount(world.sim)) throw new Error(`t ${world.time}: ${overlapPairs(world.sim).join()}`);
    }
  },
  120000,
);
