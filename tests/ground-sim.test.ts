import { expect, test } from 'vitest';
import { GROUND_MAPS, VNKT, Rng } from '../src/core';
import { GroundSim } from '../src/core/ground/groundSim';
import { sizeFor } from '../src/core/aircraft/size';
import type { GroundAircraft, GroundEvent } from '../src/core/ground/types';
import type { P2 } from '../src/core/ground/graph';

const map = GROUND_MAPS.VNKT!;
const fresh = () => new GroundSim(map, VNKT.runways);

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
  const moving = sim.aircraft.filter((a) => a.phase !== 'parked');
  let bad = 0;
  for (let i = 0; i < moving.length; i++)
    for (let j = i + 1; j < moving.length; j++) {
      const a = moving[i]!;
      const b = moving[j]!;
      if (segDist(tailOf(a), a.pos, tailOf(b), b.pos) < 0.2) bad++;
    }
  return bad;
}
function runUntil(sim: GroundSim, pred: (events: GroundEvent[]) => boolean, max = 4000): GroundEvent[] {
  const all: GroundEvent[] = [];
  for (let i = 0; i < max; i++) {
    const ev = sim.step();
    all.push(...ev);
    if (pred(ev)) return all;
  }
  return all;
}
function arrival(sim: GroundSim, callsign: string, exit = 'C', type = 'A320'): GroundAircraft {
  const ac = sim.add({ callsign, type, kind: 'arrival', exit });
  runUntil(sim, (ev) => ev.some((e) => e.type === 'call' && e.what === 'vacated'));
  return ac;
}

test('an arrival at C taxis via F to stand 5 and parks within 1 m, heading as the stand', () => {
  const sim = fresh();
  const ac = sim.add({ callsign: 'TEST1', type: 'A320', kind: 'arrival', exit: 'C' });
  const ev1 = runUntil(sim, (ev) => ev.some((e) => e.type === 'call' && e.what === 'vacated'));
  expect(ev1.some((e) => e.type === 'runwayVacated')).toBe(false);
  expect(sim.runwayHeld()).toBe(true);
  expect(ac.phase).toBe('vacating');
  expect(ac.waiting).toBe('clearance');
  const ok = sim.command('TEST1', { type: 'taxi', to: { kind: 'stand', id: '5' }, via: ['F'] });
  expect(ok).toEqual({ ok: true });
  expect(ac.phase).toBe('taxi');
  const ev2 = runUntil(sim, (ev) => ev.some((e) => e.type === 'parked'));
  expect(ev2.some((e) => e.type === 'parked')).toBe(true);
  expect(ev2.some((e) => e.type === 'runwayVacated')).toBe(true);
  expect(sim.runwayHeld()).toBe(false);
  const stand = map.stands.find((s) => s.id === '5')!;
  expect(ac.phase).toBe('parked');
  expect(Math.hypot(ac.pos.x - stand.stop.x, ac.pos.z - stand.stop.z)).toBeLessThan(1);
  expect(Math.abs(((ac.headingDeg - stand.headingDeg + 540) % 360) - 180)).toBeLessThan(2);
});

test('unknown taxiways and disconnected routes are refused; contactTower is refused for arrivals', () => {
  const sim = fresh();
  const ac = arrival(sim, 'TEST2');
  const bad = sim.command('TEST2', { type: 'taxi', to: { kind: 'stand', id: '5' }, via: ['ZZ'] });
  expect(bad).toEqual({ ok: false, text: 'unable, there is no taxiway ZZ' });
  const noWay = sim.command('TEST2', { type: 'taxi', to: { kind: 'stand', id: '5' }, via: ['B', 'F'] });
  expect(noWay.ok).toBe(false);
  if (!noWay.ok) expect(noWay.text).toMatch(/^unable, .+ does not lead to .+$/);
  expect(sim.command('TEST2', { type: 'contactTower' })).toEqual({
    ok: false,
    text: 'unable, we are looking for our stand',
  });
  expect(sim.command('TEST2', { type: 'clearance' })).toEqual({
    ok: false,
    text: 'unable, we are inbound',
  });
  for (const type of ['startup', 'pushback'] as const)
    expect(sim.command('TEST2', { type })).toEqual({ ok: false, text: 'unable' });
  expect(sim.command('TEST2', { type: 'sayAgain' })).toEqual({ ok: true });
  void ac;
});

