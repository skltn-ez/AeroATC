import { describe, expect, test } from 'vitest';
import { GROUND_MAPS, VNKT, llToGround, type LatLon, type P2 } from '../src/core';
import {
  addPick,
  draftCommand,
  draftText,
  emptyDraft,
  pickPlace,
  undoPick,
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
