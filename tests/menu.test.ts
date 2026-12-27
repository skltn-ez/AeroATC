import { expect, test } from 'vitest';
import { AIRPORTS, EHAM, runwayById } from '../src/core';
import { SCENARIOS, scenariosFor } from '../src/game/scenarios';
import { positionsAt, waysToPlay } from '../src/ui/menuModel';

test('EHAM can play every scenario, in order', () => {
  expect(scenariosFor(EHAM)).toEqual(SCENARIOS);
  expect(scenariosFor(AIRPORTS.EHAM!)).toEqual(SCENARIOS);
});

// no lessons (they are written for Schiphol) and no tower (no cab, no exits)
const bare = { ...EHAM, icao: 'TEST', towers: [] };

test('an airport without lessons or a tower keeps only free play and the Pro scenarios', () => {
  expect(scenariosFor(bare).map((s) => s.id)).toEqual(['free', 'pro-light', 'pro-medium', 'pro-peak']);
});

test('EHAM offers radar with lessons, drill, free play and Pro, and tower with lessons, free play and Pro', () => {
  const list = scenariosFor(EHAM);
  expect(positionsAt(EHAM)).toEqual(['radar', 'tower']);
  const radar = waysToPlay(EHAM, 'radar', list);
  expect(radar.lessons.length).toBeGreaterThan(0);
  expect(radar.drill).not.toBeNull();
  expect(radar.free).not.toBeNull();
  expect(radar.pro.length).toBeGreaterThan(0);
  const tower = waysToPlay(EHAM, 'tower', list);
  expect(tower.lessons.length).toBeGreaterThan(0);
  expect(tower.free).not.toBeNull();
  expect(tower.pro.length).toBeGreaterThan(0);
  expect(tower.drill).toBeNull();
  expect(positionsAt(EHAM)).not.toContain('ground');
});

test('the bare airport offers only radar, with free play and Pro', () => {
  const list = scenariosFor(bare);
  expect(positionsAt(bare)).toEqual(['radar']);
  const radar = waysToPlay(bare, 'radar', list);
  expect(radar.lessons).toEqual([]);
  expect(radar.drill).toBeNull();
  expect(radar.free).not.toBeNull();
  expect(radar.pro.length).toBeGreaterThan(0);
  expect(waysToPlay(bare, 'tower', list)).toEqual({
    lessons: [],
    free: null,
    pro: [],
    drill: null,
  });
});

test('scenariosFor turns winds to the landing runway heading', () => {
  const ap = { ...EHAM, config: { ...EHAM.config, landing: '27' } };
  const ehamHdg = runwayById(EHAM, EHAM.config.landing).heading;
  const apHdg = runwayById(ap, ap.config.landing).heading;
  const diff = apHdg - ehamHdg;
  const base = SCENARIOS.find((s) => s.id === 'pro-light')!;
  const got = scenariosFor(ap).find((s) => s.id === 'pro-light')!;
  let dir = Math.round((base.wind!.dir + diff) / 10) * 10;
  dir = ((dir % 360) + 360) % 360;
  if (dir === 0) dir = 360;
  expect(got.wind?.dir).toBe(dir);
  expect(got.wind?.speed).toBe(base.wind!.speed);
  // about 90 degrees (18R is 183°, 27 is 267°)
  expect(Math.abs(diff)).toBeGreaterThan(80);
  expect(Math.abs(diff)).toBeLessThan(100);
});