test('an intermediate hold stops the aircraft until continueTaxi', () => {
  const sim = fresh();
  const ac = arrival(sim, 'TEST3');
  expect(
    sim.command('TEST3', { type: 'taxi', to: { kind: 'stand', id: 'N1' }, via: [], holdShort: 'P2' }),
  ).toEqual({
    ok: true,
  });
  runUntil(sim, () => ac.waiting === 'told');
  expect(ac.waiting).toBe('told');
  expect(ac.holdShort).toBe('P2');
  const p2 = map.holds.find((h) => h.id === 'P2')!;
  const mid = { x: (p2.a.x + p2.b.x) / 2, z: (p2.a.z + p2.b.z) / 2 };
  const holdDir = { x: p2.b.x - p2.a.x, z: p2.b.z - p2.a.z };
  const away = { x: holdDir.z, z: -holdDir.x };
  const side = (ac.pos.x - mid.x) * away.x + (ac.pos.z - mid.z) * away.z;
  const side0 = Math.abs(side);
  expect(side0).toBeGreaterThan(1.5);
  const before = { ...ac.pos };
  runUntil(sim, () => false, 20);
  expect(Math.hypot(ac.pos.x - before.x, ac.pos.z - before.z)).toBeLessThan(0.01);
  expect(sim.command('TEST3', { type: 'continueTaxi' })).toEqual({ ok: true });
  runUntil(sim, () => false, 20);
  expect(ac.waiting).not.toBe('told');
  expect(ac.speedKt).toBeGreaterThan(0);
});

test('no aircraft passes a runway hold, and continueTaxi does not release it', () => {
  const sim = fresh();
  const d1 = map.stands.find((s) => s.id === 'D1')!;
  const ac = sim.add({ callsign: 'TEST4', type: 'AT72', kind: 'departure', stand: 'D1' });
  expect(sim.command('TEST4', { type: 'taxi', to: { kind: 'hold', id: 'C' }, via: [] })).toEqual({
    ok: false,
    text: 'unable, engines are not running',
  });
  sim.command('TEST4', { type: 'clearance' });
  sim.command('TEST4', { type: 'startup' });
  runUntil(sim, () => false, 82);
  expect(sim.command('TEST4', { type: 'taxi', to: { kind: 'hold', id: 'C' }, via: [] })).toEqual({
    ok: true,
  });
  const hold = map.holds.find((h) => h.id === 'C')!;
  const mid = { x: (hold.a.x + hold.b.x) / 2, z: (hold.a.z + hold.b.z) / 2 };
  let normal = { x: -(hold.b.z - hold.a.z), z: hold.b.x - hold.a.x };
  if (normal.x > 0) normal = { x: -normal.x, z: -normal.z };
  const nl = Math.hypot(normal.x, normal.z);
  const apronSide = (p: P2) => ((p.x - mid.x) * normal.x + (p.z - mid.z) * normal.z) / nl;
  for (let i = 0; i < 3000 && ac.waiting !== 'runwayHold'; i++) {
    sim.step();
    expect(apronSide(ac.pos)).toBeGreaterThan(0);
  }
  expect(ac.waiting).toBe('runwayHold');
  expect(apronSide(ac.pos)).toBeGreaterThan(1);
  expect(sim.command('TEST4', { type: 'continueTaxi' })).toEqual({ ok: true });
  const before = { ...ac.pos };
  runUntil(sim, () => false, 40);
  expect(ac.waiting).toBe('runwayHold');
  expect(Math.hypot(ac.pos.x - before.x, ac.pos.z - before.z)).toBeLessThan(0.01);
  void d1;
});

