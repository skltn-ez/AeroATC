import { describe, expect, test } from 'vitest';
import { GROUND_MAPS, VNKT, llToGround, type LatLon, type P2 } from '../src/core';
import {
  addPick,
  draftCommand,
  draftText,
  emptyDraft,
  nextStep,
  pickPlace,
  routeGoals,
  sameRoute,
  undoPick,
  usualRoute,
  type MapPick,
  type RouteDraft,
} from '../src/ui/groundBuild';

const map = GROUND_MAPS.VNKT!;
type GroundMap = typeof map;
type Stand = GroundMap['stands'][number];

/** The point a fraction of the way along a polyline, in ground metres. */
function pointAlong(pts: P2[], t: number): P2 {
  let total = 0;
  for (let i = 1; i < pts.length; i++)
    total += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.z - pts[i - 1]!.z);
  let target = total * t;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const seg = Math.hypot(b.x - a.x, b.z - a.z);
    if (seg >= target) {
      const r = seg ? target / seg : 0;
      return { x: a.x + (b.x - a.x) * r, z: a.z + (b.z - a.z) * r };
    }
    target -= seg;
  }
  return pts[0]!;
}

/** A point on taxiway `ref` (one of its lines, a few fractions along) that picks it. */
function pickOn(ref: string): MapPick | null {
  for (const t of map.json.taxiways) {
    if (t.ref !== ref) continue;
    const pts = t.pts.map((p: LatLon) => llToGround(VNKT, p));
    for (const f of [0.5, 0.25, 0.75]) {
      const got = pickPlace(map, pointAlong(pts, f), 1);
      if (got?.kind === 'taxiway' && got.name === ref) return got;
    }
  }
  return null;
}

/** A hold's line midpoint, and a point `m` metres beside it. */
function holdPoints(id: string): { mid: P2; side: P2 } {
  const h = map.holds.find((x) => x.id === id)!;
  const mid = { x: (h.a.x + h.b.x) / 2, z: (h.a.z + h.b.z) / 2 };
  const len = Math.hypot(h.b.x - h.a.x, h.b.z - h.a.z);
  const n = { x: -(h.b.z - h.a.z) / len, z: (h.b.x - h.a.x) / len };
  return { mid, side: { x: mid.x + n.x * 6, z: mid.z + n.z * 6 } };
}

/** `m` metres from stand `s` towards the nearest other stand. */
function awayFrom(s: Stand, m: number): P2 {
  let other = map.stands.find((x) => x !== s)!.stop;
  let bd = Infinity;
  for (const x of map.stands) {
    if (x === s) continue;
    const d = Math.hypot(x.stop.x - s.stop.x, x.stop.z - s.stop.z);
    if (d < bd) [bd, other] = [d, x.stop];
  }
  const len = Math.hypot(other.x - s.stop.x, other.z - s.stop.z);
  const u = { x: (s.stop.x - other.x) / len, z: (s.stop.z - other.z) / len };
  return { x: s.stop.x + u.x * m, z: s.stop.z + u.z * m };
}

const taxiway = (name: string): MapPick => ({ kind: 'taxiway', name });
const runwayHold = (id: string): MapPick => ({ kind: 'hold', id, hold: 'runway' });
const interHold = (id: string): MapPick => ({ kind: 'hold', id, hold: 'intermediate' });
const stand = (id: string): MapPick => ({ kind: 'stand', id });

const pick = (d: RouteDraft, p: MapPick, kind: 'arrival' | 'departure' = 'arrival') => addPick(d, p, kind);

