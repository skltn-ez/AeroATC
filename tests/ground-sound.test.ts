import { expect, test } from 'vitest';
import { groundPower, isProp, listener, panOf, propHz, spool } from '../src/sound/groundModel';
import { GroundSounds, type GroundPlayer } from '../src/sound/groundSounds';
import type { GroundSoundState } from '../src/sound/sounds';
import type { GroundAircraft } from '../src/core/ground/types';
import type { MapFrame } from '../src/render/groundmap';

const ac = (over: Partial<GroundAircraft> = {}): GroundAircraft => ({
  id: 1,
  callsign: 'RNA101',
  type: 'AT72',
  kind: 'arrival',
  phase: 'taxi',
  comms: 'ground',
  pos: { x: 0, z: 0 },
  headingDeg: 22,
  speedKt: 15,
  stand: '3',
  cleared: true,
  started: true,
  goal: null,
  via: [],
  ahead: [],
  holdShort: null,
  waiting: null,
  waitingFor: null,
  stoppedAt: null,
  ...over,
});

test('engine power follows what the aircraft is doing', () => {
  // parked and shut down: engines off, the APU runs
  expect(groundPower(ac({ phase: 'parked', started: false, speedKt: 0 }), 0)).toEqual({
    power: 0,
    reverse: false,
    apu: true,
    tug: false,
  });
  // parked with the engines running: idle
  expect(groundPower(ac({ phase: 'parked', speedKt: 0 }), 0).power).toBe(0.12);
  // a pushback has a tug
  expect(groundPower(ac({ phase: 'pushback', speedKt: 2 }), 2)).toMatchObject({ power: 0.12, tug: true });
  expect(groundPower(ac({ phase: 'tow', speedKt: 2 }), 2).tug).toBe(true);
  // taxiing: rolling, pulling away, and standing
  expect(groundPower(ac({ phase: 'taxi', speedKt: 15 }), 15).power).toBe(0.14);
  expect(groundPower(ac({ phase: 'taxi', speedKt: 4 }), 0).power).toBe(0.3);
  expect(groundPower(ac({ phase: 'taxi', speedKt: 0 }), 0).power).toBe(0.1);
  // off the runway, and the rollout with reverse thrust above 70 kt
  expect(groundPower(ac({ phase: 'vacating', speedKt: 20 }), 20).power).toBe(0.12);
  expect(groundPower(ac({ phase: 'rollout', speedKt: 100 }), 100)).toMatchObject({
    power: 0.6,
    reverse: true,
  });
  expect(groundPower(ac({ phase: 'rollout', speedKt: 40 }), 60)).toEqual({
    power: 0.1,
    reverse: false,
    apu: false,
    tug: false,
  });
  // lining up and the take-off roll
  expect(groundPower(ac({ phase: 'lineup', speedKt: 5 }), 5).power).toBe(0.16);
  expect(groundPower(ac({ phase: 'takeoff', speedKt: 120 }), 120).power).toBe(1);
});

test('engines answer slowly: up 0.12 a second (0.35 for a take-off), down 0.25', () => {
  expect(spool(0, 0.5, 1)).toBeCloseTo(0.12, 5);
  expect(spool(0, 1, 0.5)).toBeCloseTo(0.175, 5);
  expect(spool(1, 0, 1)).toBeCloseTo(0.75, 5);
  // never overshoots, and a closed system takes no time at all
  expect(spool(0.95, 1, 10)).toBe(1);
  expect(spool(1, 0, 0)).toBe(1);
  expect(spool(0.2, 0.3, 0)).toBe(0.2);
});

test('turboprops get a blade tone that climbs from taxi to full power', () => {
  expect(isProp('AT72')).toBe(true);
  expect(isProp('DH8D')).toBe(true);
  expect(isProp('DHC6')).toBe(true);
  expect(isProp('D228')).toBe(true);
  expect(isProp('A320')).toBe(false);
  expect(propHz('AT72', 0.12)).toBeCloseTo(100, 5);
  expect(propHz('AT72', 1)).toBeCloseTo(120, 5);
  expect(propHz('DH8D', 0.12)).toBeCloseTo(100, 5);
  // the Twin Otter and Dornier turn a little faster, at every power
  expect(propHz('DHC6', 0.12)).toBeGreaterThan(propHz('AT72', 0.12));
  expect(propHz('D228', 1)).toBeGreaterThan(propHz('AT72', 1));
  // between the two ends, never out of them
  expect(propHz('AT72', 0.5)).toBeGreaterThan(100);
  expect(propHz('AT72', 0.5)).toBeLessThan(120);
});

