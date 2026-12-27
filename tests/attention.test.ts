import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { scenarioById } from '../src/game/scenarios';
import { Session } from '../src/game/session';
import { DEFAULT_SETTINGS } from '../src/game/settings';
import { answerBadge, arrivalOrder, bannerFor, moveStrip, showConfidence } from '../src/ui/attention';
import type { SimEvent } from '../src/core';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function settle(s: Session, ms = 15000) {
  for (let t = 0; t < ms; t += 100) {
    await vi.advanceTimersByTimeAsync(100);
    s.update(100);
  }
}

const tutorial = (id: string, settings = DEFAULT_SETTINGS) => new Session(scenarioById(id), settings);

/** Free play with one arrival that calls in by itself. */
const calling = (priority?: 'medical' | 'fuel') => {
  const base = scenarioById('free');
  return new Session(
    {
      ...base,
      seed: 7,
      traffic: { ...base.traffic, arrivalsPerHour: 0, departuresPerHour: 0 },
      spawns: [{ at: 0, kind: 'arrival', callsign: 'KLM1426', type: 'B738', priority: priority ?? false }],
    },
    DEFAULT_SETTINGS,
  );
};
const priv = (s: Session) =>
  s as unknown as {
    onEvent(e: SimEvent): void;
    ask(cs: string, kind: 'higher' | 'lower' | 'direct', fix?: string): void;
  };
/** Until its first call is in the log. */
async function firstCall(s: Session) {
  for (let i = 0; i < 6000 && !s.log.some((e) => e.kind === 'pilot'); i++) {
    expect(s.waitingSince('KLM1426')).toBeNull();
    await settle(s, 100);
  }
  return s.log.find((e) => e.kind === 'pilot')!;
}

test('waitingSince: a check-in sets it when it is logged, a repeated call does not restart it', async () => {
  const s = calling();
  const entry = await firstCall(s);
  expect(s.waitingSince('KLM1426')).toBe(entry.time);
  await settle(s);
  priv(s).ask('KLM1426', 'lower');
  priv(s).ask('KLM1426', 'lower');
  await settle(s);
  expect(s.log.filter((e) => e.kind === 'pilot')).toHaveLength(3);
  expect(s.waitingSince('KLM1426')).toBe(entry.time);
});

test('waitingSince: understood transmission clears it; callsign-only and unknown do not', async () => {
  const s = calling();
  await firstCall(s);
  s.transmit('KLM1426', 'typed');
  expect(s.waitingSince('KLM1426')).not.toBeNull();
  s.transmit('Speedbird 999, turn left heading 180', 'typed');
  expect(s.waitingSince('KLM1426')).not.toBeNull();
  s.transmit('KLM1426, turn left heading 180', 'typed');
  expect(s.waitingSince('KLM1426')).toBeNull();
});

test('a priority call is flagged and pinned until answered; a later request of that aircraft is not', async () => {
  const s = calling('medical');
  const entry = await firstCall(s);
  expect(entry).toMatchObject({ priority: true });
  expect(s.prioritySince('KLM1426')).toBe(entry.time);
  s.transmit('KLM1426, roger PAN, identified', 'typed');
  expect(s.prioritySince('KLM1426')).toBeNull();
  await settle(s);
  priv(s).ask('KLM1426', 'lower');
  await settle(s);
  expect(s.waitingSince('KLM1426')).not.toBeNull();
  expect(s.prioritySince('KLM1426')).toBeNull();
});

test('waitingSince: request sets it again, answer clears it, handoff gives null', async () => {
  const s = tutorial('tut-heading');
  (s as unknown as { ask(cs: string, kind: 'higher' | 'lower' | 'direct', fix?: string): void }).ask(
    'KLM1426',
    'higher',
  );
  await settle(s, 500);
  expect(s.waitingSince('KLM1426')).not.toBeNull();

  s.transmit('KLM1426, climb flight level 90', 'typed');
  expect(s.waitingSince('KLM1426')).toBeNull();

  (s as unknown as { ask(cs: string, kind: 'higher' | 'lower' | 'direct', fix?: string): void }).ask(
    'KLM1426',
    'higher',
  );
  await settle(s, 500);
  expect(s.waitingSince('KLM1426')).not.toBeNull();
  // handed over: the core moves it to another frequency
  (s.sim.byCallsign('KLM1426') as { comms: string }).comms = 'tower';
  expect(s.waitingSince('KLM1426')).toBeNull();
});

test('waitingSince: check-in of an already contacted aircraft sets nothing', async () => {
  const s = tutorial('tut-heading');
  const ac = s.sim.byCallsign('KLM1426')!;
  s.transmit('KLM1426, turn left heading 180', 'typed');
  await settle(s);
  (s as unknown as { onEvent(e: SimEvent): void }).onEvent({ type: 'checkIn', ac });
  await settle(s, 500);
  expect(s.waitingSince('KLM1426')).toBeNull();
});