describe('pickPlace', () => {
  test('a stand, at its stop point', () => {
    for (const id of ['5', 'D3', 'N1']) {
      const s = map.stands.find((x) => x.id === id)!;
      expect(pickPlace(map, s.stop, 1)).toEqual({ kind: 'stand', id });
    }
  });

  test('a stand within max(18 m, 10 px) of its stop', () => {
    const s = map.stands.find((x) => x.id === '5')!;
    // metres
    expect(pickPlace(map, awayFrom(s, 17), 0.1)).toEqual({ kind: 'stand', id: '5' });
    // pixels: 22 m is 8.8 px at 2.5 m/px
    expect(pickPlace(map, awayFrom(s, 22), 2.5)).toEqual({ kind: 'stand', id: '5' });
    // just past both limits
    expect(pickPlace(map, awayFrom(s, 19), 0.1)).not.toEqual({ kind: 'stand', id: '5' });
  });

  test('an unused stand is not picked', () => {
    const r1 = map.stands.find((s) => s.id === 'R1')!;
    expect(r1.unused).toBe(true);
    expect(pickPlace(map, r1.stop, 1)).not.toEqual({ kind: 'stand', id: 'R1' });
  });

  test('a runway hold, on its line and beside it', () => {
    for (const id of ['L', 'U', 'C']) {
      const { mid, side } = holdPoints(id);
      expect(pickPlace(map, mid, 1)).toEqual({ kind: 'hold', id, hold: 'runway' });
      expect(pickPlace(map, side, 1)).toEqual({ kind: 'hold', id, hold: 'runway' });
    }
  });

  test('an intermediate hold', () => {
    for (const id of ['P2', 'S1']) {
      const { mid, side } = holdPoints(id);
      expect(pickPlace(map, mid, 1)).toEqual({ kind: 'hold', id, hold: 'intermediate' });
      expect(pickPlace(map, side, 1)).toEqual({ kind: 'hold', id, hold: 'intermediate' });
    }
  });

  test('taxiways F, P and U1 at points from the data', () => {
    for (const name of ['F', 'P', 'U1']) expect(pickOn(name)).toEqual({ kind: 'taxiway', name });
  });

  test('a point far from everything is null', () => {
    expect(pickPlace(map, { x: -5000, z: -5000 }, 1)).toBeNull();
    expect(pickPlace(map, { x: 5000, z: 5000 }, 1)).toBeNull();
  });

  test('the pixel reach grows when zoomed out', () => {
    const s = map.stands.find((x) => x.id === '5')!;
    // 22 m off is 8.8 px at 2.5 m/px, inside the 10 px reach
    expect(pickPlace(map, awayFrom(s, 22), 2.5)).toEqual({ kind: 'stand', id: '5' });
    expect(pickPlace(map, awayFrom(s, 22), 0.1)).not.toEqual({ kind: 'stand', id: '5' });
  });
});

describe('addPick', () => {
  test('taxiways are added in the order clicked', () => {
    const d = [taxiway('F'), taxiway('P'), taxiway('U1')].reduce(
      (acc, p) => pick(acc, p),
      emptyDraft('KLM1'),
    );
    expect(d.via).toEqual(['F', 'P', 'U1']);
  });

  test('clicking the last taxiway again takes it off', () => {
    const d = pick(pick(emptyDraft('KLM1'), taxiway('F')), taxiway('P'));
    expect(pick(d, taxiway('P')).via).toEqual(['F']);
  });

  test('a taxiway already earlier in the list is added again', () => {
    const d = pick(pick(emptyDraft('KLM1'), taxiway('F')), taxiway('P'));
    expect(pick(d, taxiway('F')).via).toEqual(['F', 'P', 'F']);
  });

  test('a runway hold is a departure goal, no goal for an arrival', () => {
    const base = emptyDraft('KLM1');
    expect(pick(base, runwayHold('L'), 'departure').goal).toEqual({ kind: 'hold', id: 'L' });
    expect(pick(base, runwayHold('L'), 'arrival')).toEqual(base);
  });

  test('a stand is an arrival goal, no goal for a departure', () => {
    const base = emptyDraft('KLM1');
    expect(pick(base, stand('5'), 'arrival').goal).toEqual({ kind: 'stand', id: '5' });
    expect(pick(base, stand('5'), 'departure')).toEqual(base);
  });

  test('a new goal replaces the old one', () => {
    const d = pick(pick(emptyDraft('KLM1'), stand('5')), stand('7'));
    expect(d.goal).toEqual({ kind: 'stand', id: '7' });
    expect(pick(d, runwayHold('L'), 'departure').goal).toEqual({ kind: 'hold', id: 'L' });
  });

  test('the same goal again clears it', () => {
    const d = pick(emptyDraft('KLM1'), stand('5'));
    expect(pick(d, stand('5')).goal).toBeNull();
  });

  test('a second click on an intermediate hold clears it', () => {
    const d = pick(emptyDraft('KLM1'), interHold('P2'));
    expect(d.holdShort).toBe('P2');
    expect(pick(d, interHold('P2')).holdShort).toBeNull();
  });

  test('another intermediate hold replaces the first', () => {
    const d = pick(pick(emptyDraft('KLM1'), interHold('P2')), interHold('P1'));
    expect(d.holdShort).toBe('P1');
  });

  test('an intermediate hold is a hold short, not a goal', () => {
    for (const kind of ['arrival', 'departure'] as const) {
      const d = pick(emptyDraft('KLM1'), interHold('U1'), kind);
      expect(d.goal).toBeNull();
      expect(d.holdShort).toBe('U1');
    }
  });

  test('never changes the draft it is given', () => {
    const d = pick(pick(emptyDraft('KLM1'), taxiway('F')), stand('5'));
    const copy = JSON.parse(JSON.stringify(d));
    pick(d, taxiway('P'));
    pick(d, interHold('P2'));
    pick(d, stand('7'));
    pick(d, runwayHold('L'), 'departure');
    pick(d, runwayHold('L'), 'arrival');
    expect(d).toEqual(copy);
  });
});