test('a follower keeps its gap, never overlaps, and moves again when the leader does', () => {
  const sim = fresh();
  const leader = arrival(sim, 'LEAD1');
  expect(sim.command('LEAD1', { type: 'taxi', to: { kind: 'stand', id: 'N1' }, via: [] })).toEqual({
    ok: true,
  });
  runUntil(sim, () => false, 100);
  const follower = arrival(sim, 'FOLL1');
  expect(sim.command('FOLL1', { type: 'taxi', to: { kind: 'stand', id: 'N2' }, via: [] })).toEqual({
    ok: true,
  });
  expect(sim.command('LEAD1', { type: 'holdPosition' })).toEqual({ ok: true });
  let minGap = Infinity;
  let sawTraffic = false;
  let sawMoving = false;
  for (let i = 0; i < 2000; i++) {
    sim.step();
    expect(overlapCount(sim)).toBe(0);
    const gap = Math.hypot(follower.pos.x - leader.pos.x, follower.pos.z - leader.pos.z);
    minGap = Math.min(minGap, gap);
    if (follower.waiting === 'traffic') {
      sawTraffic = true;
      expect(gap).toBeGreaterThan(15);
      expect(sim.command('LEAD1', { type: 'continueTaxi' })).toEqual({ ok: true });
    }
    if (sawTraffic && follower.speedKt > 1) {
      sawMoving = true;
      break;
    }
  }
  expect(sawTraffic).toBe(true);
  expect(sawMoving).toBe(true);
  expect(minGap).toBeGreaterThan(15);
});

test('giveWay stops until the other has passed, then goes on', () => {
  const sim = fresh();
  const a = arrival(sim, 'GIVE1');
  const b = sim.add({
    callsign: 'GIVE2',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: -151, z: -309 }, headingDeg: 21 },
  });
  expect(sim.command('GIVE2', { type: 'taxi', to: { kind: 'stand', id: 'N1' }, via: [] })).toEqual({
    ok: true,
  });
  expect(sim.command('GIVE1', { type: 'taxi', to: { kind: 'stand', id: 'N2' }, via: [] })).toEqual({
    ok: true,
  });
  expect(sim.command('GIVE1', { type: 'giveWay', to: 'GIVE2' })).toEqual({ ok: true });
  let sawGiveWay = false;
  let resumed = false;
  for (let i = 0; i < 5000; i++) {
    sim.step();
    expect(overlapCount(sim)).toBe(0);
    if (a.waiting === 'giveWay') {
      sawGiveWay = true;
      expect(a.waitingFor).toBe('GIVE2');
    }
    if (sawGiveWay && a.waiting !== 'giveWay' && a.speedKt > 1) {
      resumed = true;
      break;
    }
    void b;
  }
  expect(sawGiveWay).toBe(true);
  expect(resumed).toBe(true);
});

test('crossing traffic does not deadlock', () => {
  const sim = fresh();
  const a = arrival(sim, 'CROSS1');
  const b = sim.add({
    callsign: 'CROSS2',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: -151, z: -309 }, headingDeg: 21 },
  });
  expect(sim.command('CROSS2', { type: 'taxi', to: { kind: 'stand', id: 'N1' }, via: [] })).toEqual({
    ok: true,
  });
  expect(sim.command('CROSS1', { type: 'taxi', to: { kind: 'stand', id: 'N2' }, via: [] })).toEqual({
    ok: true,
  });
  for (let i = 0; i < 6000 && (a.phase !== 'parked' || b.phase !== 'parked'); i++) {
    sim.step();
    expect(overlapCount(sim)).toBe(0);
  }
  expect(a.phase).toBe('parked');
  expect(b.phase).toBe('parked');
});

