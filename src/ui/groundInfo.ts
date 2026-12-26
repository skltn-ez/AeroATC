/**
 * What is under the pointer on Kathmandu's ground map, in plain words.
 * Pure geometry and formatting (no DOM), so it can be tested headless.
 */
import { llToGround, type Airport } from '../core';
import type { P2 } from '../core/ground/graph';
import type { GroundHold, GroundMap, GroundStand, TaxiwayStatus } from '../core/ground/map';
import { toPx, type MapFrame } from '../render/groundmap';

export interface GroundInfo {
  title: string;
  lines: string[];
}

interface Pt {
  x: number;
  y: number;
}

const STAND_RADIUS_PX = 14;
const HOLD_RADIUS_PX = 10;
const TAXIWAY_MIN_RADIUS_PX = 8;
const AREA_RADIUS_PX = 30;

const STATUS_LABEL: Record<TaxiwayStatus, string> = {
  open: 'Open',
  closed: 'Closed',
  works: 'Under construction',
};

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const abx = bx - ax;
  const aby = by - ay;
  const l2 = abx * abx + aby * aby;
  if (l2 === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / l2));
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

function distToPolyline(px: number, py: number, pts: readonly Pt[]): number {
  if (pts.length === 0) return Infinity;
  if (pts.length === 1) return Math.hypot(px - pts[0]!.x, py - pts[0]!.y);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d = distToSegment(px, py, a.x, a.y, b.x, b.y);
    if (d < best) best = d;
  }
  return best;
}

function pointInRing(px: number, py: number, ring: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a.y > py !== b.y > py && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

function polylineLengthM(pts: readonly P2[]): number {
  let sum = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    sum += Math.hypot(b.x - a.x, b.z - a.z);
  }
  return sum;
}

function formatStand(s: GroundStand): GroundInfo {
  const lines = [
    s.area,
    `Largest type ${s.maxType}, wingspan up to ${s.maxSpan} m`,
    s.pushback ? 'Needs a pushback' : 'Taxis in and out',
  ];
  if (s.own) lines.push("The game's own bay: no plan is published");
  if (s.unused) lines.push('Not used in the game');
  return { title: `Stand ${s.id}`, lines };
}

function formatHold(h: GroundHold): GroundInfo {
  if (h.kind === 'runway') {
    return {
      title: `Hold ${h.id}`,
      lines: [`Taxiway ${h.taxiway}`, 'Runway hold: stop here until cleared'],
    };
  }
  return {
    title: h.id,
    lines: [`Taxiway ${h.taxiway}`, 'Waiting place, not the runway'],
  };
}

/**
 * Describe the first ground-map feature under the pointer `(px, py)` in canvas pixels, or `null` if nothing matches.
 */
export function groundInfoAt(
  ap: Airport,
  map: GroundMap,
  frame: MapFrame,
  px: number,
  py: number,
): GroundInfo | null {
  const pxOf = (p: P2): Pt => toPx(ap, frame, p);
  const llPx = (ll: [number, number]): Pt => pxOf(llToGround(ap, ll));

  // 1. Stand (including unused) whose stop point is within 14 px, nearest one
  let bestStand: { stand: GroundStand; d: number } | null = null;
  for (const s of map.stands) {
    const sp = pxOf(s.stop);
    const d = Math.hypot(sp.x - px, sp.y - py);
    if (d <= STAND_RADIUS_PX && (bestStand === null || d < bestStand.d)) {
      bestStand = { stand: s, d };
    }
  }
  if (bestStand) return formatStand(bestStand.stand);

  // 2. Hold (runway or intermediate) whose line is within 10 px, nearest one
  let bestHold: { hold: GroundHold; d: number } | null = null;
  for (const h of map.holds) {
    const a = pxOf(h.a);
    const b = pxOf(h.b);
    const d = distToSegment(px, py, a.x, a.y, b.x, b.y);
    if (d <= HOLD_RADIUS_PX && (bestHold === null || d < bestHold.d)) {
      bestHold = { hold: h, d };
    }
  }
  if (bestHold) return formatHold(bestHold.hold);

  // 3. Taxiway with a ref within max(8 px, half its width in px), nearest one
  let bestTaxi: { t: GroundMap['json']['taxiways'][number]; d: number } | null = null;
  for (const t of map.json.taxiways) {
    if (!t.ref) continue;
    const d = distToPolyline(px, py, t.pts.map(llPx));
    const limit = Math.max(TAXIWAY_MIN_RADIUS_PX, (t.w * frame.scale) / 2);
    if (d <= limit && (bestTaxi === null || d < bestTaxi.d)) {
      bestTaxi = { t, d };
    }
  }
  if (bestTaxi) {
    const { t } = bestTaxi;
    const lines = [STATUS_LABEL[t.status], `About ${Math.round(t.w)} m wide`];
    if (t.measured) lines.push('Position measured from the official drawing');
    return { title: `Taxiway ${t.ref}`, lines };
  }

  // 4. Runway pavement within half its width
  {
    const { pavement } = map.json;
    const d = distToPolyline(px, py, pavement.pts.map(llPx));
    if (d <= (pavement.w * frame.scale) / 2) {
      const ids = ap.runways
        .map((r) => r.id)
        .sort()
        .join('/');
      const lenM = polylineLengthM(pavement.pts.map((pt) => llToGround(ap, pt)));
      const lenStr = (Math.round(lenM / 10) * 10).toLocaleString('en-US');
      const widthStr = Math.round(pavement.w).toLocaleString('en-US');
      return {
        title: `Runway ${ids}`,
        lines: [`${lenStr} m × ${widthStr} m paved`],
      };
    }
  }

  // 5. Named building containing the pointer
  for (const b of map.json.buildings) {
    if (!b.name) continue;
    if (pointInRing(px, py, b.ring.map(llPx))) {
      return { title: b.name, lines: [] };
    }
  }

  // 6. Area label within 30 px, nearest one
  let bestArea: { area: GroundMap['json']['areas'][number]; d: number } | null = null;
  for (const a of map.json.areas) {
    const apPx = llPx(a.p);
    const d = Math.hypot(apPx.x - px, apPx.y - py);
    if (d <= AREA_RADIUS_PX && (bestArea === null || d < bestArea.d)) {
      bestArea = { area: a, d };
    }
  }
  if (bestArea) {
    const { area } = bestArea;
    return { title: area.name, lines: area.note ? [area.note] : [] };
  }

  return null;
}