describe('undoPick', () => {
  test('takes back the goal first, then the hold short, then the last taxiway', () => {
    const full = pick(pick(pick(emptyDraft('KLM1'), taxiway('F')), interHold('P2')), stand('5'));
    const a = undoPick(full);
    expect(a.goal).toBeNull();
    expect(a.holdShort).toBe('P2');
    expect(a.via).toEqual(['F']);
    const b = undoPick(a);
    expect(b.holdShort).toBeNull();
    expect(b.via).toEqual(['F']);
    const c = undoPick(b);
    expect(c.via).toEqual([]);
    expect(c.goal).toBeNull();
    expect(c.holdShort).toBeNull();
  });

  test('an empty draft stays empty, with the callsign', () => {
    expect(undoPick(emptyDraft('KLM1'))).toEqual({ callsign: 'KLM1', via: [], goal: null, holdShort: null });
  });

  test('never changes the draft it is given', () => {
    const d = pick(pick(pick(emptyDraft('KLM1'), taxiway('F')), interHold('P2')), stand('5'));
    const copy = JSON.parse(JSON.stringify(d));
    undoPick(d);
    expect(d).toEqual(copy);
  });
});

describe('draftCommand', () => {
  test('null while there is nowhere to go', () => {
    expect(draftCommand(emptyDraft('KLM1'))).toBeNull();
    expect(draftCommand(pick(emptyDraft('KLM1'), taxiway('F')))).toBeNull();
  });

  test('only a hold short makes a holdShort command', () => {
    expect(draftCommand(pick(emptyDraft('KLM1'), interHold('P1')))).toEqual({ type: 'holdShort', of: 'P1' });
  });

  test('a goal makes a taxi command with the way there', () => {
    const d = pick(pick(pick(emptyDraft('KLM1'), taxiway('F')), taxiway('P')), stand('5'));
    expect(draftCommand(d)).toEqual({ type: 'taxi', to: { kind: 'stand', id: '5' }, via: ['F', 'P'] });
  });

  test('a departure to a runway hold, with a hold short on the way', () => {
    const d = pick(
      pick(pick(emptyDraft('KLM1'), taxiway('F')), interHold('P2')),
      runwayHold('L'),
      'departure',
    );
    expect(draftCommand(d)).toEqual({
      type: 'taxi',
      to: { kind: 'hold', id: 'L' },
      via: ['F'],
      holdShort: 'P2',
    });
  });

  test('the command copies the taxiways', () => {
    const d = pick(pick(emptyDraft('KLM1'), taxiway('F')), stand('5'));
    const cmd = draftCommand(d)!;
    if (cmd.type !== 'taxi') throw new Error('expected a taxi command');
    cmd.via.push('P');
    expect(d.via).toEqual(['F']);
  });
});

describe('draftText', () => {
  test('an empty draft says what to do', () => {
    expect(draftText(emptyDraft('KLM1'))).toBe('Click taxiways, then a stand or a holding point.');
  });

  test('via taxiways to a holding point, holding short', () => {
    const d = pick(pick(pick(emptyDraft('KLM1'), taxiway('F')), taxiway('P')), runwayHold('L'), 'departure');
    expect(draftText(d)).toBe('via F, P to holding point L');
    expect(draftText(pick(d, interHold('P2')))).toBe('via F, P to holding point L, hold short of P2');
  });

  test('via taxiways to a stand', () => {
    expect(draftText(pick(pick(emptyDraft('KLM1'), taxiway('F')), stand('5')))).toBe('via F to stand 5');
  });

  test('only a hold short', () => {
    expect(draftText(pick(emptyDraft('KLM1'), interHold('U1')))).toBe('hold short of U1');
  });
});

