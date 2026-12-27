import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { scenarioById } from '../src/game/scenarios';
import { Session } from '../src/game/session';
import { DEFAULT_SETTINGS } from '../src/game/settings';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const tutorial = () => new Session(scenarioById('tut-heading'), DEFAULT_SETTINGS);

test('typed command is answered 300 to 700 ms later', async () => {
  const s = tutorial();
  s.transmit('KLM1426, turn left heading 180', 'typed');
  const start = performance.now();
  let waited = 0;
  while (!s.radio.current && waited < 1000) {
    await vi.advanceTimersByTimeAsync(10);
    s.update(10);
    waited = performance.now() - start;
  }
  expect(s.radio.current?.from).toBe('KLM1426');
  expect(waited).toBeGreaterThanOrEqual(300);
  expect(waited).toBeLessThanOrEqual(700);
});

test('readback released 2 s ago starts at the next update', () => {
  const s = tutorial();
  s.transmit('KLM1426, turn left heading 180', 'voice', false, performance.now() - 2000);
  expect(s.radio.current).toBeNull();
  s.update(0);
  expect(s.radio.current?.from).toBe('KLM1426');
});

test('readback released 100 ms ago does not start before 300 ms after release', async () => {
  const s = tutorial();
  const releasedAt = performance.now() - 100;
  s.transmit('KLM1426, turn left heading 180', 'voice', false, releasedAt);
  for (let t = performance.now() - releasedAt; t < 299; t++) {
    await vi.advanceTimersByTimeAsync(1);
    s.update(1);
    expect(s.radio.current).toBeNull();
  }
  for (let i = 0; !s.radio.current && i < 1000; i++) {
    await vi.advanceTimersByTimeAsync(1);
    s.update(1);
  }
  expect(s.radio.current?.from).toBe('KLM1426');
  expect(performance.now() - releasedAt).toBeGreaterThanOrEqual(300);
});
