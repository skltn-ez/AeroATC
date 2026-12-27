import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  EHAM,
  EGLL,
  VNKT,
  PERF,
  Sim,
  topLevel,
  type Aircraft,
  type Airport,
  type Command,
} from '../src/core';
import { scenarioById } from '../src/game/scenarios';
import { Session } from '../src/game/session';
import { DEFAULT_SETTINGS } from '../src/game/settings';
import { parse, type AcContext, type ParseContext } from '../src/phraseology/parser';
import { canonicalTransmission } from '../src/phraseology/phrases';
import {
  addToDraft,
  awayText,
  doing,
  dockButtons,
  escapeStep,
  fixChoices,
  headingCommand,
  levelChoices,
  nudge,
  speedChoices,
  withQnh,
} from '../src/ui/commandDock';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const simFor = (airport: Airport) =>
  new Sim(airport, {
    seed: 1,
    traffic: { arrivalsPerHour: 0, departuresPerHour: 0 },
    wind: { dir: 200, speed: 10 },
    role: 'approach',
  });

function aircraft(airport: Airport, kind: 'arrival' | 'departure', patch: Partial<Aircraft> = {}) {
  const sim = simFor(airport);
  const cs = `${airport.airlines[0]!.icao}123`;
  const spawned = sim.spawn({
    kind,
    callsign: cs,
    type: 'B738',
    route: kind === 'arrival' ? airport.stars[0]!.id : airport.departures.exits[0],
    onFrequency: true,
  });
  const airborne =
    kind === 'departure'
      ? { ...spawned, alt: 6000, ias: 250, gs: 250, tgtAlt: 6000, nav: { mode: 'heading' as const } }
      : { ...spawned };
  return { ...airborne, ...patch } as Aircraft;
}

const ctxFor = (airport: Airport, ac: Readonly<Aircraft>, qnh: number, qnhGiven: boolean): ParseContext => {
  const acCtx: AcContext = {
    callsign: ac.callsign,
    alt: ac.alt,
    hdg: ac.hdg,
    ias: ac.ias,
    qnhGiven,
    tgtAlt: ac.tgtAlt,
  };
  return { airport, qnh, aircraft: [acCtx], role: 'approach', wind: airport.wind };
};

function expectRoundTrip(airport: Airport, ac: Readonly<Aircraft>, cmds: Command[], qnh: number) {
  for (const qnhGiven of [false, true]) {
    const ctx = ctxFor(airport, ac, qnh, qnhGiven);
    const text = canonicalTransmission(ac.callsign, cmds, ctx);
    const r = parse(text, ctx);
    expect(r.callsign, text).toBe(ac.callsign);
    expect(r.commands, text).toEqual(cmds);
    expect(r.issues, text).toEqual([]);
  }
}