test('a forced head-on stops both, reports once, and towBack lets both reach their stands', () => {
  const sim = fresh();
  const a = sim.add({
    callsign: 'HEAD1',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: -140, z: -350 }, headingDeg: 21 },
  });
  const b = sim.add({
    callsign: 'HEAD2',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: -120, z: -395 }, headingDeg: 201 },
  });
  expect(sim.command('HEAD1', { type: 'taxi', to: { kind: 'stand', id: 'N1' }, via: [] })).toEqual({
    ok: true,
  });
  expect(sim.command('HEAD2', { type: 'taxi', to: { kind: 'stand', id: '5' }, via: [] })).toEqual({
    ok: true,
  });
  let headOnEvents = 0;
  for (let i = 0; i < 200 && a.waiting !== 'headOn'; i++) {
    for (const e of sim.step()) if (e.type === 'headOn') headOnEvents++;
  }
  expect(a.waiting).toBe('headOn');
  expect(b.waiting).toBe('headOn');
  expect(a.waitingFor).toBe('HEAD2');
  expect(b.waitingFor).toBe('HEAD1');
  expect(headOnEvents).toBe(1);
  const gap = Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z);
  expect(gap).toBeGreaterThanOrEqual(40 - 0.01);
  for (let i = 0; i < 60; i++) for (const e of sim.step()) if (e.type === 'headOn') headOnEvents++;
  expect(headOnEvents).toBe(1);
  expect(sim.command('HEAD1', { type: 'towBack' })).toEqual({ ok: true });
  expect(a.phase).toBe('tow');
  runUntil(sim, () => a.phase === 'taxi');
  expect(a.goal).toBeNull();
  expect(sim.command('HEAD1', { type: 'taxi', to: { kind: 'stand', id: 'N1' }, via: [] })).toEqual({
    ok: true,
  });
  runUntil(sim, () => a.phase === 'parked' && b.phase === 'parked', 6000);
  expect(a.phase).toBe('parked');
  expect(b.phase).toBe('parked');
});

test('a stand that is taken or too small is refused', () => {
  const sim = fresh();
  arrival(sim, 'STAND1');
  expect(sim.command('STAND1', { type: 'taxi', to: { kind: 'stand', id: '5' }, via: [] })).toEqual({
    ok: true,
  });
  const b = sim.add({
    callsign: 'STAND2',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: -151, z: -309 }, headingDeg: 21 },
  });
  expect(sim.command('STAND2', { type: 'taxi', to: { kind: 'stand', id: '5' }, via: [] })).toEqual({
    ok: false,
    text: 'unable, stand 5 is occupied',
  });
  sim.add({
    callsign: 'BIG1',
    type: 'A388',
    kind: 'departure',
    at: { pos: { x: -140, z: -350 }, headingDeg: 21 },
  });
  expect(sim.command('BIG1', { type: 'taxi', to: { kind: 'stand', id: '10' }, via: [] })).toEqual({
    ok: false,
    text: 'unable, stand 10 is too small for us',
  });
  expect(sim.command('STAND2', { type: 'taxi', to: { kind: 'stand', id: '7' }, via: [] })).toEqual({
    ok: true,
  });
  expect(sim.command('STAND1', { type: 'taxi', to: { kind: 'stand', id: '7' }, via: [] })).toMatchObject({
    ok: false,
  });
  void b;
});

test('two runs with the same commands give identical positions', () => {
  const run = () => {
    const sim = fresh();
    const a = sim.add({ callsign: 'DET1', type: 'A320', kind: 'arrival', exit: 'C' });
    const b = sim.add({
      callsign: 'DET2',
      type: 'AT72',
      kind: 'departure',
      at: { pos: { x: -151, z: -309 }, headingDeg: 21 },
    });
    const trace: string[] = [];
    for (let i = 0; i < 300; i++) {
      if (i === 40) sim.command('DET1', { type: 'taxi', to: { kind: 'stand', id: '5' }, via: ['F'] });
      if (i === 50) sim.command('DET2', { type: 'taxi', to: { kind: 'stand', id: 'N1' }, via: [] });
      if (i === 120) sim.command('DET1', { type: 'holdPosition' });
      if (i === 180) sim.command('DET1', { type: 'continueTaxi' });
      sim.step();
      trace.push(
        `${a.pos.x.toFixed(4)},${a.pos.z.toFixed(4)},${a.headingDeg.toFixed(3)},${b.pos.x.toFixed(4)},${b.pos.z.toFixed(4)},${b.headingDeg.toFixed(3)}`,
      );
    }
    return trace;
  };
  expect(run()).toEqual(run());
});

