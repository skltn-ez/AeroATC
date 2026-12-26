import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { EHAM, VNKT } from '../src/core';

beforeAll(() => {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k === 'vectors.airport' ? '{"icao":"VNKT"}' : null),
    setItem: () => {},
    removeItem: () => {},
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

test('AIRPORT resolves to VNKT from localStorage', async () => {
  const { AIRPORT } = await import('../src/game/airport');
  expect(AIRPORT.icao).toBe('VNKT');
});

test('UI modules import without throwing at VNKT', async () => {
  const modules = [
    '../src/ui/TowerView',
    '../src/ui/TowerDesk',
    '../src/ui/learn',
    '../src/ui/overlays',
    '../src/ui/panels',
    '../src/ui/realistic',
    '../src/ui/ScopeView',
    '../src/ui/drills',
  ];
  for (const m of modules) {
    await expect(import(m)).resolves.toBeTruthy();
  }
});

test('learnSections has no tower and no drill for VNKT', async () => {
  const { learnSections } = await import('../src/ui/learn');
  const ids = learnSections(VNKT).map((s: { id: string }) => s.id);
  expect(ids).not.toContain('tower');
  expect(ids).not.toContain('drill');
  expect(ids).toContain('basics');
  expect(ids).toContain('commands');
});

test('scenariosFor(VNKT) halves traffic and blurbs and leaves SCENARIOS unchanged', async () => {
  const { scenariosFor, SCENARIOS } = await import('../src/game/scenarios');
  const before = SCENARIOS.find((s) => s.id === 'pro-light')!;
  const beforeArr = before.traffic.arrivalsPerHour;
  const beforeDep = before.traffic.departuresPerHour;
  const beforeBlurb = before.blurb;

  const list = scenariosFor(VNKT);
  const light = list.find((s) => s.id === 'pro-light')!;
  expect(light.traffic.arrivalsPerHour).toBe(Math.round(beforeArr * 0.5));
  expect(light.traffic.departuresPerHour).toBe(Math.round(beforeDep * 0.5));
  expect(light.blurb).toContain(`about ${Math.round(beforeArr * 0.5)} arrivals`);
  expect(light.blurb).not.toContain(`about ${beforeArr} arrivals`);

  const peak = list.find((s) => s.id === 'tower-pro-peak');
  expect(peak).toBeUndefined();

  expect(before.traffic.arrivalsPerHour).toBe(beforeArr);
  expect(before.traffic.departuresPerHour).toBe(beforeDep);
  expect(before.blurb).toBe(beforeBlurb);
});

test('minimumAltitudeMarks gives 3 lines and 3 labels and nothing for EHAM', async () => {
  const { minimumAltitudeMarks } = await import('../src/render/common');
  const m = minimumAltitudeMarks(VNKT);
  expect(m.lines).toHaveLength(3);
  expect(m.labels).toHaveLength(3);
  const fts = m.labels.map((l) => l.ft).sort((a, b) => a - b);
  expect(fts).toEqual([10500, 11500, 21100]);
  const north = m.labels.find((l) => l.ft === 21100)!;
  expect(north.at.y).toBeGreaterThan(0);

  const e = minimumAltitudeMarks(EHAM);
  expect(e.lines).toHaveLength(0);
  expect(e.labels).toHaveLength(0);
});

test('totalScore counts terrain alerts in pro only', async () => {
  const { emptyStats, totalScore } = await import('../src/game/scoring');
  const base = emptyStats();
  const withTerrain = { ...base, terrainAlerts: 2 };
  expect(totalScore(withTerrain, 'pro', 'approach')).toBe(totalScore(base, 'pro', 'approach') - 400);
  expect(totalScore(withTerrain, 'beginner', 'approach')).toBe(totalScore(base, 'beginner', 'approach'));
  expect(totalScore(withTerrain, 'pro', 'tower')).toBe(totalScore(base, 'pro', 'tower'));
  expect(totalScore(withTerrain, 'beginner', 'tower')).toBe(totalScore(base, 'beginner', 'tower'));
});