describe('dockButtons', () => {
  test('arrival not answered: order, labels, primary identify and disabled handoff', () => {
    const ac = aircraft(EHAM, 'arrival');
    const buttons = dockButtons(ac, EHAM, { waitingSince: 100, prioritySince: null, contacted: false });
    expect(buttons.map((b) => b.id)).toEqual([
      'identify',
      'heading',
      'level',
      'speed',
      'direct',
      'ils',
      'hold',
      'handoff',
    ]);
    expect(buttons.map((b) => b.label)).toEqual([
      'Identified',
      'Heading',
      'Level',
      'Speed',
      'Direct to',
      'Clear ILS',
      'Hold',
      'Hand off to Tower',
    ]);
    expect(buttons.filter((b) => b.primary).map((b) => b.id)).toEqual(['identify']);
    expect(buttons.find((b) => b.id === 'identify')!.commands).toEqual([{ type: 'identify' }]);
    const handoff = buttons.find((b) => b.id === 'handoff')!;
    expect(handoff.disabled).toBe(true);
    expect(handoff.reason).toBe('When it is established on the final');
    expect(handoff.title).toBe('Schiphol Tower 118.280');
    expect(handoff.commands).toEqual([{ type: 'handoff', to: 'tower' }]);
  });

  test('arrival answered: nothing is primary and identify no longer waits', () => {
    const ac = aircraft(EHAM, 'arrival');
    const buttons = dockButtons(ac, EHAM, { waitingSince: null, prioritySince: null, contacted: true });
    expect(buttons.some((b) => b.primary)).toBe(false);
    expect(buttons.find((b) => b.id === 'identify')!.commands).toEqual([{ type: 'identify' }]);
  });

  test('priority not answered acknowledges the first call before identifying', () => {
    const ac = aircraft(EHAM, 'arrival', { priority: 'medical' });
    const buttons = dockButtons(ac, EHAM, { waitingSince: 50, prioritySince: 50, contacted: false });
    expect(buttons.find((b) => b.id === 'identify')!.commands).toEqual([
      { type: 'acknowledge', what: 'pan' },
      { type: 'identify' },
    ]);
    const fuel = dockButtons(aircraft(EHAM, 'arrival', { priority: 'fuel' }), EHAM, {
      waitingSince: 50,
      prioritySince: 50,
      contacted: false,
    });
    expect(fuel.find((b) => b.id === 'identify')!.commands).toEqual([
      { type: 'acknowledge', what: 'fuel' },
      { type: 'identify' },
    ]);
  });

  test('established arrival: ILS disabled and the handoff allowed', () => {
    const ac = aircraft(EHAM, 'arrival', { nav: { mode: 'loc' } });
    const buttons = dockButtons(ac, EHAM, { waitingSince: null, prioritySince: null, contacted: true });
    const ils = buttons.find((b) => b.id === 'ils')!;
    expect(ils.disabled).toBe(true);
    expect(ils.reason).toBe('Already on the final');
    const handoff = buttons.find((b) => b.id === 'handoff')!;
    expect(handoff.disabled).toBe(false);
    expect(handoff.reason).toBeUndefined();
  });

  test('departure: no ILS button, handoff to Radar named after the frequency', () => {
    const ac = aircraft(EHAM, 'departure');
    const buttons = dockButtons(ac, EHAM, { waitingSince: 10, prioritySince: null, contacted: false });
    expect(buttons.map((b) => b.id)).toEqual([
      'identify',
      'heading',
      'level',
      'speed',
      'direct',
      'hold',
      'handoff',
    ]);
    const handoff = buttons.find((b) => b.id === 'handoff')!;
    expect(handoff.label).toBe('Hand off to Radar');
    expect(handoff.title).toBe('Amsterdam Radar 125.750');
    expect(handoff.disabled).toBe(false);
    expect(handoff.commands).toEqual([{ type: 'handoff', to: 'radar' }]);
  });

  test('handoff names the last word of another airport frequency', () => {
    const ac = aircraft(EGLL, 'departure');
    const handoff = dockButtons(ac, EGLL, {
      waitingSince: null,
      prioritySince: null,
      contacted: true,
    }).find((b) => b.id === 'handoff')!;
    expect(handoff.label).toBe('Hand off to Control');
    expect(handoff.title).toBe('London Control 135.800');
  });
});