test('soak: ten aircraft to random stands for 30 minutes never overlap', () => {
  const sim = fresh();
  const rng = new Rng(20261226);
  const choices = map.stands.filter(
    (s) => !s.unused && s.maxSpan >= 30 && s.id !== 'D15' && s.id !== '16' && s.id !== '17',
  );
  const promised = new Set<string>();
  const exits = ['C', 'D', 'B', 'U', 'T', 'S', 'E', 'K', 'L'];
  const plane = (): GroundAircraft => {
    for (let tries = 0; tries < 100; tries++) {
      const stand = rng.pick(choices);
      if (promised.has(stand.id)) continue;
      const type = stand.maxSpan >= 36 ? rng.pick(['A320', 'B738', 'AT72']) : 'AT72';
      promised.add(stand.id);
      const ac = sim.add({
        callsign: `SOAK${promised.size}`,
        type,
        kind: 'arrival',
        exit: rng.pick(exits),
      });
      return ac;
    }
    throw new Error('no free stand');
  };
  let next = 0;
  const planeNow: GroundAircraft[] = [];
  for (let tick = 0; tick < 3600; tick++) {
    if (planeNow.length < 10 && tick >= next) {
      planeNow.push(plane());
      next = tick + 120;
    }
    const events = sim.step();
    expect(overlapCount(sim)).toBe(0);
    for (const e of events) {
      if (e.type === 'call' && e.what === 'vacated') {
        const ac = e.ac;
        const free = choices.filter((s) => !promised.has(s.id));
        if (!free.length) continue;
        const stand = rng.pick(free);
        promised.add(stand.id);
        sim.command(ac.callsign, { type: 'taxi', to: { kind: 'stand', id: stand.id }, via: [] });
      }
    }
  }
  expect(planeNow.length).toBe(10);
}, 60000);

