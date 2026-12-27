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
