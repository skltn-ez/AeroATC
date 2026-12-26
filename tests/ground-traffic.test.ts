import { expect, test } from 'vitest';
import {
  DESTINATIONS,
  DOMESTIC,
  GROUND_MAPS,
  GroundTraffic,
  Rng,
  VNKT,
  chooseStand,
  standFits,
} from '../src/core';
import type { PlannedArrival, PlannedDeparture } from '../src/core/ground/groundTraffic';

const map = GROUND_MAPS.VNKT!;
const stand = (id: string) => map.stands.find((s) => s.id === id)!;

test('standFits: span, domestic area and unused stands', () => {
  expect(DOMESTIC.has('BHA')).toBe(true);
  expect(DOMESTIC.has('QTR')).toBe(false);
  expect(standFits(stand('5'), 'A333', 'QTR')).toBe(true); // span 60.3 <= 61
  expect(standFits(stand('6'), 'A333', 'QTR')).toBe(false); // span 60.3 > 48
  expect(standFits(stand('5'), 'AT72', 'BHA')).toBe(false); // international stand
  expect(standFits(stand('D1'), 'AT72', 'BHA')).toBe(true);
  expect(standFits(stand('D15'), 'AT72', 'BHA')).toBe(false); // span 27.1 > 20
  expect(standFits(stand('D1'), 'A320', 'IGO')).toBe(false);
  expect(standFits(stand('N1'), 'A320', 'IGO')).toBe(true);
  expect(standFits(stand('R1'), 'A320', 'IGO')).toBe(false); // unused
  expect(DESTINATIONS.QTR).toEqual(['Doha']);
  expect(DESTINATIONS.BHA).toContain('Pokhara');
});

test('chooseStand: smallest maxSpan that fits, International before North apron, seeded', () => {
  const rng = new Rng(1);
  expect(chooseStand(map, 'A333', 'QTR', new Set(), rng)).toBe('5');
  const narrow = chooseStand(map, 'A320', 'IGO', new Set(), rng);
  expect(['10', '11']).toContain(narrow);
  const taken = new Set(['10', '11', '1', '2', '3', '4', '5']);
  expect(chooseStand(map, 'A320', 'IGO', taken, rng)).toMatch(/^N([4-9]|1[0-5])$/);
  expect(chooseStand(map, 'AT72', 'BHA', new Set(), rng)).toMatch(/^D[1-7]$/);
  const wideTaken = new Set(['1', '2', '3', '4', '5', 'N1', 'N2', 'N3', 'N16', 'N17', 'N18']);
  expect(chooseStand(map, 'A333', 'QTR', wideTaken, rng)).toBeNull();
  // set insertion order does not change the pick
  const a = chooseStand(map, 'A320', 'IGO', new Set(['1', '2']), new Rng(7));
  const b = chooseStand(map, 'A320', 'IGO', new Set(['2', '1']), new Rng(7));
  expect(a).toBe(b);
});

test('parked: ready times, one stand each, sizes and rate 0', () => {
  const traffic = new GroundTraffic(map, VNKT, new Rng(5), {
    arrivalsPerHour: 0,
    departuresPerHour: 12,
  });
  const parked = traffic.parked();
  expect(parked).toHaveLength(6);
  expect(parked[0]!.readyAt).toBeGreaterThanOrEqual(20);
  expect(parked[0]!.readyAt).toBeLessThanOrEqual(60);
  for (let i = 1; i < parked.length; i++) expect(parked[i]!.readyAt).toBeGreaterThan(parked[i - 1]!.readyAt);
  expect(new Set(parked.map((p) => p.stand)).size).toBe(parked.length);
  for (const p of parked) {
    const airline = p.callsign.slice(0, 3);
    expect(p.callsign).toMatch(/^[A-Z]{3}\d{3}$/);
    expect(standFits(stand(p.stand), p.type, airline)).toBe(true);
    expect(DESTINATIONS[airline]).toContain(p.destination);
  }

  const empty = new GroundTraffic(map, VNKT, new Rng(5), { arrivalsPerHour: 0, departuresPerHour: 0 });
  expect(empty.parked()).toEqual([]);
  let any: (PlannedArrival | PlannedDeparture)[] = [];
  for (let i = 1; i <= 1200; i++) any = any.concat(empty.due(i * 0.5, new Set()));
  expect(any).toEqual([]);
});