test('soak: twelve aircraft, departures to holds, seeds 1 to 5, 20 minutes, no overlaps or stuck traffic', () => {
  const exits = ['E', 'D', 'C', 'B', 'U', 'T', 'S'];
  const standPool = map.stands.filter(
    (s) => !s.unused && s.maxSpan >= 36 && s.id !== 'D15' && s.id !== 'D16' && s.id !== 'D17',
  );
  const depStarts = [
    { pos: { x: -145, z: -325 }, headingDeg: 21, holds: ['T', 'S', 'U'] },
    { pos: { x: -122, z: -384 }, headingDeg: 201, holds: ['L', 'K', 'E'] },
    { pos: { x: 68, z: -1023 }, headingDeg: 21, holds: ['T', 'S'] },
    { pos: { x: 97, z: -1094 }, headingDeg: 201, holds: ['L', 'K', 'E'] },
  ];
  const holdNormals = new Map<string, { mid: P2; n: P2 }>();
  for (const h of map.holds.filter((x) => x.kind === 'runway')) {
    let n = { x: -(h.b.z - h.a.z), z: h.b.x - h.a.x };
    if (n.x > 0) n = { x: -n.x, z: -n.z };
    const l = Math.hypot(n.x, n.z);
    holdNormals.set(h.id, {
      mid: { x: (h.a.x + h.b.x) / 2, z: (h.a.z + h.b.z) / 2 },
      n: { x: n.x / l, z: n.z / l },
    });
  }
  const apronSide = (id: string, p: P2): number => {
    const h = holdNormals.get(id)!;
    return (p.x - h.mid.x) * h.n.x + (p.z - h.mid.z) * h.n.z;
  };
  for (const seed of [1, 2, 3, 4, 5]) {
    const sim = fresh();
    const rng = new Rng(seed);
    const promised = new Set<string>();
    const goals = new Map<string, { to: { kind: 'stand' | 'hold'; id: string }; via: string[] }>();
    const depHolds = new Map<string, string>();
    const trafficSince = new Map<string, number>();
    const headOnSince = new Map<string, number>();
    const towed = new Set<string>();
    let added = 0;
    let nextAdd = 0;
    const allParked = () =>
      sim.aircraft.every((a) => a.phase === 'parked' || a.kind === 'departure') && sim.aircraft.length === 0;
    void allParked;
    for (let tick = 0; tick < 2400; tick++) {
      if (added < 12 && tick >= nextAdd) {
        const departureSlot = added % 2 === 1;
        if (departureSlot) {
          const starts = depStarts.filter((st) =>
            sim.aircraft.every((ac) => Math.hypot(ac.pos.x - st.pos.x, ac.pos.z - st.pos.z) > 70),
          );
          if (starts.length) {
            const st = rng.pick(starts);
            const hold = rng.pick(st.holds);
            const callsign = `S${seed}D${added}`;
            sim.add({
              callsign,
              type: 'A320',
              kind: 'departure',
              at: { pos: st.pos, headingDeg: st.headingDeg },
            });
            depHolds.set(callsign, hold);
            goals.set(callsign, { to: { kind: 'hold', id: hold }, via: [] });
            const res = sim.command(callsign, { type: 'taxi', to: { kind: 'hold', id: hold }, via: [] });
            expect(res).toEqual({ ok: true });
            added++;
            nextAdd = tick + 150;
          }
        } else {
          const callsign = `S${seed}A${added}`;
          sim.add({ callsign, type: 'A320', kind: 'arrival', exit: rng.pick(exits) });
          added++;
          nextAdd = tick + 150;
        }
      }
      sim.step();
      expect(overlapCount(sim)).toBe(0);
      for (const ac of sim.aircraft) {
        if (
          ac.kind !== 'arrival' ||
          ac.phase !== 'vacating' ||
          ac.goal !== null ||
          ac.waiting !== 'clearance' ||
          goals.has(ac.callsign)
        )
          continue;
        for (const stand of standPool) {
          if (promised.has(stand.id)) continue;
          const res = sim.command(ac.callsign, {
            type: 'taxi',
            to: { kind: 'stand', id: stand.id },
            via: [],
          });
          if (res.ok) {
            promised.add(stand.id);
            goals.set(ac.callsign, { to: { kind: 'stand', id: stand.id }, via: [] });
            break;
          }
        }
      }
      // Hold short checks for departures: a runway hold is never crossed.
      for (const ac of sim.aircraft) {
        const hold = depHolds.get(ac.callsign);
        if (!hold) continue;
        expect(apronSide(hold, ac.pos)).toBeGreaterThan(0);
        if (ac.waiting === 'runwayHold') sim.remove(ac.callsign);
      }
      // Tow back after a minute of standing head-on, then take the aircraft out of the jam.
      for (const ac of sim.aircraft) {
        if (ac.waiting !== 'headOn') {
          headOnSince.delete(ac.callsign);
          continue;
        }
        const since = headOnSince.get(ac.callsign) ?? tick;
        headOnSince.set(ac.callsign, since);
        if (tick - since >= 120 && !towed.has(ac.callsign)) {
          const res = sim.command(ac.callsign, { type: 'towBack' });
          if (res.ok) towed.add(ac.callsign);
        }
      }
      for (const ac of [...sim.aircraft])
        if (towed.has(ac.callsign) && ac.phase !== 'tow') sim.remove(ac.callsign);
      for (const ac of sim.aircraft) {
        if (ac.waiting === 'traffic') {
          const since = trafficSince.get(ac.callsign) ?? tick;
          trafficSince.set(ac.callsign, since);
          expect(tick - since).toBeLessThan(600);
        } else trafficSince.delete(ac.callsign);
      }
    }
    expect(added).toBe(12);
  }
}, 180000);

test('contactTower only at a runway hold, or close on the way to it', () => {
  const sim = fresh();
  const ac = sim.add({ callsign: 'CT1', type: 'AT72', kind: 'departure', stand: 'D1' });
  sim.command('CT1', { type: 'clearance' });
  sim.command('CT1', { type: 'startup' });
  runUntil(sim, () => false, 82);
  expect(sim.command('CT1', { type: 'contactTower' })).toEqual({
    ok: false,
    text: 'unable, we are not at the holding point yet',
  });
  expect(sim.command('CT1', { type: 'taxi', to: { kind: 'hold', id: 'C' }, via: [] })).toEqual({ ok: true });
  // Far from the hold: still refused.
  expect(sim.command('CT1', { type: 'contactTower' })).toEqual({
    ok: false,
    text: 'unable, we are not at the holding point yet',
  });
  // Close to the hold: accepted early, frequency changes when it stops there.
  let acceptedEarly = false;
  for (let i = 0; i < 3000 && ac.waiting !== 'runwayHold'; i++) {
    sim.step();
    if (!acceptedEarly) {
      const r = sim.command('CT1', { type: 'contactTower' });
      if (r.ok) acceptedEarly = true;
    }
  }
  expect(acceptedEarly).toBe(true);
  expect(ac.waiting).toBe('runwayHold');
  expect(ac.comms).toBe('tower');
});

