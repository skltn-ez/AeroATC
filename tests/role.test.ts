import { describe, expect, test } from 'vitest';
import { EHAM, Sim } from '../src/core';
import { roleOf, scenarioById } from '../src/game/scenarios';
import { Session } from '../src/game/session';
import { DEFAULT_SETTINGS } from '../src/game/settings';

describe('player role', () => {
  test('roleOf follows the scenario view and an explicit role', () => {
    expect(roleOf(scenarioById('tut-heading'))).toBe('approach');
    expect(roleOf(scenarioById('tower-free'))).toBe('tower');
    expect(roleOf({ view: undefined, role: 'ground' })).toBe('ground');
  });

  test('a Sim built without a role is the approach player', () => {
    const sim = new Sim(EHAM, {
      seed: 1,
      traffic: { arrivalsPerHour: 0, departuresPerHour: 0 },
      wind: { dir: 0, speed: 0 },
    });
    expect(sim.role).toBe('approach');
  });

  test('a Session on a tower scenario has the tower role', () => {
    const session = new Session(scenarioById('tower-free'), DEFAULT_SETTINGS);
    expect(session.role).toBe('tower');
  });
});