test('same seed, same plan; different seed differs', () => {
  const run = (seed: number) => {
    const traffic = new GroundTraffic(map, VNKT, new Rng(seed), {
      arrivalsPerHour: 12,
      departuresPerHour: 12,
    });
    const out: string[] = [];
    for (let i = 1; i <= 4 * 3600; i++) {
      const time = i * 0.5;
      for (const f of traffic.due(time, new Set()))
        out.push(`${f.kind}|${f.at}|${f.callsign}|${f.type}|${f.stand}`);
    }
    return { parked: traffic.parked(), out };
  };
  const a = run(123);
  const b = run(123);
  const c = run(124);
  expect(a).toEqual(b);
  expect(a.out.length).toBeGreaterThan(0);
  expect(a.out).not.toEqual(c.out);
});

test('100 s minimum between arrivals, first after 40 to 90 s', () => {
  const traffic = new GroundTraffic(map, VNKT, new Rng(7), {
    arrivalsPerHour: 30,
    departuresPerHour: 0,
  });
  const arrivals: PlannedArrival[] = [];
  for (let i = 1; i <= 4 * 3600; i++) {
    for (const f of traffic.due(i * 0.5, new Set())) if (f.kind === 'arrival') arrivals.push(f);
  }
  expect(arrivals.length).toBeGreaterThan(50);
  expect(arrivals[0]!.at).toBeGreaterThanOrEqual(40);
  expect(arrivals[0]!.at).toBeLessThanOrEqual(90);
  for (let i = 1; i < arrivals.length; i++)
    expect(arrivals[i]!.at - arrivals[i - 1]!.at).toBeGreaterThanOrEqual(100 - 1e-9);
});

test('average rate over 5 simulated hours is within 15 % when stands are free', () => {
  const rate = { arrivalsPerHour: 12, departuresPerHour: 12 };
  const traffic = new GroundTraffic(map, VNKT, new Rng(42), rate, 0);
  let arrivals = 0;
  let departures = 0;
  for (let i = 1; i <= 5 * 3600 * 2; i++) {
    for (const f of traffic.due(i * 0.5, new Set())) {
      if (f.kind === 'arrival') arrivals++;
      else departures++;
    }
  }
  expect(Math.abs(arrivals / 5 - rate.arrivalsPerHour) / rate.arrivalsPerHour).toBeLessThanOrEqual(0.15);
  expect(Math.abs(departures / 5 - rate.departuresPerHour) / rate.departuresPerHour).toBeLessThanOrEqual(
    0.15,
  );
});

