import { expect, test } from 'vitest';
import { GROUND_MAPS, VNKT, type Airport } from '../src/core';
import { sizeFor } from '../src/core/aircraft/size';
import { GroundWorld, holdRefusal } from '../src/core/ground/groundWorld';
import { GroundSession } from '../src/game/groundSession';
import { usualRoute } from '../src/ui/groundBuild';

const map = GROUND_MAPS.VNKT!;
const rwy02 = VNKT.runways.find((r) => r.id === '02')!;
const rwy20 = { ...rwy02, id: '20' };
const AP20: Airport = { ...VNKT, runways: [rwy20] };

function freshWorld(airport: Airport = VNKT): GroundWorld {
  return new GroundWorld(map, airport, {
    seed: 1,
    arrivalsPerHour: 0,
    departuresPerHour: 0,
    startParked: 0,
  });
}

function standFor(type: string): string {
  const span = sizeFor(type).span;
  return map.stands.find((s) => !s.unused && s.maxSpan >= span)!.id;
}

/** Every type an airline at Kathmandu flies. */
const TYPES = [...new Set(VNKT.airlines.flatMap((a) => a.types))];

test('holdRefusal agrees with the simulation for every hold, runway and departure type', () => {
  for (const [airport, rwy, lenM] of [
    [VNKT, rwy02, rwy02.lengthFt * 0.3048],
    [AP20, rwy20, rwy20.lengthFt * 0.3048],
  ] as const) {
    for (const type of TYPES) {
      const world = freshWorld(airport);
      map.holds.forEach((hold, i) => {
        const cs = `T${i}`;
        world.sim.add({
          callsign: cs,
          type,
          kind: 'departure',
          stand: standFor(type),
          destination: 'Pokhara',
        });
        expect(world.command(cs, { type: 'clearance' })).toEqual({ ok: true });
        expect(world.command(cs, { type: 'startup' })).toEqual({ ok: true });
        const reason = holdRefusal(map, rwy, lenM, hold.id);
        const res = world.command(cs, { type: 'taxi', to: { kind: 'hold', id: hold.id }, via: [] });
        const refusedForRoom = !res.ok && res.text === `unable, not enough runway for us from ${hold.id}`;
        expect(refusedForRoom, `${rwy.id} ${type} ${hold.id}`).toBe(reason !== null);
      });
    }
  }
});

test('an intermediate hold is a stop on the way: a departure may be sent there', () => {
  const inter = map.holds.filter((h) => h.kind === 'intermediate');
  expect(inter.length).toBeGreaterThan(0);
  for (const h of inter) {
    expect(holdRefusal(map, rwy02, rwy02.lengthFt * 0.3048, h.id)).toBeNull();
  }
  const world = freshWorld();
  world.sim.add({ callsign: 'BHA1', type: 'AT72', kind: 'departure', stand: 'D2', destination: 'Pokhara' });
  world.command('BHA1', { type: 'clearance' });
  world.command('BHA1', { type: 'startup' });
  const answers = inter.map((h) =>
    world.command('BHA1', { type: 'taxi', to: { kind: 'hold', id: h.id }, via: [] }),
  );
  expect(answers.some((a) => a.ok)).toBe(true);
  expect(answers.some((a) => !a.ok && a.text.includes('not enough runway'))).toBe(false);
});

test('runway 20 never refuses a hold', () => {
  for (const hold of map.holds) {
    expect(holdRefusal(map, rwy20, rwy20.lengthFt * 0.3048, hold.id)).toBeNull();
  }
});

test('the usual route from D2 is accepted, and uses the advised hold', () => {
  const world = freshWorld();
  const dep = world.sim.add({
    callsign: 'BHA101',
    type: 'AT72',
    kind: 'departure',
    stand: 'D2',
    destination: 'Pokhara',
  });
  const session = new GroundSession({ mode: 'beginner', world, map, airport: VNKT });
  expect(world.command('BHA101', { type: 'clearance' })).toEqual({ ok: true });
  expect(world.command('BHA101', { type: 'startup' })).toEqual({ ok: true });
  const advised = session.advisedHold();
  const usual = usualRoute({
    callsign: dep.callsign,
    kind: 'departure',
    stand: dep.stand,
    advisedHold: advised,
    wayNames: (to) => world.sim.wayNames(dep.callsign, to),
  });
  expect(usual?.goal).toEqual({ kind: 'hold', id: advised });
  expect(world.command('BHA101', { type: 'taxi', to: usual!.goal!, via: usual!.via })).toEqual({
    ok: true,
  });
});

test('the usual route for an arrival is accepted, and uses its stand', () => {
  const world = freshWorld();
  const arr = world.sim.add({
    callsign: 'BHA102',
    type: 'AT72',
    kind: 'arrival',
    stand: 'D3',
    exit: 'B',
  });
  const usual = usualRoute({
    callsign: arr.callsign,
    kind: 'arrival',
    stand: arr.stand,
    advisedHold: 'L',
    wayNames: (to) => world.sim.wayNames(arr.callsign, to),
  });
  expect(usual?.goal).toEqual({ kind: 'stand', id: 'D3' });
  expect(world.command('BHA102', { type: 'taxi', to: usual!.goal!, via: usual!.via })).toEqual({
    ok: true,
  });
});

test('the session offers the refusal to the screen: departures only', () => {
  const world = freshWorld();
  world.sim.add({ callsign: 'BHA201', type: 'AT72', kind: 'departure', stand: 'D2', destination: 'Pokhara' });
  world.sim.add({ callsign: 'BHA202', type: 'AT72', kind: 'arrival', stand: 'D3', exit: 'B' });
  const session = new GroundSession({ mode: 'beginner', world, map, airport: VNKT });
  const bad = map.holds.find(
    (h) => h.kind === 'runway' && holdRefusal(map, rwy02, rwy02.lengthFt * 0.3048, h.id) !== null,
  )!;
  expect(session.holdRefusal('BHA201', bad.id)).toBe(
    holdRefusal(map, rwy02, rwy02.lengthFt * 0.3048, bad.id),
  );
  expect(session.holdRefusal('BHA202', bad.id)).toBeNull();
  expect(session.advisedHold()).toBe('L');
  const pro = new GroundSession({ mode: 'pro', world, map, airport: VNKT });
  expect(pro.advisedHold()).toBeNull();
});