describe('choices', () => {
  const levels = (ac: Readonly<Aircraft>, airport: Airport, qnh: number) =>
    levelChoices(ac, airport, qnh).map((c) => (c.type === 'altitude' ? c.altitude : -1));

  test('EHAM levels at 1013, 1000 and 970', () => {
    const arrival = aircraft(EHAM, 'arrival', { alt: 7000, tgtAlt: 7000 });
    const departure = aircraft(EHAM, 'departure', { alt: 6000, tgtAlt: 6000 });
    expect(levels(arrival, EHAM, 1013)).toEqual([2000, 3000, 4000, 5000, 6000, 7000, 8000]);
    expect(levels(departure, EHAM, 1013)).toEqual([6000, 7000, 8000, 9000, 10000]);
    expect(levels(arrival, EHAM, 1000)).toEqual([2000, 3000, 5000, 6000, 7000, 8000]);
    expect(levels(departure, EHAM, 1000)).toEqual([6000, 7000, 8000, 9000, 10000]);
    expect(levels(arrival, EHAM, 970)).toEqual([2000, 3000, 5000, 6000, 7000, 8000]);
    expect(levels(departure, EHAM, 970)).toEqual([6000, 7000, 8000, 9000, 10000]);
  });

  test('EGLL levels at 1035 use the transition level rounded up to a multiple of ten', () => {
    const arrival = aircraft(EGLL, 'arrival', { alt: 8000, tgtAlt: 8000 });
    const departure = aircraft(EGLL, 'departure', { alt: 6000, tgtAlt: 6000 });
    expect(levels(arrival, EGLL, 1035)).toEqual([2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000]);
    expect(levels(departure, EGLL, 1035)).toEqual([6000, 7000, 8000, 9000, 10000]);
  });

  test('VNKT levels start at the approach gate and never pass the top level', () => {
    const arrival = aircraft(VNKT, 'arrival', { alt: 15000, tgtAlt: 15000 });
    const departure = aircraft(VNKT, 'departure', { alt: 6000, tgtAlt: 6000 });
    expect(levels(arrival, VNKT, 1016)).toEqual([11500, 12500, 13500, 15000, 16000]);
    expect(levels(departure, VNKT, 1016)).toEqual([
      11500, 12500, 13500, 15000, 16000, 17000, 18000, 19000, 20000,
    ]);
    for (const airport of [EHAM, EGLL, VNKT]) {
      const top = topLevel(airport).altitude;
      for (const kind of ['arrival', 'departure'] as const) {
        for (const cmd of levelChoices(aircraft(airport, kind), airport, airport.qnh)) {
          expect(cmd.type === 'altitude' && cmd.altitude <= top).toBe(true);
        }
      }
    }
  });

  test('speed choices keep within the aircraft performance and end with resume speed', () => {
    const arrival = aircraft(EHAM, 'arrival', { type: 'AT72', perf: PERF.AT72! });
    expect(speedChoices(arrival)).toEqual([
      { type: 'speed', speed: 160 },
      { type: 'speed', speed: 170 },
      { type: 'speed', speed: 180 },
      { type: 'speed', speed: 200 },
      { type: 'speed', speed: 220 },
      { type: 'resumeSpeed' },
    ]);
    const departure = aircraft(EHAM, 'departure', { type: 'PC12', perf: PERF.PC12! });
    expect(speedChoices(departure)).toEqual([
      { type: 'speed', speed: 210 },
      { type: 'speed', speed: 220 },
      { type: 'resumeSpeed' },
    ]);
  });

  test('fix choices follow the route, then the other fixes by name, without doubles', () => {
    const arrival = aircraft(VNKT, 'arrival', { route: 'SIMRA' });
    const direct = fixChoices(arrival, VNKT, 'direct');
    expect(direct.slice(0, 2)).toEqual([
      { type: 'direct', fix: 'SIMRA' },
      { type: 'direct', fix: 'RATAN' },
    ]);
    const names = direct.map((c) => c.fix);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBe(Object.keys(VNKT.fixes).length);

    const holds = fixChoices(arrival, VNKT, 'hold').map((c) => c.fix);
    expect(holds.every((fix) => fix in VNKT.holds)).toBe(true);
    expect(holds).toEqual(['RATAN', 'DARKE', 'GURAS', 'IGRIS', 'MUNAL']);

    const departure = aircraft(EHAM, 'departure', { route: 'LEKKO' });
    expect(fixChoices(departure, EHAM, 'direct')[0]).toEqual({ type: 'direct', fix: 'LEKKO' });
  });

  test('headings left, right and shortest always name the turn', () => {
    const ac = aircraft(EHAM, 'arrival', { hdg: 180 });
    expect(headingCommand(ac, 210, 'left')).toEqual({ type: 'heading', heading: 210, turn: 'left' });
    expect(headingCommand(ac, 210, 'right')).toEqual({ type: 'heading', heading: 210, turn: 'right' });
    expect(headingCommand(ac, 210, 'shortest')).toEqual({ type: 'heading', heading: 210, turn: 'right' });
    expect(headingCommand({ ...ac, hdg: 240 }, 210, 'shortest')).toEqual({
      type: 'heading',
      heading: 210,
      turn: 'left',
    });
    expect(headingCommand(ac, 360, 'right')).toEqual({ type: 'heading', heading: 360, turn: 'right' });
  });
});

