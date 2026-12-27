import { expect, test } from 'vitest';
import { DEFAULT_SETTINGS, PILOT_PACE, load } from '../src/game/settings';

test('pilot pace defaults to brisk', () => {
  expect(DEFAULT_SETTINGS.pilotPace).toBe('brisk');
});

test('pilot pace factors', () => {
  expect(PILOT_PACE.normal).toBe(1);
  expect(PILOT_PACE.brisk).toBe(1.15);
  expect(PILOT_PACE.fast).toBe(1.3);
});

test('PILOT_PACE rises from normal to fast', () => {
  expect(PILOT_PACE.normal).toBeLessThan(PILOT_PACE.brisk);
  expect(PILOT_PACE.brisk).toBeLessThan(PILOT_PACE.fast);
});

test('old saved settings without pilotPace get brisk through load()', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map<string, string>();
  const stub = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: stub, configurable: true, writable: true });
  try {
    const old = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
    delete old.pilotPace;
    stub.setItem('vectors.settings', JSON.stringify(old));

    const loaded = load('settings', DEFAULT_SETTINGS);
    expect(loaded.pilotPace).toBe('brisk');
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete (globalThis as unknown as Record<string, unknown>).localStorage;
  }
});
