import { expect, test } from 'vitest';
import {
  GROUND_MAPS,
  VNKT,
  alongRunway,
  exitPath,
  lineUpPath,
  pushbackPath,
  runwayExits,
  type P2,
  type Runway,
} from '../src/core';

const map = GROUND_MAPS.VNKT!;
const runway = VNKT.runways.find((r) => r.id === '02')!;

const dist = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.z - b.z);
const sub = (a: P2, b: P2): P2 => ({ x: a.x - b.x, z: a.z - b.z });
const unit = (v: P2): P2 => {
  const l = Math.hypot(v.x, v.z) || 1;
  return { x: v.x / l, z: v.z / l };
};
const dot = (a: P2, b: P2) => a.x * b.x + a.z * b.z;

function runwayDir(r: Runway): P2 {
  const h = (r.heading * Math.PI) / 180;
  return { x: Math.sin(h), z: -Math.cos(h) };
}

function angleDeg(a: P2, b: P2) {
  const d = Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b)))));
  return (d * 180) / Math.PI;
}

function expectPath(path: P2[] | null, what: string) {
  expect(path, what).not.toBeNull();
  const p = path!;
  expect(p.length, `${what} points`).toBeGreaterThanOrEqual(2);
  for (let i = 1; i < p.length; i++) {
    const d = dist(p[i - 1]!, p[i]!);
    expect(d, `${what} leg ${i}`).toBeGreaterThanOrEqual(1 - 1e-6);
    expect(d, `${what} leg ${i}`).toBeLessThanOrEqual(40 + 1e-6);
  }
  for (let i = 1; i < p.length - 1; i++) {
    const turn = angleDeg(sub(p[i]!, p[i - 1]!), sub(p[i + 1]!, p[i]!));
    expect(turn, `${what} bend ${i}`).toBeLessThanOrEqual(35 + 1e-6);
  }
}

function runwayDistance(r: Runway, p: P2) {
  const f = alongRunway(r, p);
  const len = r.lengthFt * 0.3048;
  const s = Math.max(0, Math.min(len, f.along));
  return Math.hypot(f.along - s, f.across);
}

const holdMid = (id: string) => {
  const h = map.holds.find((x) => x.id === id)!;
  return { x: (h.a.x + h.b.x) / 2, z: (h.a.z + h.b.z) / 2 };
};

test('alongRunway: metres from the threshold, positive across to the right', () => {
  const f = runwayDir(runway);
  const right = {
    x: Math.cos((runway.heading * Math.PI) / 180),
    z: Math.sin((runway.heading * Math.PI) / 180),
  };
  const thr = { x: runway.pos.x * 1852, z: -runway.pos.y * 1852 };
  const p = {
    x: thr.x + f.x * 100 + right.x * 20,
    z: thr.z + f.z * 100 + right.z * 20,
  };
  const r = alongRunway(runway, p);
  expect(r.along).toBeCloseTo(100, 6);
  expect(r.across).toBeCloseTo(20, 6);
  expect(alongRunway(runway, thr).along).toBeCloseTo(0, 6);
});

test('pushback: every stand in play has a way for at least one facing', () => {
  const stands = map.stands.filter((s) => s.pushback && !s.unused);
  expect(stands.length).toBeGreaterThan(20);
  for (const s of stands) {
    const north = pushbackPath(map, s, 'north', 64);
    const south = pushbackPath(map, s, 'south', 64);
    expect(north ?? south, `stand ${s.id}`).not.toBeNull();
  }
});

test('pushback: international bays 3 to 9 work both ways, start at the tail and stay off the runway', () => {
  const dir = runwayDir(runway);
  for (let id = 3; id <= 9; id++) {
    const stand = map.stands.find((s) => s.id === String(id))!;
    for (const facing of ['north', 'south'] as const) {
      const got = pushbackPath(map, stand, facing, 64);
      expectPath(got?.path ?? null, `stand ${id} ${facing}`);
      const path = got!.path;
      expect(got!.ref, `stand ${id} ${facing} ref`).toBe('F');
      expect(dist(path[0]!, stand.stop), `stand ${id} ${facing} tail`).toBeCloseTo(64, 0);
      const last = unit(sub(path[path.length - 1]!, path[path.length - 2]!));
      // facing south: the tail goes north (more towards the 20 end); facing north: the other way.
      expect(dot(last, dir) * (facing === 'south' ? 1 : -1), `stand ${id} ${facing} heading`).toBeGreaterThan(
        0.5,
      );
      for (const p of path)
        expect(runwayDistance(runway, p), `stand ${id} ${facing} runway`).toBeGreaterThan(40);
    }
  }
});

test('line up: K, L and E start at the hold and end on the centreline 60 m on', () => {
  const dir = runwayDir(runway);
  for (const id of ['K', 'L', 'E']) {
    const path = lineUpPath(map, runway, id);
    expectPath(path, `line up ${id}`);
    expect(dist(path![0]!, holdMid(id)), `line up ${id} start`).toBeLessThan(10);
    const end = path![path!.length - 1]!;
    expect(Math.abs(alongRunway(runway, end).across), `line up ${id} on centreline`).toBeLessThan(3);
    const leg = unit(sub(end, path![path!.length - 2]!));
    expect(angleDeg(leg, dir), `line up ${id} aligned`).toBeLessThan(3);
  }
});

test('vacate: D, C and B leave the centreline and end at the hold', () => {
  for (const id of ['D', 'C', 'B']) {
    const path = exitPath(map, runway, id);
    expectPath(path, `exit ${id}`);
    expect(Math.abs(alongRunway(runway, path![0]!).across), `exit ${id} start`).toBeLessThan(3);
    expect(dist(path![path!.length - 1]!, holdMid(id)), `exit ${id} hold`).toBeLessThan(10);
  }
});

test('runway exits are in runway order and holds are not confused with intermediate holds', () => {
  const exits = runwayExits(map, runway);
  expect(exits.map((e) => e.id)).toEqual(['K', 'E', 'D', 'C', 'B', 'U', 'T', 'S']);
  for (let i = 1; i < exits.length; i++) expect(exits[i]!.along).toBeGreaterThan(exits[i - 1]!.along);
  expect(lineUpPath(map, runway, 'P1')).toBeNull();
  expect(exitPath(map, runway, 'P1')).toBeNull();
});