describe('nextStep', () => {
  const base = {
    draft: emptyDraft('BHA1'),
    stand: 'D2',
    runway: '02',
    advisedHold: 'L',
    refusal: null,
    error: null,
    type: 'AT72',
  };

  test('a refused holding point, with the article the type needs', () => {
    const refused = pick(base.draft, runwayHold('U'), 'departure');
    expect(nextStep({ ...base, kind: 'departure', draft: refused, refusal: 'unable' })).toEqual({
      text: 'U: not enough runway for an AT72. Use L.',
      tone: 'stop',
      canSend: false,
    });
    for (const [type, article] of [
      ['A320', 'an'],
      ['AT72', 'an'],
      ['B738', 'a'],
      ['DH8D', 'a'],
      ['DHC6', 'a'],
      ['E190', 'an'],
    ] as const) {
      expect(nextStep({ ...base, kind: 'departure', draft: refused, refusal: 'unable', type }).text).toBe(
        `U: not enough runway for ${article} ${type}. Use L.`,
      );
    }
  });

  test('a refused holding point without an advised hold', () => {
    const refused = pick(base.draft, runwayHold('U'), 'departure');
    expect(
      nextStep({ ...base, kind: 'departure', draft: refused, refusal: 'unable', advisedHold: null }),
    ).toEqual({ text: 'U: not enough runway for an AT72.', tone: 'stop', canSend: false });
  });

  test('no open way keeps the reason first letter as given', () => {
    const d = pick(pick(base.draft, taxiway('F')), runwayHold('L'), 'departure');
    expect(nextStep({ ...base, kind: 'departure', draft: d, error: 'unable, F does not lead to L' })).toEqual(
      {
        text: 'unable, F does not lead to L. Undo the last taxiway or pick another.',
        tone: 'stop',
        canSend: false,
      },
    );
  });

  test('a goal is ready for both kinds', () => {
    const dep = pick(base.draft, runwayHold('L'), 'departure');
    expect(nextStep({ ...base, kind: 'departure', draft: dep })).toEqual({
      text: 'Ready: press Send, or Enter.',
      tone: 'ready',
      canSend: true,
    });
    const arr = pick(base.draft, stand('D2'), 'arrival');
    expect(nextStep({ ...base, kind: 'arrival', draft: arr })).toEqual({
      text: 'Ready: press Send, or Enter.',
      tone: 'ready',
      canSend: true,
    });
  });

  test('a hold short alone can be sent, and says what else is missing', () => {
    const d = pick(base.draft, interHold('P2'), 'departure');
    expect(nextStep({ ...base, kind: 'departure', draft: d })).toEqual({
      text: 'Ready to hold short of P2. For the whole way, click a holding point (red line).',
      tone: 'ready',
      canSend: true,
    });
    expect(nextStep({ ...base, kind: 'arrival', draft: d })).toEqual({
      text: 'Ready to hold short of P2. For the whole way, click stand D2.',
      tone: 'ready',
      canSend: true,
    });
    expect(nextStep({ ...base, kind: 'arrival', draft: d, stand: null })).toEqual({
      text: 'Ready to hold short of P2. For the whole way, click a stand.',
      tone: 'ready',
      canSend: true,
    });
  });

  test('a departure without a goal names the advised hold when there is one', () => {
    expect(nextStep({ ...base, kind: 'departure' })).toEqual({
      text: 'Next: click a holding point (red line). For runway 02, use L.',
      tone: 'todo',
      canSend: false,
    });
    expect(nextStep({ ...base, kind: 'departure', advisedHold: null })).toEqual({
      text: 'Next: click a holding point (red line).',
      tone: 'todo',
      canSend: false,
    });
  });

  test('an arrival without a goal names its stand, or asks for one', () => {
    expect(nextStep({ ...base, kind: 'arrival' })).toEqual({
      text: 'Next: click stand D2.',
      tone: 'todo',
      canSend: false,
    });
    expect(nextStep({ ...base, kind: 'arrival', stand: null })).toEqual({
      text: 'Next: click a stand.',
      tone: 'todo',
      canSend: false,
    });
  });
});

