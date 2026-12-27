import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VNKT, GROUND_MAPS } from '../src/core';
import type {
  GroundAircraft,
  GroundCommand,
  GroundEvent,
  GroundResult,
  GroundSimApi,
} from '../src/core/ground/types';
import { corruptGroundReadback } from '../src/phraseology/groundReadbackError';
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
}

function makeSession(world: FakeWorld, opts: Partial<ConstructorParameters<typeof GroundSession>[0]> = {}) {
  return new GroundSession({
    mode: 'pro',
    world,
    map: GROUND_MAPS.VNKT!,
    airport: VNKT,
    readbackErrorRate: 1,
    seed: 42,
    ...opts,
  });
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

describe('corruptGroundReadback', () => {
  const choices = {
    holds: ['L', 'E', 'D', 'C', 'B', 'P1', 'P2'],
    stands: ['D1', 'D2', 'D3', 'D4'],
    taxiways: ['F', 'P', 'H', 'K'],
    callsigns: ['THY3HM', 'CCA201', 'AIC101'],
  };

  it('returns null when there is nothing to corrupt', () => {
    expect(corruptGroundReadback([{ type: 'startup' }], choices, () => 0)).toBeNull();
    expect(corruptGroundReadback([{ type: 'clearance' }], choices, () => 0)).toBeNull();
    expect(corruptGroundReadback([{ type: 'pushback', facing: 'south' }], choices, () => 0)).toBeNull();
    expect(corruptGroundReadback([{ type: 'holdPosition' }], choices, () => 0)).toBeNull();
    expect(corruptGroundReadback([{ type: 'continueTaxi' }], choices, () => 0)).toBeNull();
    expect(corruptGroundReadback([{ type: 'contactTower' }], choices, () => 0)).toBeNull();
  });

  it('corrupts a taxi goal to another goal of the same kind', () => {
    const cmd: GroundCommand = { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: [] };
    const out = corruptGroundReadback([cmd], choices, () => 0);
    expect(out).not.toBeNull();
    const wrong = out!.commands[0]!;
    expect(wrong.type).toBe('taxi');
    if (wrong.type === 'taxi') {
      // either goal changed or something else changed, but must not be same value
      expect(JSON.stringify(wrong)).not.toBe(JSON.stringify(cmd));
      if (wrong.to.id !== 'L') {
        expect(wrong.to.kind).toBe('hold');
        expect(choices.holds).toContain(wrong.to.id);
      }
    }
  });

  it('never returns the same value', () => {
    // run many times with different rand values
    const cmd: GroundCommand = { type: 'taxi', to: { kind: 'stand', id: 'D4' }, via: ['F', 'P'] };
    for (let i = 0; i < 20; i++) {
      const r = i / 20;
      const out = corruptGroundReadback([cmd], choices, () => r);
      expect(out).not.toBeNull();
      expect(JSON.stringify(out!.commands)).not.toBe(JSON.stringify([cmd]));
    }
  });

  it('can corrupt a via taxiway', () => {
    const cmd: GroundCommand = { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'] };
    // force picking via candidate: rand returns value that lands on via options
    let found = false;
    for (let i = 0; i < 20; i++) {
      const r = i / 20;
      const out = corruptGroundReadback([cmd], { ...choices, stands: [], holds: ['L'] }, () => r);
      if (!out) continue;
      const wrong = out.commands[0]!;
      if (wrong.type === 'taxi' && JSON.stringify(wrong.via) !== JSON.stringify(cmd.via)) {
        found = true;
        expect(wrong.via.length).toBe(2);
        expect(wrong.to).toEqual(cmd.to);
        // one element changed to a different taxiway
        const diffs = wrong.via.filter((v, idx) => v !== cmd.via[idx]);
        expect(diffs.length).toBe(1);
        expect(choices.taxiways).toContain(diffs[0]);
        expect(cmd.via).not.toContain(diffs[0]);
        expect(out.detail).toContain('read back via');
      }
    }
    expect(found).toBe(true);
  });

  it('can corrupt holdShort', () => {
    const cmd: GroundCommand = { type: 'holdShort', of: 'P2' };
    const out = corruptGroundReadback([cmd], choices, () => 0);
    expect(out).not.toBeNull();
    const wrong = out!.commands[0]!;
    expect(wrong.type).toBe('holdShort');
    if (wrong.type === 'holdShort') {
      expect(wrong.of).not.toBe('P2');
      expect(out!.detail).toContain('hold short of P2');
    }
  });

  it('can corrupt a taxi holdShort', () => {
    const cmd: GroundCommand = { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F'], holdShort: 'P2' };
    let found = false;
    for (let i = 0; i < 30; i++) {
      const r = i / 30;
      const out = corruptGroundReadback([cmd], choices, () => r);
      if (!out) continue;
      const wrong = out.commands[0]!;
      if (wrong.type === 'taxi' && wrong.holdShort && wrong.holdShort !== 'P2') {
        found = true;
        expect(wrong.to).toEqual(cmd.to);
        expect(out.detail).toContain('hold short of P2');
        break;
      }
    }
    expect(found).toBe(true);
  });

  it('can corrupt giveWay to another callsign', () => {
    const cmd: GroundCommand = { type: 'giveWay', to: 'CCA201' };
    const out = corruptGroundReadback([cmd], choices, () => 0);
    expect(out).not.toBeNull();
    const wrong = out!.commands[0]!;
    expect(wrong.type).toBe('giveWay');
    if (wrong.type === 'giveWay') {
      expect(wrong.to).not.toBe('CCA201');
      expect(choices.callsigns).toContain(wrong.to);
      expect(out!.detail).toContain('give way to CCA201');
    }
  });

  it('returns null for giveWay when there is no other callsign', () => {
    const cmd: GroundCommand = { type: 'giveWay', to: 'CCA201' };
    const out = corruptGroundReadback([cmd], { ...choices, callsigns: ['CCA201'] }, () => 0);
    expect(out).toBeNull();
  });
});

describe('GroundSession readback errors', () => {
  it('corrupts a readback in pro and the right clearance is still flown', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({
      id: 1,
      callsign: 'THY3HM',
      kind: 'departure',
      phase: 'taxi',
      waiting: 'clearance',
      stand: 'D4',
    });
    world.aircraft = [pilot];
    const s = makeSession(world, { mode: 'pro', readbackErrorRate: 1, seed: 42 });

    s.transmit('THY3HM taxi to holding point L via F P', 'typed');
    await drain(s);

    // The sim got the correct command.
    const taxis = world.commands.filter((c) => c.cmd.type === 'taxi');
    expect(taxis.length).toBe(1);
    const cmd = taxis[0]!.cmd;
    if (cmd.type === 'taxi') {
      expect(cmd.to).toEqual({ kind: 'hold', id: 'L' });
      expect(cmd.via).toEqual(['F', 'P']);
    }

    expect(s.stats.readbackErrors).toBe(1);
    expect(s.stats.readbackCaught).toBe(0);
    // pilot read something back
    const pilotLines = s.log.filter((e) => e.kind === 'pilot');
    expect(pilotLines.length).toBeGreaterThan(0);
  });

  it('is caught by repeating the instruction', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({ id: 1, callsign: 'THY3HM', kind: 'departure', phase: 'taxi', waiting: 'clearance' });
    world.aircraft = [pilot];
    const s = makeSession(world, { mode: 'pro', readbackErrorRate: 1, seed: 42 });

    s.transmit('THY3HM taxi to holding point L via F P', 'typed');
    await drain(s);
    expect(s.stats.readbackErrors).toBe(1);

    const commandsBefore = world.commands.length;
    s.transmit('THY3HM taxi to holding point L via F P', 'typed');
    await drain(s);

    expect(s.stats.readbackCaught).toBe(1);
    expect(s.readbackMisses).toHaveLength(0);
    // no extra command applied to sim
    expect(world.commands.length).toBe(commandsBefore);
    const sys = s.log.filter((e) => e.kind === 'system' && e.text === 'Readback error caught.');
    expect(sys.length).toBe(1);
    expect(sys[0]!.kind === 'system' && sys[0]!.tone).toBe('good');
  });

  it('is caught by negative', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({ id: 1, callsign: 'THY3HM', kind: 'departure', phase: 'taxi', waiting: 'clearance' });
    world.aircraft = [pilot];
    const s = makeSession(world, { mode: 'pro', readbackErrorRate: 1, seed: 42 });

    s.transmit('THY3HM taxi to holding point L via F P', 'typed');
    await drain(s);
    expect(s.stats.readbackErrors).toBe(1);

    const commandsBefore = world.commands.length;
    s.transmit('THY3HM negative', 'typed');
    await drain(s);

    expect(s.stats.readbackCaught).toBe(1);
    expect(s.readbackMisses).toHaveLength(0);
    expect(world.commands.length).toBe(commandsBefore);
    expect(s.log.some((e) => e.kind === 'system' && e.text === 'Readback error caught.')).toBe(true);
  });

  const opened = async () => {
    const world = new FakeWorld();
    world.aircraft = [
      mkAc({ id: 1, callsign: 'THY3HM', kind: 'departure', phase: 'taxi', waiting: 'clearance' }),
    ];
    const s = makeSession(world, { mode: 'pro', readbackErrorRate: 1, seed: 42 });
    s.transmit('THY3HM taxi to holding point L via F P', 'typed');
    await drain(s);
    expect(s.stats.readbackErrors).toBe(1);
    expect(s.stats.readbackMissed).toBe(0); // an open error must not show in the score
    return { world, s };
  };

  it('repeating only the hold short part of a taxi clearance catches it', async () => {
    const world = new FakeWorld();
    world.aircraft = [
      mkAc({ id: 1, callsign: 'THY3HM', kind: 'departure', phase: 'taxi', waiting: 'clearance' }),
    ];
    const s = makeSession(world, { mode: 'pro', readbackErrorRate: 1, seed: 42 });
    s.transmit('THY3HM taxi to holding point L via F P hold short of B', 'typed');
    await drain(s);
    expect(s.stats.readbackErrors).toBe(1);
    const before = world.commands.length;
    s.transmit('THY3HM hold short of B', 'typed');
    await drain(s);
    expect(s.stats.readbackCaught).toBe(1);
    expect(world.commands.length).toBe(before);
  });

  it('"negative, hold position" catches it and still stops the aircraft', async () => {
    const { world, s } = await opened();
    s.transmit('THY3HM negative hold position', 'typed');
    await drain(s);
    expect(s.stats.readbackCaught).toBe(1);
    expect(JSON.stringify(world.commands.at(-1))).toContain('holdPosition');
  });

  it('does not count when a new clearance replaces it, or the session ends', async () => {
    const { s } = await opened();
    s.transmit('THY3HM taxi to holding point K via F P', 'typed');
    await drain(s);
    expect(s.stats.readbackErrors).toBe(1); // the first is gone, the new clearance was read back wrong too
    s.finish();
    expect(s.stats.readbackErrors).toBe(0);
    expect(s.readbackMisses).toHaveLength(0);
  });

  it('is missed after 25 s', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({ id: 1, callsign: 'THY3HM', kind: 'departure', phase: 'taxi', waiting: 'clearance' });
    world.aircraft = [pilot];
    const s = makeSession(world, { mode: 'pro', readbackErrorRate: 1, seed: 42 });

    s.transmit('THY3HM taxi to holding point L via F P', 'typed');
    await drain(s);
    expect(s.stats.readbackErrors).toBe(1);
    expect(s.readbackMisses).toHaveLength(0);

    // advance past 25 s from end of readback
    tick(s, 60);
    await drain(s, 500);

    expect(s.stats.readbackCaught).toBe(0);
    expect(s.readbackMisses).toHaveLength(1);
    expect(s.readbackMisses[0]!.callsign).toBe('THY3HM');
    expect(s.readbackMisses[0]!.detail).toContain('read back');
    // no live system line about the miss
    expect(s.log.some((e) => e.kind === 'system' && e.text.toLowerCase().includes('missed'))).toBe(false);
  });

  it('never happens in Beginner', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({ id: 1, callsign: 'THY3HM', kind: 'departure', phase: 'taxi', waiting: 'clearance' });
    world.aircraft = [pilot];
    const s = makeSession(world, { mode: 'beginner', readbackErrorRate: 1, seed: 42 });

    s.transmit('THY3HM taxi to holding point L via F P', 'typed');
    await drain(s);

    expect(s.stats.readbackErrors).toBe(0);
    expect(s.readbackMisses).toHaveLength(0);
  });

  it('never opens a second error on the same aircraft', async () => {
    const world = new FakeWorld();
    const pilot = mkAc({ id: 1, callsign: 'THY3HM', kind: 'departure', phase: 'taxi', waiting: 'clearance' });
    world.aircraft = [pilot];
    const s = makeSession(world, { mode: 'pro', readbackErrorRate: 1, seed: 42 });

    s.transmit('THY3HM taxi to holding point L via F P', 'typed');
    await drain(s);
    expect(s.stats.readbackErrors).toBe(1);

    // second corruptible instruction while first is still open
    s.transmit('THY3HM hold short of P2', 'typed');
    await drain(s);

    expect(s.stats.readbackErrors).toBe(1);
  });
});