describe('canvas and text helpers', () => {
  test('nudge wraps around 360', () => {
    expect(nudge(355, 5)).toBe(360);
    expect(nudge(360, 5)).toBe(5);
    expect(nudge(5, -10)).toBe(360);
    expect(nudge(10, -10)).toBe(360);
    expect(nudge(1, -5)).toBe(356);
    expect(nudge(350, 30)).toBe(20);
  });

  test('steps of 10 and 30 land on whole tens, steps of 5 do not', () => {
    expect([10, 30, -10, -30].map((by) => nudge(215, by))).toEqual([220, 240, 210, 190]);
    expect([10, 30, -10, -30].map((by) => nudge(210, by))).toEqual([220, 240, 200, 180]);
    expect([nudge(215, 5), nudge(210, -5)]).toEqual([220, 205]);
  });

  test('addToDraft replaces and orders', () => {
    let d: Command[] = [];
    d = addToDraft(d, { type: 'speed', speed: 220 });
    d = addToDraft(d, { type: 'altitude', altitude: 3000, fl: false, qnh: 1013 });
    d = addToDraft(d, { type: 'heading', heading: 210, turn: 'left' });
    d = addToDraft(d, { type: 'ils', runway: '18R' });
    expect(d).toEqual([
      { type: 'heading', heading: 210, turn: 'left' },
      { type: 'altitude', altitude: 3000, fl: false, qnh: 1013 },
      { type: 'speed', speed: 220 },
      { type: 'ils', runway: '18R' },
    ]);
    // heading, direct and hold replace each other
    expect(addToDraft(d, { type: 'direct', fix: 'ARTIP' }).map((c) => c.type)).toEqual([
      'direct',
      'altitude',
      'speed',
      'ils',
    ]);
    expect(addToDraft(d, { type: 'hold', fix: 'ARTIP' }).map((c) => c.type)).toEqual([
      'hold',
      'altitude',
      'speed',
    ]);
    // hold and ils replace each other
    expect(addToDraft([{ type: 'ils', runway: '18R' }], { type: 'hold', fix: 'ARTIP' })).toEqual([
      { type: 'hold', fix: 'ARTIP' },
    ]);
    expect(addToDraft([{ type: 'hold', fix: 'ARTIP' }], { type: 'ils', runway: '18R' })).toEqual([
      { type: 'ils', runway: '18R' },
    ]);
    // altitude replaces altitude, speed and resumeSpeed replace each other
    expect(addToDraft(d, { type: 'altitude', altitude: 5000, fl: true })).toEqual([
      { type: 'heading', heading: 210, turn: 'left' },
      { type: 'altitude', altitude: 5000, fl: true },
      { type: 'speed', speed: 220 },
      { type: 'ils', runway: '18R' },
    ]);
    expect(addToDraft(d, { type: 'resumeSpeed' }).map((c) => c.type)).toEqual([
      'heading',
      'altitude',
      'resumeSpeed',
      'ils',
    ]);
    expect(addToDraft([{ type: 'resumeSpeed' }], { type: 'speed', speed: 200 })).toEqual([
      { type: 'speed', speed: 200 },
    ]);
  });

  test('a draft left open takes the new QNH, and only on a level that says one', () => {
    const d: Command[] = [
      { type: 'heading', heading: 210, turn: 'left' },
      { type: 'altitude', altitude: 3000, fl: false, qnh: 1013 },
    ];
    expect(withQnh(d, 1015)[1]).toEqual({ type: 'altitude', altitude: 3000, fl: false, qnh: 1015 });
    expect(withQnh(d, 1015)[0]).toEqual(d[0]);
    const fl: Command[] = [{ type: 'altitude', altitude: 7000, fl: true }];
    expect(withQnh(fl, 1015)).toEqual(fl);
  });

  test('escapeStep: row, then draft, then deselect', () => {
    expect(escapeStep(true, [])).toBe('row');
    expect(escapeStep(false, [{ type: 'identify' }])).toBe('draft');
    expect(escapeStep(false, [])).toBe('deselect');
  });

  test('awayText names the frequency or says it has not called', () => {
    const none = aircraft(EHAM, 'arrival', { comms: 'none' });
    expect(awayText(none, EHAM)).toBe('KLM123 has not called you yet.');
    const tower = aircraft(EHAM, 'arrival', { comms: 'tower' });
    expect(awayText(tower, EHAM)).toBe('KLM123 is with Schiphol Tower.');
    const radar = aircraft(EGLL, 'departure', { comms: 'radar' });
    expect(awayText(radar, EGLL)).toBe('BAW123 is with London Control.');
  });

  test('doing describes the instruction and the approach clearance', () => {
    const ac = aircraft(EHAM, 'arrival');
    expect(doing({ ...ac, nav: { mode: 'heading' }, tgtHdg: 210 }, EHAM)).toBe('heading 210');
    expect(doing({ ...ac, nav: { mode: 'heading' }, tgtHdg: 210, ilsArmed: '18R' }, EHAM)).toBe(
      'heading 210, cleared ILS',
    );
    expect(doing({ ...ac, nav: { mode: 'direct', fix: 'ARTIP', then: [] } }, EHAM)).toBe('direct ARTIP');
    expect(
      doing({ ...ac, nav: { mode: 'hold', fix: 'ARTIP', inbound: 90, leg: 'toFix', timer: 0 } }, EHAM),
    ).toBe('holding at ARTIP');
    expect(doing({ ...ac, nav: { mode: 'loc' }, ilsArmed: '18R' }, EHAM)).toBe('established ILS');
    expect(doing({ ...ac, nav: { mode: 'loc' }, ilsArmed: '02' }, VNKT)).toBe('established VOR');
  });
});