test('two simulated hours: no shared stand, sizes and areas right, callsigns unique', () => {
  const traffic = new GroundTraffic(map, VNKT, new Rng(21), {
    arrivalsPerHour: 12,
    departuresPerHour: 12,
  });
  const intervals = new Map<string, { start: number; end: number }[]>();
  const add = (id: string, start: number, end: number) => {
    const list = intervals.get(id) ?? [];
    list.push({ start, end });
    intervals.set(id, list);
  };
  const parked = traffic.parked();
  for (const p of parked) add(p.stand, 0, p.readyAt + 300);
  const events: { f: PlannedArrival | PlannedDeparture; time: number }[] = [];
  for (let i = 1; i <= 2 * 3600 * 2; i++) {
    const time = i * 0.5;
    const taken = new Set<string>();
    for (const [id, list] of intervals)
      if (list.some((iv) => iv.start <= time && time < iv.end)) taken.add(id);
    for (const f of traffic.due(time, taken)) {
      events.push({ f, time });
      if (f.kind === 'arrival') add(f.stand, time, time + 1200);
      else add(f.stand, time, f.at + 300);
    }
  }
  expect(events.length).toBeGreaterThan(20);
  for (const { f, time } of events) {
    const airline = f.callsign.slice(0, 3);
    const s = stand(f.stand);
    expect(standFits(s, f.type, airline)).toBe(true);
    if (DOMESTIC.has(airline)) expect(s.area).toBe('Domestic');
    else expect(s.area).not.toBe('Domestic');
    if (f.kind === 'departure') expect(f.at - time).toBeCloseTo(60, 6);
  }
  for (const p of parked) expect(standFits(stand(p.stand), p.type, p.callsign.slice(0, 3))).toBe(true);
  for (const list of intervals.values()) {
    list.sort((a, b) => a.start - b.start);
    for (let i = 1; i < list.length; i++) expect(list[i]!.start).toBeGreaterThanOrEqual(list[i - 1]!.end);
  }
  const callsigns = [...parked.map((p) => p.callsign), ...events.map((e) => e.f.callsign)];
  expect(new Set(callsigns).size).toBe(callsigns.length);
  for (const c of callsigns) expect(c).toMatch(/^[A-Z]{3}\d{3}$/);
  const ends = callsigns.map((c) => c.slice(-2));
  expect(new Set(ends).size).toBe(ends.length);
});

test('all stands taken: nothing comes until a stand frees, then the queue goes in order', () => {
  const traffic = new GroundTraffic(map, VNKT, new Rng(9), {
    arrivalsPerHour: 60,
    departuresPerHour: 60,
  });
  const allTaken = new Set(map.stands.filter((s) => !s.unused).map((s) => s.id));
  const blocked: (PlannedArrival | PlannedDeparture)[] = [];
  for (let i = 1; i <= 1200; i++) blocked.push(...traffic.due(i * 0.5, allTaken));
  expect(blocked).toEqual([]);

  const t = 600.5;
  const out = traffic.due(t, new Set());
  expect(out.length).toBeGreaterThan(0);
  expect(new Set(out.map((f) => f.stand)).size).toBe(out.length);
  const arr = out.filter((f): f is PlannedArrival => f.kind === 'arrival');
  const dep = out.filter((f): f is PlannedDeparture => f.kind === 'departure');
  expect(arr.length).toBeGreaterThan(0);
  expect(dep.length).toBeGreaterThan(0);
  for (let i = 1; i < arr.length; i++) expect(arr[i]!.at).toBeGreaterThanOrEqual(arr[i - 1]!.at);
  for (const f of arr) expect(f.at).toBeLessThanOrEqual(t);
  for (const f of dep) expect(f.at - t).toBeCloseTo(60, 6);
});

test('turnaround: same airline, new flight number, same stand, ready 8 to 14 min later', () => {
  const traffic = new GroundTraffic(map, VNKT, new Rng(11), {
    arrivalsPerHour: 12,
    departuresPerHour: 12,
  });
  const p = traffic.parked()[0]!;
  const now = 100;
  const next = traffic.turnaround(p.callsign, p.type, p.stand, now);
  expect(next.kind).toBe('departure');
  expect(next.callsign.slice(0, 3)).toBe(p.callsign.slice(0, 3));
  expect(next.callsign).not.toBe(p.callsign);
  expect(next.callsign.slice(-2)).not.toBe(p.callsign.slice(-2));
  expect(next.callsign).toMatch(/^[A-Z]{3}\d{3}$/);
  expect(next.type).toBe(p.type);
  expect(next.stand).toBe(p.stand);
  expect(next.at - now).toBeGreaterThanOrEqual(480);
  expect(next.at - now).toBeLessThanOrEqual(840);
  expect(DESTINATIONS[next.callsign.slice(0, 3)]).toContain(next.destination);
});