describe('routeGoals', () => {
  const refusal = (id: string) => (id === 'U' ? 'unable, not enough runway for us from U' : null);

  test('a departure in Beginner marks every runway hold: refused, advised or open', () => {
    const goals = routeGoals({
      kind: 'departure',
      map,
      stand: 'D2',
      mode: 'beginner',
      advisedHold: 'L',
      goal: null,
      refusal,
    });
    const holds = map.holds.filter((h) => h.kind === 'runway');
    expect(goals.map((g) => g.id).sort()).toEqual(holds.map((h) => h.id).sort());
    expect(goals.find((g) => g.id === 'U')?.state).toBe('refused');
    expect(goals.find((g) => g.id === 'L')?.state).toBe('advised');
    expect(goals.find((g) => g.id === 'B')?.state).toBe('open');
  });

  test('a departure in Professional marks all as open', () => {
    const goals = routeGoals({
      kind: 'departure',
      map,
      stand: 'D2',
      mode: 'pro',
      advisedHold: null,
      goal: null,
      refusal,
    });
    expect(goals.length).toBeGreaterThan(0);
    expect(goals.every((g) => g.state === 'open')).toBe(true);
  });

  test('picking a goal clears the rings, but a refused goal keeps its cross', () => {
    expect(
      routeGoals({
        kind: 'departure',
        map,
        stand: 'D2',
        mode: 'beginner',
        advisedHold: 'L',
        goal: { kind: 'hold', id: 'L' },
        refusal,
      }),
    ).toEqual([]);
    expect(
      routeGoals({
        kind: 'departure',
        map,
        stand: 'D2',
        mode: 'beginner',
        advisedHold: 'L',
        goal: { kind: 'hold', id: 'U' },
        refusal,
      }),
    ).toEqual([{ id: 'U', pos: expect.any(Object), state: 'refused' }]);
  });

  test('an arrival marks only its assigned stand: advised in Beginner, open in Professional', () => {
    const beginner = routeGoals({
      kind: 'arrival',
      map,
      stand: 'D2',
      mode: 'beginner',
      advisedHold: null,
      goal: null,
      refusal,
    });
    expect(beginner).toEqual([
      { id: 'D2', pos: map.stands.find((s) => s.id === 'D2')!.stop, state: 'advised' },
    ]);
    const pro = routeGoals({
      kind: 'arrival',
      map,
      stand: 'D2',
      mode: 'pro',
      advisedHold: null,
      goal: null,
      refusal,
    });
    expect(pro).toEqual([{ id: 'D2', pos: map.stands.find((s) => s.id === 'D2')!.stop, state: 'open' }]);
    expect(
      routeGoals({
        kind: 'arrival',
        map,
        stand: null,
        mode: 'beginner',
        advisedHold: null,
        goal: null,
        refusal,
      }),
    ).toEqual([]);
  });
});

describe('usualRoute', () => {
  test('a departure goes to the advised hold, an arrival to its stand', () => {
    const dep = usualRoute({
      callsign: 'BHA1',
      kind: 'departure',
      stand: 'D2',
      advisedHold: 'L',
      wayNames: (to) => (to.kind === 'hold' ? ['F', 'P'] : []),
    });
    expect(dep).toEqual({
      callsign: 'BHA1',
      via: ['F', 'P'],
      goal: { kind: 'hold', id: 'L' },
      holdShort: null,
    });
    const arr = usualRoute({
      callsign: 'BHA2',
      kind: 'arrival',
      stand: 'D2',
      advisedHold: null,
      wayNames: (to) => (to.kind === 'stand' ? ['B', 'H'] : []),
    });
    expect(arr).toEqual({
      callsign: 'BHA2',
      via: ['B', 'H'],
      goal: { kind: 'stand', id: 'D2' },
      holdShort: null,
    });
    expect(
      usualRoute({
        callsign: 'BHA1',
        kind: 'departure',
        stand: 'D2',
        advisedHold: null,
        wayNames: () => [],
      }),
    ).toBeNull();
  });

  test('sameRoute compares the goal and the way there', () => {
    const a = pick(pick(emptyDraft('BHA1'), taxiway('F')), runwayHold('L'), 'departure');
    const b: RouteDraft = { ...a, holdShort: null };
    expect(sameRoute(a, b)).toBe(true);
    expect(sameRoute(pick(a, taxiway('P')), b)).toBe(false);
    expect(sameRoute({ ...a, goal: null }, b)).toBe(false);
  });
});

describe('touch reach for a holding point', () => {
  test('picks a hold 22 px away at the touch reach', () => {
    const h = map.holds.find((x) => x.id === 'L')!;
    const mid = { x: (h.a.x + h.b.x) / 2, z: (h.a.z + h.b.z) / 2 };
    const len = Math.hypot(h.b.x - h.a.x, h.b.z - h.a.z);
    const n = { x: -(h.b.z - h.a.z) / len, z: (h.b.x - h.a.x) / len };
    for (const px of [-21, 21]) {
      const p = { x: mid.x + n.x * px * 2.5, z: mid.z + n.z * px * 2.5 };
      expect(pickPlace(map, p, 2.5, 2.75)).toEqual({ kind: 'hold', id: 'L', hold: 'runway' });
    }
  });
});