describe('every choice round-trips through the parser', () => {
  for (const airport of [EHAM, EGLL, VNKT]) {
    for (const kind of ['arrival', 'departure'] as const) {
      test(`${airport.icao} ${kind}: levels, speeds, fixes, headings, identify, acknowledge, handoff and drafts`, () => {
        const ac = aircraft(airport, kind);
        const qnh = airport.qnh;
        for (const cmd of levelChoices(ac, airport, qnh)) expectRoundTrip(airport, ac, [cmd], qnh);
        for (const cmd of speedChoices(ac)) expectRoundTrip(airport, ac, [cmd], qnh);
        for (const cmd of fixChoices(ac, airport, 'direct')) expectRoundTrip(airport, ac, [cmd], qnh);
        for (const cmd of fixChoices(ac, airport, 'hold')) expectRoundTrip(airport, ac, [cmd], qnh);
        for (const turn of ['left', 'right', 'shortest'] as const)
          expectRoundTrip(airport, ac, [headingCommand(ac, 210, turn)], qnh);
        expectRoundTrip(airport, ac, [{ type: 'identify' }], qnh);
        expectRoundTrip(airport, ac, [{ type: 'acknowledge', what: 'pan' }, { type: 'identify' }], qnh);
        expectRoundTrip(airport, ac, [{ type: 'acknowledge', what: 'fuel' }, { type: 'identify' }], qnh);
        const buttons = dockButtons(ac, airport, {
          waitingSince: 1,
          prioritySince: null,
          contacted: false,
        });
        expectRoundTrip(airport, ac, buttons.find((b) => b.id === 'handoff')!.commands, qnh);
        if (kind === 'arrival') {
          const ils: Command = { type: 'ils', runway: airport.config.landing };
          expectRoundTrip(airport, ac, [ils], qnh);
          const level = levelChoices(ac, airport, qnh)[0]!;
          let draft: Command[] = [];
          draft = addToDraft(draft, headingCommand(ac, 210, 'left'));
          draft = addToDraft(draft, level);
          draft = addToDraft(draft, ils);
          expectRoundTrip(airport, ac, draft, qnh);
        }
        const direct = fixChoices(ac, airport, 'direct')[0]!;
        const level = levelChoices(ac, airport, qnh)[0]!;
        const speed = speedChoices(ac)[0]!;
        let draft: Command[] = [];
        draft = addToDraft(draft, direct);
        draft = addToDraft(draft, level);
        draft = addToDraft(draft, speed);
        expectRoundTrip(airport, ac, draft, qnh);

        const hold = fixChoices(ac, airport, 'hold')[0]!;
        let holdDraft: Command[] = [];
        holdDraft = addToDraft(holdDraft, hold);
        holdDraft = addToDraft(holdDraft, level);
        expectRoundTrip(airport, ac, holdDraft, qnh);
      });
    }
  }
});

