/**
 * Ground mode: a taxi clearance built from clicks on the map, as pure logic (no DOM).
 * The clicks become the same 'taxi' command a spoken clearance gives.
 */
import type { P2 } from '../core/ground/graph';
import type { GroundMap } from '../core/ground/map';
import type { GroundCommand, TaxiGoal } from '../core/ground/types';

/** What the player has clicked so far for one aircraft. */
export interface RouteDraft {
  callsign: string;
  /** Taxiway names in the order clicked. */
  via: string[];
  goal: TaxiGoal | null;
  /** An intermediate hold to stop at on the way, "P1". */
  holdShort: string | null;
}

export const emptyDraft = (callsign: string): RouteDraft => ({
  callsign,
  via: [],
  goal: null,
  holdShort: null,
});

export type MapPick =
  | { kind: 'taxiway'; name: string }
  | { kind: 'hold'; id: string; hold: 'runway' | 'intermediate' }
  | { kind: 'stand'; id: string };

const d2 = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.z - b.z);

const distToSegment = (p: P2, a: P2, b: P2): number => {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const l2 = abx * abx + abz * abz;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.z - a.z) * abz) / l2)) : 0;
  return Math.hypot(p.x - (a.x + abx * t), p.z - (a.z + abz * t));
};

/** The width of each named taxiway: its widest line. */
function taxiWidths(map: GroundMap): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of map.json.taxiways) {
    if (!t.ref) continue;
    out.set(t.ref, Math.max(out.get(t.ref) ?? 0, t.w));
  }
  return out;
}

/**
 * What is at a ground point `p`: a stand, else a hold, else a named taxiway.
 * `metresPerPx` keeps the reach about the same on screen at any zoom.
 */
export function pickPlace(map: GroundMap, p: P2, metresPerPx: number, reach = 1): MapPick | null {
  const px = (n: number) => n * metresPerPx * reach;

  let bestStand: { id: string; d: number } | null = null;
  const standLimit = Math.max(18, px(10));
  for (const s of map.stands) {
    if (s.unused) continue;
    const d = d2(p, s.stop);
    if (d <= standLimit && (bestStand === null || d < bestStand.d)) bestStand = { id: s.id, d };
  }
  if (bestStand) return { kind: 'stand', id: bestStand.id };

  let bestHold: { id: string; hold: 'runway' | 'intermediate'; d: number } | null = null;
  const holdLimit = Math.max(8, px(8));
  for (const h of map.holds) {
    const d = distToSegment(p, h.a, h.b);
    if (d <= holdLimit && (bestHold === null || d < bestHold.d)) bestHold = { id: h.id, hold: h.kind, d };
  }
  if (bestHold) return { kind: 'hold', id: bestHold.id, hold: bestHold.hold };

  const widths = taxiWidths(map);
  let bestTaxi: { name: string; d: number } | null = null;
  const { nodes, adj } = map.graph;
  for (let i = 0; i < nodes.length; i++) {
    for (const e of adj[i]!) {
      if (e.to < i || !e.ref) continue;
      const name = e.ref;
      const limit = Math.max((widths.get(name) ?? 0) / 2, px(8));
      const d = distToSegment(p, nodes[i]!, nodes[e.to]!);
      if (d <= limit && (bestTaxi === null || d < bestTaxi.d)) bestTaxi = { name, d };
    }
  }
  return bestTaxi ? { kind: 'taxiway', name: bestTaxi.name } : null;
}

/** Add a click to the draft; never changes `d`. */
export function addPick(d: RouteDraft, pick: MapPick, kind: 'arrival' | 'departure'): RouteDraft {
  if (pick.kind === 'taxiway') {
    const last = d.via[d.via.length - 1];
    const via = last === pick.name ? d.via.slice(0, -1) : [...d.via, pick.name];
    return { ...d, via };
  }
  if (pick.kind === 'hold') {
    // a runway hold is where a departure ends, never an arrival
    if (pick.hold === 'runway') return kind === 'departure' ? setGoal(d, { kind: 'hold', id: pick.id }) : d;
    const holdShort = d.holdShort === pick.id ? null : pick.id;
    return { ...d, holdShort };
  }
  // a stand is where an arrival ends, never a departure
  return kind === 'arrival' ? setGoal(d, { kind: 'stand', id: pick.id }) : d;
}

