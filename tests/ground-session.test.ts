import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VNKT, GROUND_MAPS } from '../src/core';
import { taxiRoute } from '../src/core/ground/taxiRoute';
import type {
  GroundAircraft,
  GroundCommand,
  GroundEvent,
  GroundResult,
  GroundSimApi,
} from '../src/core/ground/types';
import { GroundSession } from '../src/game/groundSession';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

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
  refuse: ((callsign: string, cmd: GroundCommand) => GroundResult | null) | null = null;

  command(callsign: string, cmd: GroundCommand): GroundResult {
    this.commands.push({ callsign, cmd });
    const r = this.refuse?.(callsign, cmd);
    if (r) return r;
    return { ok: true };
  }

  step(): GroundEvent[] {
    this.time += 0.5;
    const ev = this.pendingEvents;
    this.pendingEvents = [];
    return ev;
  }

  pushEvent(e: GroundEvent) {
    this.pendingEvents.push(e);
  }
}

function makeSession(world: FakeWorld, opts: Partial<ConstructorParameters<typeof GroundSession>[0]> = {}) {
  return new GroundSession({
    mode: 'beginner',
    world,
    map: GROUND_MAPS.VNKT!,
    airport: VNKT,
    ...opts,
  });
}

function tick(session: GroundSession, n = 1) {
  // 1 sim tick = 0.5s = 500ms at speed 1; update() caps at 250ms real time.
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

describe('GroundSession', () => {
  it('a call becomes a pilot line and is repeated after 60 s when unanswered', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({
      id: 1,
      callsign: 'THY3HM',
      kind: 'departure',
      phase: 'parked',
      waiting: 'clearance',
    });
    world.aircraft = [pilot];
    world.pushEvent({ type: 'call', ac: pilot, what: 'clearance' });
    const s = makeSession(world);

    tick(s, 1);
    await drain(s);
    const calls1 = s.log.filter((e) => e.kind === 'pilot' && e.callsign === 'THY3HM');
    expect(calls1.length).toBe(1);
    expect(calls1[0]!.text.toLowerCase()).toContain('request clearance');

    // advance 59 seconds (118 ticks) - no repeat yet
    tick(s, 118);
    await drain(s, 500);
    const calls2 = s.log.filter((e) => e.kind === 'pilot' && e.callsign === 'THY3HM');
    expect(calls2.length).toBe(1);

    // cross 60s
    tick(s, 4);
    await drain(s);
    const calls3 = s.log.filter((e) => e.kind === 'pilot' && e.callsign === 'THY3HM');
    expect(calls3.length).toBe(2);
  });

  it('unanswered pilots leave room on the radio, also at 4x, and all get their turn', async () => {
    const world = new FakeWorld();
    const pilots = ['THY3HM', 'BHA960', 'IGO481', 'NYT538', 'SHA282', 'HIM101'].map((callsign, i) =>
      mkAc({ id: i + 1, callsign, kind: 'departure', phase: 'parked', waiting: 'clearance' }),
    );
    world.aircraft = pilots;
    for (const ac of pilots) world.pushEvent({ type: 'call', ac, what: 'clearance' });
    const s = makeSession(world, { mode: 'pro' });
    s.setSpeed(4);
    let free = 0;
    const steps = 4 * 240;
    for (let i = 0; i < steps; i++) {
      await vi.advanceTimersByTimeAsync(250);
      s.update(250);
      if (!s.radio.current) free++;
    }
    expect(free / steps).toBeGreaterThan(0.4);
    for (const ac of pilots)
      expect(
        s.log.filter((e) => e.kind === 'pilot' && e.callsign === ac.callsign).length,
        ac.callsign,
      ).toBeGreaterThanOrEqual(3);
  });

  it('typed text becomes the right command, a you entry with chips and a readback', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({
      id: 1,
      callsign: 'THY3HM',
      kind: 'arrival',
      phase: 'taxi',
      waiting: 'clearance',
      stand: 'D4',
      pos: { x: 200, z: 700 },
    });
    world.aircraft = [pilot];
    const s = makeSession(world);
    s.select('THY3HM');

    s.transmit('taxi to stand D4 via F', 'typed');
    await drain(s);

    const you = s.log.filter((e) => e.kind === 'you');
    expect(you.length).toBe(1);
    expect(you[0]!.callsign).toBe('THY3HM');
    expect(you[0]!.understood).toBe(true);
    expect(you[0]!.chips.length).toBeGreaterThan(0);
    expect(you[0]!.chips[0]).toContain('TAXI');

    expect(world.commands.length).toBe(1);
    expect(world.commands[0]!.callsign).toBe('THY3HM');
    expect(world.commands[0]!.cmd.type).toBe('taxi');
    if (world.commands[0]!.cmd.type === 'taxi') {
      expect(world.commands[0]!.cmd.to).toEqual({ kind: 'stand', id: 'D4' });
    }

    const pilotLines = s.log.filter((e) => e.kind === 'pilot');
    expect(pilotLines.some((e) => e.kind === 'pilot' && e.text.toLowerCase().includes('d4'))).toBe(true);
  });

  it('a refusal is spoken and stops the rest of the transmission', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({
      id: 1,
      callsign: 'THY3HM',
      kind: 'departure',
      phase: 'parked',
      waiting: 'clearance',
    });
    world.aircraft = [pilot];
    world.refuse = (_cs, cmd) =>
      cmd.type === 'startup' ? { ok: false, text: 'Unable, engines already running' } : null;
    const s = makeSession(world);
    s.select('THY3HM');

    // two commands in one transmission: startup then pushback
    s.transmit('startup approved and pushback approved facing south', 'typed');
    await drain(s);

    // startup refused, pushback must not be executed
    expect(world.commands.length).toBe(1);
    expect(world.commands[0]!.cmd.type).toBe('startup');

    const pilotLines = s.log.filter((e) => e.kind === 'pilot');
    expect(pilotLines.length).toBe(1);
    expect(pilotLines[0]!.text).toContain('Unable, engines already running');
    expect(pilotLines[0]!.text).toContain('THY3HM');
  });

  it('a refusal after an accepted command reads back what was done and the refusal once', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({
      id: 1,
      callsign: 'THY3HM',
      kind: 'departure',
      phase: 'parked',
      cleared: false,
      started: false,
      waiting: 'clearance',
    });
    world.aircraft = [pilot];
    world.refuse = (_cs, cmd) =>
      cmd.type === 'startup' ? { ok: false, text: 'Unable, engines already running' } : null;
    const s = makeSession(world);

    // clearance ok, startup refused, pushback must not run
    s.send('THY3HM', [{ type: 'clearance' }, { type: 'startup' }, { type: 'pushback', facing: 'south' }]);
    await drain(s);

    expect(world.commands.map((c) => c.cmd.type)).toEqual(['clearance', 'startup']);
    const pilotLines = s.log.filter((e) => e.kind === 'pilot');
    expect(pilotLines.length).toBe(1);
    // readback of accepted clearance + refusal + callsign once
    expect(pilotLines[0]!.text).toContain('Cleared to');
    expect(pilotLines[0]!.text).toContain('Unable, engines already running');
    expect(pilotLines[0]!.text).toContain('THY3HM');
    expect(pilotLines[0]!.text.match(/THY3HM/g)?.length).toBe(1);
  });

  it('sayAgain repeats the last thing the pilot said', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({
      id: 1,
      callsign: 'THY3HM',
      kind: 'departure',
      phase: 'parked',
      waiting: 'clearance',
    });
    world.aircraft = [pilot];
    // make pilot say something first
    world.pushEvent({ type: 'call', ac: pilot, what: 'startup' });
    const s = makeSession(world);
    tick(s, 1);
    await drain(s);
    const first = s.log.filter((e) => e.kind === 'pilot');
    expect(first.length).toBe(1);

    s.select('THY3HM');
    s.transmit('say again', 'typed');
    await drain(s);

    const pilotLines = s.log.filter((e) => e.kind === 'pilot');
    expect(pilotLines.length).toBe(2);
    expect(pilotLines[1]!.text.toLowerCase()).toContain('i say again');
  });

  it('unknown callsign gives a system line', () => {
    const world = new FakeWorld();
    world.aircraft = [mkAc({ id: 1, callsign: 'THY3HM' })];
    const s = makeSession(world);

    s.transmit('DLH999 taxi to stand D4', 'typed');
    const sys = s.log.filter((e) => e.kind === 'system');
    expect(sys.some((e) => e.text === 'Callsign not recognised.')).toBe(true);
    expect(world.commands.length).toBe(0);
  });

  it('ambiguous callsign gets station calling say again', async () => {
    const world = new FakeWorld();
    world.aircraft = [mkAc({ id: 1, callsign: 'NYT415' }), mkAc({ id: 2, callsign: 'NYT416' })];
    const s = makeSession(world);

    s.transmit('NYT41 taxi to stand D4', 'typed');
    await drain(s);
    const pilotLines = s.log.filter((e) => e.kind === 'pilot');
    expect(pilotLines.some((e) => e.text.toLowerCase().includes('say again'))).toBe(true);
    expect(world.commands.length).toBe(0);
  });

  it('send() logs canonical phrase without issues and executes', () => {
    const world = new FakeWorld();
    const pilot = mkAc({
      id: 1,
      callsign: 'THY3HM',
      kind: 'departure',
      phase: 'parked',
      waiting: 'clearance',
    });
    world.aircraft = [pilot];
    const s = makeSession(world);

    s.send('THY3HM', [{ type: 'startup' }]);
    const you = s.log.filter((e) => e.kind === 'you');
    expect(you.length).toBe(1);
    expect(you[0]!.issues).toEqual([]);
    expect(you[0]!.understood).toBe(true);
    expect(you[0]!.chips).toContain('START UP');
    expect(you[0]!.text.toLowerCase()).toContain('start up');
    expect(world.commands).toEqual([{ callsign: 'THY3HM', cmd: { type: 'startup' } }]);
  });

  it('stats and score for parked, takeoff, headOn, goAround, waiting time', () => {
    const world = new FakeWorld();
    const a = mkAc({ id: 1, callsign: 'A1', kind: 'arrival', waiting: 'clearance', comms: 'ground' });
    const b = mkAc({ id: 2, callsign: 'B1', kind: 'departure', waiting: 'clearance', comms: 'ground' });
    world.aircraft = [a, b];
    const s = makeSession(world, { mode: 'pro' });

    world.pushEvent({ type: 'parked', ac: a });
    world.pushEvent({ type: 'takeoff', ac: b });
    world.pushEvent({ type: 'headOn', a, b });
    world.pushEvent({ type: 'goAround', callsign: 'C1', because: 'the runway was still occupied by D1' });
    tick(s, 1);

    expect(s.stats.arrivals).toBe(1);
    expect(s.stats.departures).toBe(1);
    expect(s.stats.headOns).toBe(1);
    expect(s.stats.goArounds).toBe(1);

    // waiting time: 50 ticks = 25s. Beyond first 20s => 5s counted (10 ticks * 0.5s)
    // two aircraft waiting => 10s total
    tick(s, 50);
    expect(s.stats.waitedS).toBeCloseTo(10, 1);

    // score: 100 + 100 - 150 - 0 - 200 - 10*0.5 = -155 (plus phrase bonus 0)
    expect(s.score).toBe(-155);
  });

  it('head-on warning in beginner mode and none in pro', () => {
    const map = GROUND_MAPS.VNKT!;
    // The other aircraft comes the other way along the very route this one will get.
    // It starts somewhere on F, facing the 02 end.
    const goal = { to: { kind: 'hold' as const, id: 'L' }, via: [] };
    let startPos = { x: 0, z: 0 };
    let routePts: { x: number; z: number }[] = [];
    const headingDeg = 202;
    map.graph.nodes.forEach((n, i) => {
      if (routePts.length || !map.graph.adj[i]!.some((e) => e.ref === 'F')) return;
      const plan = taxiRoute(map, { pos: n, headingDeg }, goal, VNKT.runways);
      if (!plan.ok || plan.points.length < 5) return;
      startPos = { x: n.x, z: n.z };
      routePts = plan.points;
    });
    expect(routePts.length).toBeGreaterThan(0);

    const a = mkAc({
      id: 1,
      callsign: 'THY3HM',
      kind: 'departure',
      phase: 'taxi',
      waiting: 'clearance',
      pos: { x: startPos.x, z: startPos.z },
      headingDeg,
      ahead: [],
      stand: 'D4',
    });
    const b = mkAc({
      id: 2,
      callsign: 'CCA201',
      kind: 'arrival',
      phase: 'taxi',
      waiting: 'traffic',
      pos: { x: routePts[routePts.length - 1]!.x, z: routePts[routePts.length - 1]!.z },
      headingDeg: (headingDeg + 180) % 360,
      ahead: [...routePts].reverse(), // coming the other way
      stand: 'D5',
    });

    const world = new FakeWorld();
    world.aircraft = [a, b];
    const sb = makeSession(world, { mode: 'beginner' });
    sb.send('THY3HM', [{ type: 'taxi', to: { kind: 'hold', id: 'L' }, via: [] }]);
    const warns = sb.log.filter((e) => e.kind === 'system' && e.tone === 'warn');
    expect(warns.some((e) => e.kind === 'system' && e.text.includes('coming the other way'))).toBe(true);
    // command still executed
    expect(world.commands.some((c) => c.cmd.type === 'taxi')).toBe(true);

    // Pro mode: no warning
    const world2 = new FakeWorld();
    world2.aircraft = [mkAc({ ...a, ahead: [] }), mkAc({ ...b, ahead: [...routePts].reverse() })];
    const sp = makeSession(world2, { mode: 'pro' });
    sp.send('THY3HM', [{ type: 'taxi', to: { kind: 'hold', id: 'L' }, via: [] }]);
    const warns2 = sp.log.filter((e) => e.kind === 'system' && e.tone === 'warn');
    expect(warns2.length).toBe(0);
  });

  it('same pair head-on within 3 minutes counted once but warned again', () => {
    const world = new FakeWorld();
    const a = mkAc({
      id: 1,
      callsign: 'A1',
      kind: 'departure',
      phase: 'taxi',
      waiting: 'clearance',
      comms: 'ground',
    });
    const b = mkAc({
      id: 2,
      callsign: 'B1',
      kind: 'arrival',
      phase: 'taxi',
      waiting: 'clearance',
      comms: 'ground',
    });
    world.aircraft = [a, b];
    const s = makeSession(world);

    world.pushEvent({ type: 'headOn', a, b });
    tick(s, 1);
    expect(s.stats.headOns).toBe(1);
    const warns1 = s.log.filter((e) => e.kind === 'system' && e.text.includes('nose to nose'));
    expect(warns1.length).toBe(1);

    // same pair again within 3 minutes
    tick(s, 120);
    world.pushEvent({ type: 'headOn', a, b });
    tick(s, 1);
    expect(s.stats.headOns).toBe(1);
    const warns2 = s.log.filter((e) => e.kind === 'system' && e.text.includes('nose to nose'));
    expect(warns2.length).toBe(2);

    // after 3 minutes, counted again
    tick(s, 400);
    world.pushEvent({ type: 'headOn', a, b });
    tick(s, 1);
    expect(s.stats.headOns).toBe(2);
  });

  it('pause and speed', () => {
    const world = new FakeWorld();
    world.aircraft = [mkAc({ id: 1, callsign: 'THY3HM' })];
    const s = makeSession(world);

    s.setPaused(true);
    s.update(1000);
    expect(world.time).toBe(0);

    s.setPaused(false);
    s.setSpeed(4);
    // update() caps at 250ms real time: 250ms * 4 / 1000 = 1s = 2 ticks per call
    s.update(250);
    s.update(250);
    expect(world.time).toBe(2);
  });

  it('finished after durationMin', () => {
    const world = new FakeWorld();
    world.aircraft = [];
    const s = makeSession(world, { durationMin: 0.01 }); // 0.6 seconds
    expect(s.finished).toBe(false);
    tick(s, 5); // 2.5s sim time
    expect(s.finished).toBe(true);
  });

  it('heard is set from partial transcript', () => {
    const world = new FakeWorld();
    world.aircraft = [mkAc({ id: 1, callsign: 'THY3HM' })];
    const s = makeSession(world);

    s.partial('THY3HM taxi');
    expect(s.heard).toBe('THY3HM');

    s.partial(null);
    expect(s.heard).toBe(null);
  });

  it('radio blocking is on in pro mode only', () => {
    const pro = makeSession(new FakeWorld(), { mode: 'pro' });
    const beg = makeSession(new FakeWorld(), { mode: 'beginner' });
    expect(pro.radio.blocking).toBe(true);
    expect(beg.radio.blocking).toBe(false);
  });

  it('a callsign alone does not cancel the reminder for an unanswered call', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({
      id: 1,
      callsign: 'THY3HM',
      kind: 'departure',
      phase: 'parked',
      waiting: 'clearance',
    });
    world.aircraft = [pilot];
    world.pushEvent({ type: 'call', ac: pilot, what: 'clearance' });
    const s = makeSession(world);
    tick(s, 1);
    await drain(s);
    s.transmit('THY3HM', 'typed');
    await drain(s);
    const calls = () => s.log.filter((e) => e.kind === 'pilot' && /request clearance/i.test(e.text)).length;
    expect(calls()).toBe(1);
    tick(s, 130);
    await drain(s);
    expect(calls()).toBe(2);
  });

  it('say again does not cancel the reminder for an unanswered call', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({
      id: 1,
      callsign: 'THY3HM',
      kind: 'departure',
      phase: 'parked',
      waiting: 'clearance',
    });
    world.aircraft = [pilot];
    world.pushEvent({ type: 'call', ac: pilot, what: 'clearance' });
    const s = makeSession(world);
    tick(s, 1);
    await drain(s);
    expect(s.log.filter((e) => e.kind === 'pilot' && e.callsign === 'THY3HM').length).toBe(1);

    s.select('THY3HM');
    s.transmit('say again', 'typed');
    await drain(s);

    // After 60s the reminder should still come (say again did not answer it).
    tick(s, 130);
    await drain(s);
    const calls = s.log.filter((e) => e.kind === 'pilot' && e.callsign === 'THY3HM');
    // initial + "I say again" + reminder
    expect(calls.length).toBeGreaterThanOrEqual(3);
  });

  it('negative-only is answered with say again and keeps the call pending', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({
      id: 1,
      callsign: 'THY3HM',
      kind: 'departure',
      phase: 'parked',
      waiting: 'clearance',
    });
    world.aircraft = [pilot];
    world.pushEvent({ type: 'call', ac: pilot, what: 'clearance' });
    const s = makeSession(world);
    tick(s, 1);
    await drain(s);
    expect(s.log.filter((e) => e.kind === 'pilot' && e.callsign === 'THY3HM').length).toBe(1);

    s.select('THY3HM');
    s.transmit('THY3HM negative', 'typed');
    await drain(s);

    const pilotLines = s.log.filter((e) => e.kind === 'pilot' && e.callsign === 'THY3HM');
    // initial call + say again reply
    expect(pilotLines.length).toBe(2);
    expect(pilotLines[1]!.text.toLowerCase()).toContain('say again');
    expect(pilotLines[1]!.text).toContain('THY3HM');

    // reminder still comes after 60s
    tick(s, 130);
    await drain(s);
    const after = s.log.filter((e) => e.kind === 'pilot' && e.callsign === 'THY3HM');
    expect(after.length).toBeGreaterThanOrEqual(3);
  });

  it('hold short with taxi in one transmission applies taxi and keeps the hold', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({
      id: 1,
      callsign: 'THY3HM',
      kind: 'arrival',
      phase: 'taxi',
      waiting: 'clearance',
      stand: 'D4',
      pos: { x: 200, z: 700 },
    });
    world.aircraft = [pilot];
    const s = makeSession(world);
    s.select('THY3HM');

    s.transmit('hold short of P2 taxi to holding point L via F P', 'typed');
    await drain(s);

    const taxi = world.commands.find((c) => c.cmd.type === 'taxi');
    expect(taxi).toBeTruthy();
    if (taxi && taxi.cmd.type === 'taxi') {
      expect(taxi.cmd.to).toEqual({ kind: 'hold', id: 'L' });
      expect(taxi.cmd.holdShort).toBe('P2');
    }
  });

  it('runway hold waiting does not count after contact tower', () => {
    const world = new FakeWorld();
    const a = mkAc({ id: 1, callsign: 'A1', kind: 'departure', waiting: 'runwayHold', comms: 'ground' });
    world.aircraft = [a];
    const s = makeSession(world, { mode: 'pro' });
    tick(s, 50); // 25s
    const before = s.stats.waitedS;
    expect(before).toBeGreaterThan(0);
    a.comms = 'tower';
    const mid = s.stats.waitedS;
    tick(s, 50);
    expect(s.stats.waitedS).toBe(mid);
  });

  it('unknown callsign does not change the phraseology score', () => {
    const world = new FakeWorld();
    world.aircraft = [mkAc({ id: 1, callsign: 'THY3HM' })];
    const s = makeSession(world);
    s.transmit('DLH999 taxi to stand D4', 'typed');
    expect(s.stats.phraseCount).toBe(0);
    expect(s.stats.phraseSum).toBe(0);
  });

  it('holding call at an intermediate hold says holding short of', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({ id: 1, callsign: 'THY3HM', kind: 'arrival', phase: 'taxi', waiting: 'clearance' });
    pilot.goal = { kind: 'hold', id: 'P2' };
    world.aircraft = [pilot];
    world.pushEvent({ type: 'call', ac: pilot, what: 'holding' });
    const s = makeSession(world);
    tick(s, 1);
    await drain(s);
    const calls = s.log.filter((e) => e.kind === 'pilot');
    expect(calls.length).toBe(1);
    expect(calls[0]!.text.toLowerCase()).toContain('holding short of');
    expect(calls[0]!.text).toContain('Papa 2');
  });
});