test('the listener hangs 60 m up when close and rises as the map is zoomed out', () => {
  const centre = { x: 100, z: 200 };
  expect(listener({ scale: 2 }, centre)).toEqual({ x: 100, y: 60, z: 200 });
  expect(listener({ scale: 6 }, centre).y).toBe(60);
  expect(listener({ scale: 1 }, centre).y).toBeCloseTo(120, 5);
  expect(listener({ scale: 0.5 }, centre).y).toBeCloseTo(240, 5);
  // capped, or a far view would be silent for ever
  expect(listener({ scale: 0.01 }, centre).y).toBe(1500);
});

test('aircraft left and right of the middle sound left and right, within 0.7', () => {
  expect(panOf(0, 800)).toBeCloseTo(-0.7, 5);
  expect(panOf(400, 800)).toBeCloseTo(0, 5);
  expect(panOf(800, 800)).toBeCloseTo(0.7, 5);
  expect(panOf(800, 0)).toBe(0);
  expect(panOf(-500, 800)).toBe(-0.7);
});

/** Stands in for the player: records what it was asked to play. */
function stub() {
  const states: GroundSoundState[] = [];
  const starts: number[] = [];
  let stops = 0;
  const player: GroundPlayer = {
    ground: (s) => void states.push(s),
    engineStart: (d) => void starts.push(d),
    stop: () => void stops++,
  };
  return { player, states, starts, stops: () => stops };
}

const frame = (scale: number): MapFrame => ({ w: 800, h: 600, scale, cx: 0, cy: 0 });
const at = (p: { x: number; z: number }) => ({ x: 400 + p.x, y: 300 + p.z });
const centre = { x: 0, z: 0 };

test('a start-up is heard once, when the engines first turn over', () => {
  const s = stub();
  const sounds = new GroundSounds(s.player);
  const off = [ac({ id: 7, phase: 'parked', started: false, speedKt: 0 })];
  sounds.update(off, frame(2), centre, at, 0.5, false);
  // first sight of a stopped aircraft says nothing
  expect(s.starts).toEqual([]);
  const on = [ac({ id: 7, phase: 'parked', started: true, speedKt: 0 })];
  sounds.update(on, frame(2), centre, at, 0.5, false);
  expect(s.starts).toHaveLength(1);
  sounds.update(on, frame(2), centre, at, 0.5, false);
  sounds.update(on, frame(2), centre, at, 0.5, false);
  expect(s.starts).toHaveLength(1);
});

test('an aircraft already running when the map opens is not a start-up', () => {
  const s = stub();
  const sounds = new GroundSounds(s.player);
  sounds.update([ac({ id: 3, phase: 'taxi' })], frame(2), centre, at, 0.5, false);
  sounds.update([ac({ id: 3, phase: 'taxi' })], frame(2), centre, at, 0.5, false);
  expect(s.starts).toEqual([]);
});

test('power spools up gradually instead of jumping to the target', () => {
  const s = stub();
  const sounds = new GroundSounds(s.player);
  // taxiing slowly to seed the power
  sounds.update([ac({ id: 5, phase: 'taxi', speedKt: 0 })], frame(2), centre, at, 0.5, false);
  expect(s.states.at(-1)!.emitters[0]!.power).toBe(0.1);
  // an immediate take-off: 0.35 a second, so 0.175 a frame
  const roll = [ac({ id: 5, phase: 'takeoff', speedKt: 60 })];
  const seen: number[] = [];
  for (let i = 0; i < 4; i++) {
    sounds.update(roll, frame(2), centre, at, 0.5, false);
    seen.push(s.states.at(-1)!.emitters[0]!.power);
  }
  expect(seen[0]).toBeCloseTo(0.275, 5);
  expect(seen[1]).toBeCloseTo(0.45, 5);
  // never past the target, and always climbing
  for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThan(seen[i - 1]!);
  expect(Math.max(...seen)).toBeLessThanOrEqual(1);
});