/** The same goal again takes it off. */
function setGoal(d: RouteDraft, goal: TaxiGoal): RouteDraft {
  const same = d.goal !== null && d.goal.kind === goal.kind && d.goal.id === goal.id;
  return { ...d, goal: same ? null : goal };
}

/** Take back the goal first, then the hold short, then the last taxiway; never changes `d`. */
export function undoPick(d: RouteDraft): RouteDraft {
  if (d.goal) return { ...d, goal: null };
  if (d.holdShort) return { ...d, holdShort: null };
  if (d.via.length) return { ...d, via: d.via.slice(0, -1) };
  return d;
}

/** The clearance the clicks make, or null while there is nowhere to go. */
export function draftCommand(d: RouteDraft): GroundCommand | null {
  if (d.goal) {
    return d.holdShort
      ? { type: 'taxi', to: d.goal, via: [...d.via], holdShort: d.holdShort }
      : { type: 'taxi', to: d.goal, via: [...d.via] };
  }
  if (d.holdShort) return { type: 'holdShort', of: d.holdShort };
  return null;
}

/** The draft as the clearance reads: "via F, P to holding point L, hold short of P2". */
export function draftText(d: RouteDraft): string {
  if (!d.via.length && !d.goal && !d.holdShort) return 'Click taxiways, then a stand or a holding point.';
  const way = d.via.length ? [`via ${d.via.join(', ')}`] : [];
  if (d.goal) way.push(`to ${d.goal.kind === 'stand' ? 'stand' : 'holding point'} ${d.goal.id}`);
  const parts = way.length ? [way.join(' ')] : [];
  if (d.holdShort) parts.push(`hold short of ${d.holdShort}`);
  return parts.join(', ');
}

export type NextTone = 'todo' | 'ready' | 'stop';

export interface NextStep {
  text: string;
  tone: NextTone;
  canSend: boolean;
}

const TAKES_AN = /^[AE]/i;

/** What to say about the route drawn so far. */
export function nextStep(s: {
  kind: 'arrival' | 'departure';
  draft: RouteDraft;
  stand: string | null;
  runway: string;
  advisedHold: string | null;
  refusal: string | null;
  error: string | null;
  type: string;
}): NextStep {
  if (s.refusal && s.draft.goal) {
    const an = TAKES_AN.test(s.type) ? 'an' : 'a';
    const use = s.advisedHold ? ` Use ${s.advisedHold}.` : '';
    return {
      text: `${s.draft.goal.id}: not enough runway for ${an} ${s.type}.${use}`,
      tone: 'stop',
      canSend: false,
    };
  }
  if (s.error) {
    const reason = s.error.endsWith('.') ? s.error : `${s.error}.`;
    return { text: `${reason} Undo the last taxiway or pick another.`, tone: 'stop', canSend: false };
  }
  if (s.draft.goal) {
    return { text: 'Ready: press Send, or Enter.', tone: 'ready', canSend: true };
  }
  if (s.draft.holdShort) {
    const whole =
      s.kind === 'departure'
        ? 'click a holding point (red line).'
        : s.stand
          ? `click stand ${s.stand}.`
          : 'click a stand.';
    return {
      text: `Ready to hold short of ${s.draft.holdShort}. For the whole way, ${whole}`,
      tone: 'ready',
      canSend: true,
    };
  }
  if (s.kind === 'departure') {
    const use = s.advisedHold ? ` For runway ${s.runway}, use ${s.advisedHold}.` : '';
    return { text: `Next: click a holding point (red line).${use}`, tone: 'todo', canSend: false };
  }
  return {
    text: s.stand ? `Next: click stand ${s.stand}.` : 'Next: click a stand.',
    tone: 'todo',
    canSend: false,
  };
}