test('arrivalOrder: without pinned ones same as today; pinned first then back after answer', () => {
  const ids = [
    { id: 1, eta: 5, pinned: null },
    { id: 2, eta: 2, pinned: null },
    { id: 3, eta: 8, pinned: null },
  ];
  expect(arrivalOrder(ids, [])).toEqual({ normal: [2, 1, 3], shown: [2, 1, 3] });
  expect(arrivalOrder(ids, [3, 1, 2])).toEqual({ normal: [3, 1, 2], shown: [3, 1, 2] });

  const pinned = [
    { id: 1, eta: 5, pinned: null },
    { id: 2, eta: 2, pinned: 100 as number | null },
    { id: 3, eta: 8, pinned: null },
  ];
  expect(arrivalOrder(pinned, [1, 3, 2])).toEqual({ normal: [1, 3, 2], shown: [2, 1, 3] });

  // after answer (not pinned) it goes back to its dragged place
  const answered = [
    { id: 1, eta: 5, pinned: null },
    { id: 2, eta: 2, pinned: null },
    { id: 3, eta: 8, pinned: null },
  ];
  expect(arrivalOrder(answered, [1, 3, 2])).toEqual({ normal: [1, 3, 2], shown: [1, 3, 2] });
});

test('moveStrip: with and without a pinned one', () => {
  const normal = [1, 2, 3];
  const shown = [1, 2, 3];
  const none = new Set<number>();
  expect(moveStrip(normal, shown, 3, 0, none)).toEqual([3, 1, 2]);
  expect(moveStrip(normal, shown, 1, 2, none)).toEqual([2, 3, 1]);

  // pinned stays first in shown, dragging others does not leave pinned first later
  const pinnedSet = new Set([2]);
  const shownPinned = [2, 1, 3]; // 2 is pinned to front
  const normal2 = [1, 3, 2]; // 2's dragged place is last
  expect(moveStrip(normal2, shownPinned, 3, 0, pinnedSet)).toEqual([3, 1, 2]); // dropped on pinned => start of normal
  expect(moveStrip(normal2, shownPinned, 3, 1, pinnedSet)).toEqual([3, 1, 2]); // dropped on 1: before it
  expect(moveStrip(normal2, shownPinned, 1, 2, pinnedSet)).toEqual([3, 2, 1]); // dropped at end
  // moving the pinned one itself does nothing
  expect(moveStrip(normal2, shownPinned, 2, 2, pinnedSet)).toEqual(normal2);
});

test('bannerFor: none, one, two, answered, not called', () => {
  expect(bannerFor([])).toBeNull();
  expect(bannerFor([{ id: 1, callsign: 'KLM1', priority: 'medical', since: null }])).toBeNull();
  expect(bannerFor([{ id: 1, callsign: 'KLM1', since: 10 }])).toBeNull();

  expect(bannerFor([{ id: 1, callsign: 'JFA5585', priority: 'medical', since: 20 }])).toEqual({
    id: 1,
    callsign: 'JFA5585',
    tag: 'PAN PAN',
    text: 'medical emergency, asks for priority',
    more: 0,
  });

  expect(
    bannerFor([
      { id: 1, callsign: 'A', priority: 'fuel', since: 50 },
      { id: 2, callsign: 'B', priority: 'medical', since: 20 },
      { id: 3, callsign: 'C', priority: 'medical', since: null },
    ]),
  ).toEqual({
    id: 2,
    callsign: 'B',
    tag: 'PAN PAN',
    text: 'medical emergency, asks for priority',
    more: 1,
  });
});

test('answerBadge and showConfidence', () => {
  expect(answerBadge(null, 100)).toBeNull();
  expect(answerBadge(10, 10)).toBe('ANSWER');
  expect(answerBadge(10, 40)).toBe('ANSWER');
  expect(answerBadge(10, 41)).toBe('ANSWER 0:31');
  expect(answerBadge(10, 100)).toBe('ANSWER 1:30');

  expect(showConfidence('recording', '', undefined, 0)).toBe(true);
  expect(showConfidence('transcribing', 'hi', undefined, 0)).toBe(true);
  expect(showConfidence('ready', '', { source: 'voice', time: 5 }, 15)).toBe(true);
  expect(showConfidence('ready', '', { source: 'voice', time: 5 }, 16)).toBe(false);
  expect(showConfidence('ready', '', { source: 'typed', time: 5 }, 6)).toBe(false);
  expect(showConfidence('ready', 'typing', { source: 'voice', time: 5 }, 6)).toBe(false);
  expect(showConfidence('ready', '', undefined, 10)).toBe(false);
});

test('default settings: showKey is false and saved settings without it load as false', () => {
  expect(DEFAULT_SETTINGS.showKey).toBe(false);
  const old = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
  delete old.showKey;
  const merged = { ...DEFAULT_SETTINGS, ...(old as Partial<typeof DEFAULT_SETTINGS>) };
  expect(merged.showKey).toBe(false);
});