async function settle(s: Session, ms = 15000) {
  for (let t = 0; t < ms; t += 100) {
    await vi.advanceTimersByTimeAsync(100);
    s.update(100);
  }
}

/** Free play with one arrival that calls in by itself. */
function calling() {
  const base = scenarioById('free');
  return new Session(
    {
      ...base,
      seed: 7,
      traffic: { ...base.traffic, arrivalsPerHour: 0, departuresPerHour: 0 },
      spawns: [{ at: 0, kind: 'arrival', callsign: 'KLM1426', type: 'B738' }],
    },
    DEFAULT_SETTINGS,
  );
}

async function firstCall(s: Session) {
  for (let i = 0; i < 6000 && !s.log.some((e) => e.kind === 'pilot'); i++) await settle(s, 100);
  return s.log.find((e) => e.kind === 'pilot')!;
}

describe("the 'button' source", () => {
  test('is flown, read back, clears waitingSince and leaves phraseology stats alone', async () => {
    const s = calling();
    await firstCall(s);
    expect(s.waitingSince('KLM1426')).not.toBeNull();
    const before = {
      transmissions: s.stats.transmissions,
      phraseSum: s.stats.phraseSum,
      rules: { ...s.stats.rules },
      notUnderstood: s.stats.notUnderstood,
    };
    s.transmit('KLM1426, turn left heading 180', 'button');
    await settle(s);
    expect(s.sim.byCallsign('KLM1426')!.tgtHdg).toBe(180);
    expect(s.log.some((e) => e.kind === 'pilot' && e.text === 'Left heading 180, KLM1426')).toBe(true);
    expect(s.waitingSince('KLM1426')).toBeNull();
    expect(s.stats.transmissions).toBe(before.transmissions);
    expect(s.stats.phraseSum).toBe(before.phraseSum);
    expect(s.stats.rules).toEqual(before.rules);
    expect(s.stats.notUnderstood).toBe(before.notUnderstood);
    const entry = s.log.find((e) => e.kind === 'you')!;
    expect(entry.kind === 'you' && entry.source).toBe('button');
    expect(entry.kind === 'you' && entry.issues).toEqual([]);
    expect(entry.kind === 'you' && entry.expected).toBeUndefined();

    // Wording that would count against a typed transmission counts against nothing from a button.
    s.transmit('KLM1426, heading 090', 'button');
    s.transmit('KLM1426, blah blah', 'button');
    expect(s.stats.transmissions).toBe(before.transmissions);
    expect(s.stats.phraseSum).toBe(before.phraseSum);
    expect(s.stats.rules).toEqual(before.rules);
    expect(s.stats.notUnderstood).toBe(before.notUnderstood);
    const last = [...s.log].reverse().find((e) => e.kind === 'you')!;
    expect(last.kind === 'you' && last.issues).toEqual([]);
    expect(last.kind === 'you' && last.expected).toBeUndefined();
  });

  test('blocks like typing in Pro', async () => {
    const base = scenarioById('tut-handoff');
    const s = new Session({ ...base, lesson: undefined }, DEFAULT_SETTINGS);
    s.transmit('KLM1426, turn right heading 240', 'typed');
    for (let i = 0; i < 50 && !s.radio.current; i++) {
      await vi.advanceTimersByTimeAsync(100);
      s.update(100);
    }
    expect(s.radio.current?.from).toBe('KLM1426');
    s.transmit('KLM1426, turn left heading 180', 'button');
    expect(s.log.some((e) => e.kind === 'system' && /Blocked/.test(e.text))).toBe(true);
    expect(s.sim.byCallsign('KLM1426')!.tgtHdg).not.toBe(180);
  });
});