export interface RouteGoal {
  id: string;
  pos: P2;
  state: 'open' | 'advised' | 'refused';
}

const holdMid = (h: { a: P2; b: P2 }): P2 => ({ x: (h.a.x + h.b.x) / 2, z: (h.a.z + h.b.z) / 2 });

/** The goals to mark on the map while a route is drawn, and the cross left on a refused one. */
export function routeGoals(s: {
  kind: 'arrival' | 'departure';
  map: GroundMap;
  stand: string | null;
  mode: 'beginner' | 'pro';
  advisedHold: string | null;
  goal: TaxiGoal | null;
  refusal: (holdId: string) => string | null;
}): RouteGoal[] {
  if (s.kind === 'arrival') {
    if (s.goal || !s.stand) return [];
    const stand = s.map.stands.find((x) => x.id === s.stand);
    if (!stand) return [];
    return [{ id: stand.id, pos: stand.stop, state: s.mode === 'beginner' ? 'advised' : 'open' }];
  }
  if (s.goal) {
    const goal = s.goal;
    if (s.mode !== 'beginner' || goal.kind !== 'hold' || !s.refusal(goal.id)) return [];
    const hold = s.map.holds.find((h) => h.id === goal.id);
    if (!hold || hold.kind !== 'runway') return [];
    return [{ id: hold.id, pos: holdMid(hold), state: 'refused' }];
  }
  return s.map.holds
    .filter((h) => h.kind === 'runway')
    .map((h) => ({
      id: h.id,
      pos: holdMid(h),
      state:
        s.mode === 'beginner' && s.refusal(h.id)
          ? ('refused' as const)
          : s.mode === 'beginner' && h.id === s.advisedHold
            ? ('advised' as const)
            : ('open' as const),
    }));
}

/** The route the beginner advice would give this aircraft now, or null when there is none. */
export function usualRoute(s: {
  callsign: string;
  kind: 'arrival' | 'departure';
  stand: string | null;
  advisedHold: string | null;
  wayNames: (to: TaxiGoal) => string[];
}): RouteDraft | null {
  const goal: TaxiGoal | null =
    s.kind === 'departure'
      ? s.advisedHold
        ? { kind: 'hold', id: s.advisedHold }
        : null
      : s.stand
        ? { kind: 'stand', id: s.stand }
        : null;
  if (!goal) return null;
  return { callsign: s.callsign, via: [...s.wayNames(goal)], goal, holdShort: null };
}

/** Whether the draft already goes the way `usual` does. */
export function sameRoute(d: RouteDraft, usual: RouteDraft): boolean {
  return (
    d.goal?.kind === usual.goal?.kind &&
    d.goal?.id === usual.goal?.id &&
    d.via.length === usual.via.length &&
    d.via.every((name, i) => name === usual.via[i])
  );
}

/** The next-step line and the goal marks for a draft, shared by the screen and the keyboard. */
export interface RouteState {
  step: NextStep;
  goals: RouteGoal[];
}

export function routeState(s: {
  kind: 'arrival' | 'departure';
  draft: RouteDraft;
  stand: string | null;
  runway: string;
  advisedHold: string | null;
  error: string | null;
  type: string;
  map: GroundMap;
  mode: 'beginner' | 'pro';
  holdRefusal: (holdId: string) => string | null;
}): RouteState {
  const goal = s.draft.goal;
  const hold = goal?.kind === 'hold' ? s.map.holds.find((h) => h.id === goal.id) : null;
  const refusal = s.mode === 'beginner' && hold?.kind === 'runway' ? s.holdRefusal(hold.id) : null;
  return {
    step: nextStep({
      kind: s.kind,
      draft: s.draft,
      stand: s.stand,
      runway: s.runway,
      advisedHold: s.advisedHold,
      refusal,
      error: s.error,
      type: s.type,
    }),
    goals: routeGoals({
      kind: s.kind,
      map: s.map,
      stand: s.stand,
      mode: s.mode,
      advisedHold: s.advisedHold,
      goal,
      refusal: s.holdRefusal,
    }),
  };
}