test('a shut-down aircraft makes no engine voice, only its APU', () => {
  const s = stub();
  const sounds = new GroundSounds(s.player);
  sounds.update(
    [ac({ id: 9, phase: 'parked', started: false, speedKt: 0, pos: { x: 10, z: 5 } })],
    frame(2),
    centre,
    at,
    0.5,
    false,
  );
  const state = s.states.at(-1)!;
  expect(state.emitters).toEqual([]);
  expect(state.apronM).not.toBeNull();
});

test('a pushback puts a tug in the state', () => {
  const s = stub();
  const sounds = new GroundSounds(s.player);
  sounds.update([ac({ id: 11, phase: 'pushback', speedKt: 2 })], frame(2), centre, at, 0.5, false);
  const state = s.states.at(-1)!;
  expect(state.tugM).not.toBeNull();
  expect(state.emitters).toHaveLength(1);
});

test('the map is quieter when zoomed out: the listener is further from every aircraft', () => {
  const s = stub();
  const sounds = new GroundSounds(s.player);
  const one = [ac({ id: 13, phase: 'taxi', speedKt: 15, pos: { x: 300, z: 300 } })];
  sounds.update(one, frame(2), centre, at, 0.5, false);
  const near = s.states.at(-1)!;
  sounds.update(one, frame(0.1), centre, at, 0.5, false);
  const far = s.states.at(-1)!;
  const dist = (st: GroundSoundState) =>
    Math.hypot(
      st.emitters[0]!.pos.x - st.listener.x,
      st.emitters[0]!.pos.y - st.listener.y,
      st.emitters[0]!.pos.z - st.listener.z,
    );
  expect(dist(far)).toBeGreaterThan(dist(near));
  // the aircraft itself has not moved
  expect(far.emitters[0]!.pos).toEqual(near.emitters[0]!.pos);
});

test('at most four voices, and aircraft across the screen are panned', () => {
  const s = stub();
  const sounds = new GroundSounds(s.player);
  const fleet = Array.from({ length: 8 }, (_, i) =>
    ac({ id: 20 + i, phase: 'taxi', speedKt: 15, pos: { x: i * 60 - 200, z: 0 } }),
  );
  sounds.update(fleet, frame(2), centre, at, 0.5, false);
  const state = s.states.at(-1)!;
  expect(state.emitters.length).toBeLessThanOrEqual(4);
  expect(state.emitters.every((e) => e.pan >= -0.7 && e.pan <= 0.7)).toBe(true);
  // the leftmost is heard on the left, at least one on the right
  expect(Math.min(...state.emitters.map((e) => e.pan))).toBeLessThan(0);
});

test('nothing is played after stop, and the state is forgotten', () => {
  const s = stub();
  const sounds = new GroundSounds(s.player);
  const running = [ac({ id: 17, phase: 'taxi', started: true })];
  sounds.update(running, frame(2), centre, at, 0.5, false);
  const before = s.states.length;
  sounds.stop();
  expect(s.stops()).toBe(1);
  // stopping plays no sound of its own
  expect(s.states.length).toBe(before);
  expect(s.starts).toEqual([]);
  // and the aircraft that was running is not announced as starting when the map opens again
  sounds.update(running, frame(2), centre, at, 0.5, false);
  expect(s.starts).toEqual([]);
});

test('paused: no new sounds are played from the power', () => {
  const s = stub();
  const sounds = new GroundSounds(s.player);
  sounds.update([ac({ id: 19, phase: 'taxi', speedKt: 15 })], frame(2), centre, at, 0.5, false);
  sounds.update([ac({ id: 19, phase: 'takeoff', speedKt: 100 })], frame(2), centre, at, 0.5, true);
  const state = s.states.at(-1)!;
  expect(state.paused).toBe(true);
  // the power holds where it was instead of spooling up
  expect(state.emitters[0]!.power).toBe(0.14);
});