test('contactTower at a runway hold switches to tower', () => {
  const sim = fresh();
  const ac = sim.add({ callsign: 'CT2', type: 'AT72', kind: 'departure', stand: 'D1' });
  sim.command('CT2', { type: 'clearance' });
  sim.command('CT2', { type: 'startup' });
  runUntil(sim, () => false, 82);
  sim.command('CT2', { type: 'taxi', to: { kind: 'hold', id: 'C' }, via: [] });
  runUntil(sim, () => ac.waiting === 'runwayHold');
  expect(sim.command('CT2', { type: 'contactTower' })).toEqual({ ok: true });
  expect(ac.comms).toBe('tower');
});

test('queued taxi during pushback is validated at once', () => {
  const sim = fresh();
  const pbStand = map.stands.find((s) => s.pushback && !s.unused && s.maxSpan >= 36)!;
  const blockStand = map.stands.find((s) => !s.unused && s.id !== pbStand.id && s.maxSpan >= 36)!;
  sim.add({ callsign: 'Q1', type: 'A320', kind: 'departure', stand: pbStand.id });
  sim.command('Q1', { type: 'clearance' });
  sim.command('Q1', { type: 'startup' });
  runUntil(sim, () => false, 200);
  sim.add({ callsign: 'BLOCK', type: 'A320', kind: 'departure', stand: blockStand.id });
  const pb = sim.command('Q1', { type: 'pushback', facing: 'south' });
  const okPb = pb.ok ? pb : sim.command('Q1', { type: 'pushback', facing: 'north' });
  expect(okPb.ok).toBe(true);
  expect(sim.command('Q1', { type: 'taxi', to: { kind: 'stand', id: blockStand.id }, via: [] })).toEqual({
    ok: false,
    text: `unable, stand ${blockStand.id} is occupied`,
  });
  expect(sim.command('Q1', { type: 'taxi', to: { kind: 'stand', id: 'NOPE' }, via: [] })).toEqual({
    ok: false,
    text: 'unable, there is no stand NOPE',
  });
  expect(sim.command('Q1', { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['ZZ'] })).toEqual({
    ok: false,
    text: 'unable, there is no taxiway ZZ',
  });
  // A good one is kept: from then on it does not wait for the player, and it goes by itself.
  const ac = sim.aircraft.find((a) => a.callsign === 'Q1')!;
  runUntil(sim, () => ac.phase === 'taxi');
  expect(ac.waiting).toBe('clearance');
  expect(sim.command('Q1', { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: [] })).toEqual({ ok: true });
  expect(ac.waiting).toBeNull();
  sim.step();
  expect(ac.waiting).toBeNull();
  runUntil(sim, () => ac.goal !== null);
  expect(ac.goal).toEqual({ kind: 'hold', id: 'L' });
});

test('giveWay refuses when ways do not meet and the other has a clearance', () => {
  const sim = fresh();
  sim.add({
    callsign: 'GW1',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: -120, z: -395 }, headingDeg: 201 },
  });
  sim.add({
    callsign: 'GW2',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: 68, z: -1023 }, headingDeg: 21 },
  });
  expect(sim.command('GW2', { type: 'taxi', to: { kind: 'stand', id: 'N1' }, via: [] })).toEqual({
    ok: true,
  });
  expect(sim.command('GW1', { type: 'taxi', to: { kind: 'stand', id: '5' }, via: [] })).toEqual({ ok: true });
  expect(sim.command('GW1', { type: 'giveWay', to: 'GW2' })).toEqual({
    ok: false,
    text: "unable, we don't cross their way",
  });
});

