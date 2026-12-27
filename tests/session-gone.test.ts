import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { scenarioById } from '../src/game/scenarios';
import { Session } from '../src/game/session';
import { DEFAULT_SETTINGS } from '../src/game/settings';
import type { SimEvent } from '../src/core';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Advance wall clock and sim together until the frequency is quiet. */
async function settle(s: Session, ms = 15000) {
  for (let t = 0; t < ms; t += 100) {
    await vi.advanceTimersByTimeAsync(100);
    s.update(100);
  }
}

/** Lesson 5's Pro setup without the lesson (lessons switch readback errors off). */
const pro = (settings = DEFAULT_SETTINGS) =>
  new Session({ ...scenarioById('tut-handoff'), lesson: undefined }, settings);

test('paused blocks a queued readback and command until unpaused; in-air transmission still ends', async () => {
  const s = pro();
  s.transmit('KLM1426, turn left heading 180', 'typed');
  s.setPaused(true);
  await settle(s, 5000);

  // The pilot readback never started and the instruction was not flown.
  expect(s.sim.byCallsign('KLM1426')!.tgtHdg).not.toBe(180);
  expect(s.log.some((e) => e.kind === 'pilot')).toBe(false);

  s.setPaused(false);
  await settle(s);
  expect(s.sim.byCallsign('KLM1426')!.tgtHdg).toBe(180);
  expect(s.log.some((e) => e.kind === 'pilot' && e.text === 'Left heading 180, KLM1426')).toBe(true);

  // A transmission already on the air when pausing still ends.
  const s2 = pro();
  s2.transmit('KLM1426, turn right heading 240', 'typed');
  for (let i = 0; i < 50 && !s2.radio.current; i++) {
    await vi.advanceTimersByTimeAsync(100);
    s2.update(100);
  }
  expect(s2.radio.current?.from).toBe('KLM1426');
  s2.setPaused(true);
  await settle(s2, 5000);
  expect(s2.radio.current).toBeNull();
  expect(s2.log.some((e) => e.kind === 'pilot' && /heading 240/i.test(e.text))).toBe(true);
});

test('a pending readback error is dropped when the aircraft is gone (removed/leftAirspace/vacated)', async () => {
  const kinds = ['removed', 'leftAirspace', 'vacated'] as const;

  for (const kind of kinds) {
    const s = pro({ ...DEFAULT_SETTINGS, readbackErrorRate: 1 });
    s.transmit('KLM1426, descend altitude 3000, QNH 1013', 'typed');
    await settle(s);
    const entry = s.log.find((e) => e.kind === 'pilot');
    expect(entry).toMatchObject({ rb: 'hidden' });
    expect(s.stats.readbackErrors).toBe(1);

    const ac = s.sim.byCallsign('KLM1426')!;
    const onEvent = (e: SimEvent) => (s as unknown as { onEvent(e: SimEvent): void }).onEvent(e);
    if (kind === 'leftAirspace') onEvent({ type: 'leftAirspace', ac, handedOff: false });
    else if (kind === 'removed') onEvent({ type: 'removed', ac });
    else onEvent({ type: 'vacated', ac });

    expect(s.stats.readbackErrors).toBe(0);
    expect(entry).toMatchObject({ rb: undefined });
    await settle(s, 60000);
    expect(entry).toMatchObject({ rb: undefined });
    expect(s.stats.readbackErrors).toBe(0);
  }
});

test('a readback error still counts as missed when the aircraft stays', async () => {
  const s = pro({ ...DEFAULT_SETTINGS, readbackErrorRate: 1 });
  s.transmit('KLM1426, turn right heading 240', 'typed');
  await settle(s);
  const entry = s.log.find((e) => e.kind === 'pilot');
  expect(entry).toMatchObject({ rb: 'hidden' });
  expect(s.stats.readbackErrors).toBe(1);

  await settle(s, 60000);
  expect(entry).toMatchObject({ rb: 'missed' });
  expect(s.stats.readbackErrors).toBe(1);
});