test('giveWay refuses when the other aircraft is parked', () => {
  const sim = fresh();
  sim.add({
    callsign: 'GW1',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: -120, z: -395 }, headingDeg: 201 },
  });
  const parked = sim.add({ callsign: 'PARK1', type: 'A320', kind: 'departure', stand: '5' });
  expect(parked.phase).toBe('parked');
  expect(sim.command('GW1', { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: [] })).toEqual({ ok: true });
  expect(sim.command('GW1', { type: 'giveWay', to: 'PARK1' })).toEqual({
    ok: false,
    text: 'unable, they are on stand',
  });
});

test('giveWay with no crossing waits when the other has no clearance, then releases when away', () => {
  const sim = fresh();
  // A will taxi; B is close but has no route (no clearance).
  const a = sim.add({
    callsign: 'GWA',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: -151, z: -309 }, headingDeg: 21 },
  });
  sim.add({
    callsign: 'GWB',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: -140, z: -320 }, headingDeg: 201 },
  });
  expect(sim.command('GWA', { type: 'taxi', to: { kind: 'stand', id: 'N1' }, via: [] })).toEqual({
    ok: true,
  });
  const r = sim.command('GWA', { type: 'giveWay', to: 'GWB' });
  expect(r).toEqual({ ok: true });
  runUntil(sim, () => false, 40);
  expect(a.speedKt).toBeLessThan(1);
  // Once the other one is gone it goes on by itself.
  sim.remove('GWB');
  runUntil(sim, () => a.speedKt > 1, 4000);
  expect(a.speedKt).toBeGreaterThan(0);
});

test('after a tow-back the aircraft keeps stoppedAt while waiting for clearance', () => {
  const sim = fresh();
  const a = sim.add({
    callsign: 'TW1',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: -140, z: -350 }, headingDeg: 21 },
  });
  sim.add({
    callsign: 'TW2',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: -120, z: -395 }, headingDeg: 201 },
  });
  sim.command('TW1', { type: 'taxi', to: { kind: 'stand', id: 'N1' }, via: [] });
  sim.command('TW2', { type: 'taxi', to: { kind: 'stand', id: '5' }, via: [] });
  runUntil(sim, () => a.waiting === 'headOn');
  expect(sim.command('TW1', { type: 'towBack' })).toEqual({ ok: true });
  runUntil(sim, () => a.phase === 'taxi');
  expect(a.waiting).toBe('clearance');
  runUntil(sim, () => false, 20);
  expect(a.stoppedAt).not.toBeNull();
});

test('a held aircraft facing traffic does not trigger head-on until it continues', () => {
  const sim = fresh();
  sim.add({
    callsign: 'HH1',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: -140, z: -350 }, headingDeg: 21 },
  });
  const b = sim.add({
    callsign: 'HH2',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: -120, z: -395 }, headingDeg: 201 },
  });
  sim.command('HH1', { type: 'taxi', to: { kind: 'stand', id: 'N1' }, via: [] });
  sim.command('HH2', { type: 'taxi', to: { kind: 'stand', id: '5' }, via: [] });
  // Hold A before they meet.
  sim.command('HH1', { type: 'holdPosition' });
  let headOn = 0;
  for (let i = 0; i < 400; i++) for (const e of sim.step()) if (e.type === 'headOn') headOn++;
  expect(headOn).toBe(0);
  expect(b.speedKt).toBeLessThan(1);
  // Once A continues, normal head-on rule applies.
  sim.command('HH1', { type: 'continueTaxi' });
  for (let i = 0; i < 400; i++) for (const e of sim.step()) if (e.type === 'headOn') headOn++;
  expect(headOn).toBe(1);
});

test('stopping at an intermediate hold as goal reports holding short', () => {
  const sim = fresh();
  const ac = sim.add({
    callsign: 'IH1',
    type: 'A320',
    kind: 'departure',
    at: { pos: { x: -151, z: -309 }, headingDeg: 21 },
  });
  expect(sim.command('IH1', { type: 'taxi', to: { kind: 'hold', id: 'P2' }, via: [] })).toEqual({ ok: true });
  const events = runUntil(sim, (ev) => ev.some((e) => e.type === 'call' && e.what === 'holding'));
  expect(events.some((e) => e.type === 'call' && e.what === 'holding')).toBe(true);
  expect(ac.waiting).toBe('clearance');
});
