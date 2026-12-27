/**
 * Kathmandu ground map: a 2D view of the airport (stands, taxiways, holds, runway) with a route check overlay.
 * Pure geometry first (no DOM), then a canvas renderer. Reads the ground map and airport data only.
 */
import { M_PER_NM, llToGround, type Airport } from '../core';
import { standSize, type GroundMap } from '../core/ground/map';
import type { P2, LatLon } from '../core/ground/graph';
import type { GroundScenery } from './groundscene';
import { drawPlane } from './planform';
import { UI_FONT } from './font';
import type { GroundMapPalette } from './groundPalette';

export interface MapFrame {
  w: number;
  h: number;
  /** Pixels per metre. */
  scale: number;
  /** Centre, in runway coordinates (metres). */
  cx: number;
  cy: number;
}

export interface GroundMapScene {
  ap: Airport;
  map: GroundMap;
  frame: MapFrame;
  from: string | null;
  to: string | null;
  route: readonly P2[] | null;
  /** Taxiway to highlight: its name and status, 'F|open'. */
  highlight: string | null;
  /** Painted ground (built once). */
  scenery?: GroundScenery;
  /** Example aircraft, drawn at true scale (nose position). */
  planes?: { p: P2 /* nose */; headingDeg: number; type: string }[];
  /** Colours for the active theme. */
  palette: GroundMapPalette;
  /** Theme name, so the cache redraws when it changes. */
  theme: string;
}

function landing(ap: Pick<Airport, 'config' | 'runways'>) {
  const r = ap.runways.find((rw) => rw.id === ap.config.landing);
  if (!r) throw new Error(`No runway ${ap.config.landing}`);
  return r;
}

function threshold(ap: Pick<Airport, 'config' | 'runways'>): P2 {
  const r = landing(ap);
  return { x: r.pos.x * M_PER_NM, z: -r.pos.y * M_PER_NM };
}

/** Ground point to runway coordinates: x along the landing runway toward the other end, y right of it (east positive). */
export function toRunway(ap: Pick<Airport, 'config' | 'runways'>, p: P2): { x: number; y: number } {
  const r = landing(ap);
  const thr = threshold(ap);
  const hdg = (r.heading * Math.PI) / 180;
  const dx = p.x - thr.x;
  const dz = p.z - thr.z;
  const s = Math.sin(hdg);
  const c = Math.cos(hdg);
  return { x: dx * s - dz * c, y: dx * c + dz * s };
}

/** Runway coordinates back to a ground point. */
export function fromRunway(ap: Pick<Airport, 'config' | 'runways'>, rxy: { x: number; y: number }): P2 {
  const r = landing(ap);
  const thr = threshold(ap);
  const hdg = (r.heading * Math.PI) / 180;
  const s = Math.sin(hdg);
  const c = Math.cos(hdg);
  return { x: thr.x + rxy.x * s + rxy.y * c, z: thr.z - rxy.x * c + rxy.y * s };
}

/** Ground point to canvas pixels. */
export function toPx(ap: Pick<Airport, 'config' | 'runways'>, f: MapFrame, p: P2): { x: number; y: number } {
  const r = toRunway(ap, p);
  return { x: f.w / 2 + (r.x - f.cx) * f.scale, y: f.h / 2 + (r.y - f.cy) * f.scale };
}

/** Canvas pixels to a ground point. */
export function fromPx(ap: Pick<Airport, 'config' | 'runways'>, f: MapFrame, px: number, py: number): P2 {
  const rx = f.cx + (px - f.w / 2) / f.scale;
  const ry = f.cy + (py - f.h / 2) / f.scale;
  return fromRunway(ap, { x: rx, y: ry });
}

function clampCentre(base: MapFrame, f: MapFrame): MapFrame {
  const baseHalfW = base.w / 2 / base.scale;
  const baseHalfH = base.h / 2 / base.scale;
  const viewHalfW = f.w / 2 / f.scale;
  const viewHalfH = f.h / 2 / f.scale;
  const slackX = Math.max(0, baseHalfW - viewHalfW);
  const slackY = Math.max(0, baseHalfH - viewHalfH);
  return {
    ...f,
    cx: Math.max(base.cx - slackX, Math.min(base.cx + slackX, f.cx)),
    cy: Math.max(base.cy - slackY, Math.min(base.cy + slackY, f.cy)),
  };
}

/** Fit the pavement, taxiways, stands and buildings in runway coordinates, with a margin of 60 m, 120 m at the runway ends. */
export function fitFrame(
  ap: Pick<Airport, 'config' | 'runways' | 'lat' | 'lon'>,
  map: GroundMap,
  w: number,
  h: number,
): MapFrame {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const add = (p: P2) => {
    const r = toRunway(ap, p);
    if (r.x < minX) minX = r.x;
    if (r.x > maxX) maxX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.y > maxY) maxY = r.y;
  };
  const addLl = (ll: LatLon) => add(llToGround(ap, ll));
  for (const p of map.json.pavement.pts) addLl(p);
  for (const pad of map.json.pads) for (const p of pad) addLl(p);
  for (const apron of map.json.aprons) for (const p of apron) addLl(p);
  for (const t of map.json.taxiways) for (const p of t.pts) addLl(p);
  for (const s of map.stands) {
    for (const p of s.pts) add(p);
    for (const p of s.out) add(p);
  }
  for (const b of map.json.buildings) for (const p of b.ring) addLl(p);
  for (const a of map.json.areas) addLl(a.p);
  const margin = 60;
  // more room at the ends, for the runway numbers
  minX -= margin * 2;
  maxX += margin * 2;
  minY -= margin;
  maxY += margin;
  const bw = Math.max(1, maxX - minX);
  const bh = Math.max(1, maxY - minY);
  const scale = Math.min(w / bw, h / bh);
  return { w, h, scale, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}

/** Zoom by k about a pixel (1 to 30 times the base scale), keeping the point under it in place. */
export function zoomFrame(base: MapFrame, f: MapFrame, k: number, px: number, py: number): MapFrame {
  const newScale = Math.max(base.scale, Math.min(base.scale * 30, f.scale * k));
  const rx = f.cx + (px - f.w / 2) / f.scale;
  const ry = f.cy + (py - f.h / 2) / f.scale;
  const cx = rx - (px - f.w / 2) / newScale;
  const cy = ry - (py - f.h / 2) / newScale;
  return clampCentre(base, { ...f, scale: newScale, cx, cy });
}

/** Fit the stands in play with a 120 m margin, never below the base scale. */
export function apronFrame(
  ap: Pick<Airport, 'config' | 'runways' | 'lat' | 'lon'>,
  map: GroundMap,
  base: MapFrame,
): MapFrame {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const add = (p: P2) => {
    const r = toRunway(ap, p);
    if (r.x < minX) minX = r.x;
    if (r.x > maxX) maxX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.y > maxY) maxY = r.y;
  };
  for (const s of map.stands) {
    if (s.unused) continue;
    for (const p of s.pts) add(p);
    for (const p of s.out) add(p);
  }
  if (!Number.isFinite(minX)) return base;
  const margin = 120;
  minX -= margin;
  maxX += margin;
  minY -= margin;
  maxY += margin;
  const bw = Math.max(1, maxX - minX);
  const bh = Math.max(1, maxY - minY);
  const scale = Math.max(base.scale, Math.min(base.w / bw, base.h / bh));
  const f: MapFrame = { w: base.w, h: base.h, scale, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
  return clampCentre(base, f);
}

/** A hold's line cut to the pavement it crosses (4 m over at each side): the map data draws some much longer. */
export function paintedHold(
  ap: Pick<Airport, 'lat' | 'lon'>,
  map: GroundMap,
  h: { a: P2; b: P2; taxiway: string },
): { a: P2; b: P2 } {
  const len = Math.hypot(h.b.x - h.a.x, h.b.z - h.a.z);
  if (len < 1) return { a: h.a, b: h.b };
  const u = { x: (h.b.x - h.a.x) / len, z: (h.b.z - h.a.z) / len };
  let from = Infinity;
  let to = -Infinity;
  for (const t of map.json.taxiways) {
    if (t.ref !== h.taxiway) continue;
    const pts = t.pts.map((p) => llToGround(ap, p));
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1]!;
      const d = { x: pts[i]!.x - p.x, z: pts[i]!.z - p.z };
      const den = u.x * d.z - u.z * d.x;
      const l = Math.hypot(d.x, d.z);
      if (l < 0.01 || Math.abs(den) / l < 0.3) continue;
      const v = { x: p.x - h.a.x, z: p.z - h.a.z };
      const s = (v.x * d.z - v.z * d.x) / den;
      const along = (v.x * u.z - v.z * u.x) / den;
      if (s < 0 || s > len || along < 0 || along > 1) continue;
      const half = t.w / 2 / (Math.abs(den) / l) + 4;
      from = Math.min(from, s - half);
      to = Math.max(to, s + half);
    }
  }
  if (from > to) return { a: h.a, b: h.b };
  from = Math.max(0, from);
  to = Math.min(len, to);
  return {
    a: { x: h.a.x + u.x * from, z: h.a.z + u.z * from },
    b: { x: h.a.x + u.x * to, z: h.a.z + u.z * to },
  };
}

/**
 * Pan by screen pixels, inside the base view. A frame that already lies outside it (frameBoth in groundview.ts)
 * may come back or stay, never go further out, so the map doesn't jump at the first drag.
 */
export function panFrame(base: MapFrame, f: MapFrame, dx: number, dy: number): MapFrame {
  const to = { ...f, cx: f.cx - dx / f.scale, cy: f.cy - dy / f.scale };
  const inside = clampCentre(base, to);
  const between = (v: number, a: number, b: number) => Math.max(Math.min(a, b), Math.min(Math.max(a, b), v));
  return { ...to, cx: between(to.cx, inside.cx, f.cx), cy: between(to.cy, inside.cy, f.cy) };
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const abx = bx - ax;
  const aby = by - ay;
  const l2 = abx * abx + aby * aby;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / l2)) : 0;
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

/** The stand (by its stop) or RUNWAY hold nearest the click within `reach` px. Unused stands and intermediate holds are not picked. */
export function pickStandOrHold(
  ap: Pick<Airport, 'config' | 'runways'>,
  map: GroundMap,
  f: MapFrame,
  px: number,
  py: number,
  reach = 14,
): { kind: 'stand' | 'hold'; id: string } | null {
  let best: { kind: 'stand' | 'hold'; id: string; d: number } | null = null;
  for (const s of map.stands) {
    if (s.unused) continue;
    const sp = toPx(ap, f, s.stop);
    const d = Math.hypot(sp.x - px, sp.y - py);
    if (d <= reach && (best === null || d < best.d)) best = { kind: 'stand', id: s.id, d };
  }
  for (const h of map.holds) {
    if (h.kind !== 'runway') continue;
    const a = toPx(ap, f, h.a);
    const b = toPx(ap, f, h.b);
    const d = distToSegment(px, py, a.x, a.y, b.x, b.y);
    if (d <= reach && (best === null || d < best.d)) best = { kind: 'hold', id: h.id, d };
  }
  if (best === null) return null;
  return { kind: best.kind, id: best.id };
}

function overlaps(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
  gap: number,
): boolean {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
}

/** Place labels in order: try the position, then 14 px above, below, right, left; drop if none is free. */
export function placeLabels<T extends { x: number; y: number; w: number; h: number }>(
  items: readonly T[],
): T[] {
  const placed: T[] = [];
  const offsets: [number, number][] = [
    [0, 0],
    [0, -14],
    [0, 14],
    [14, 0],
    [-14, 0],
  ];
  for (const it of items) {
    let found = false;
    for (const [ox, oy] of offsets) {
      const box = { ...it, x: it.x + ox, y: it.y + oy } as T;
      if (!placed.some((p) => overlaps(p, box, 2))) {
        placed.push(box);
        found = true;
        break;
      }
    }
    if (!found) continue;
  }
  return placed;
}

/**
 * How much the map says at a zoom (px per metre). Far: taxiway letters and one name per group of stands. Mid: every
 * stand's number. Near: the names of the holds and everything else; a stand's size from 1.5 px/m.
 */
export type Detail = 'far' | 'mid' | 'near';
export const detailAt = (scale: number): Detail => (scale < 0.45 ? 'far' : scale < 0.9 ? 'mid' : 'near');

/** One name for all the stands of an area in play, at their middle: "Bays 1–11". */
export function standGroups(map: GroundMap): { text: string; p: P2 }[] {
  const areas = new Map<string, GroundMap['stands']>();
  for (const s of map.stands) if (!s.unused) areas.set(s.area, [...(areas.get(s.area) ?? []), s]);
  return [...areas.values()].map((list) => {
    const letter = /^[A-Z]*/.exec(list[0]!.id)![0];
    const nums = list.map((s) => Number(s.id.slice(letter.length))).sort((a, b) => a - b);
    const [lo, hi] = [nums[0]!, nums[nums.length - 1]!];
    // "D1–D17" would promise the ones between that are not there
    const whole = hi - lo + 1 === nums.length;
    return {
      text: whole ? `${letter ? '' : 'Bays '}${letter}${lo}–${letter}${hi}` : `${letter} stands`,
      p: {
        x: list.reduce((n, s) => n + s.stop.x, 0) / list.length,
        z: list.reduce((n, s) => n + s.stop.z, 0) / list.length,
      },
    };
  });
}

interface Label {
  id: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  bg?: string;
  border?: string;
  radius?: number;
  font?: string;
  align?: CanvasTextAlign;
  baseline?: CanvasTextBaseline;
  sub?: string;
  subColor?: string;
  priority: number;
}

function polyPoints(
  ap: Pick<Airport, 'lat' | 'lon' | 'config' | 'runways'>,
  f: MapFrame,
  ring: LatLon[],
): { x: number; y: number }[] {
  return ring.map((ll) => toPx(ap, f, llToGround(ap, ll)));
}

function strokePolyline(g: CanvasRenderingContext2D, pts: { x: number; y: number }[]) {
  if (pts.length === 0) return;
  g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
  g.stroke();
}

function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function polylineLength(pts: { x: number; y: number }[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1]!, pts[i]!);
  return s;
}

function pointAlong(pts: { x: number; y: number }[], t: number): { x: number; y: number; angle: number } {
  // t in [0,1] along total length
  const total = polylineLength(pts);
  let target = total * t;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d = dist(a, b);
    if (d >= target || i === pts.length - 1) {
      const r = d ? target / d : 0;
      return { x: a.x + (b.x - a.x) * r, y: a.y + (b.y - a.y) * r, angle: Math.atan2(b.y - a.y, b.x - a.x) };
    }
    target -= d;
  }
  const a = pts[0] ?? { x: 0, y: 0 };
  const b = pts[pts.length - 1] ?? a;
  return { x: a.x, y: a.y, angle: Math.atan2(b.y - a.y, b.x - a.x) };
}

function drawArrowHead(g: CanvasRenderingContext2D, x: number, y: number, angle: number, size: number) {
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(x - size * Math.cos(angle - 0.4), y - size * Math.sin(angle - 0.4));
  g.lineTo(x - size * Math.cos(angle + 0.4), y - size * Math.sin(angle + 0.4));
  g.closePath();
  g.fill();
}

// font is UI_FONT from ./font

/** Draws the ground map into a canvas; cached and redrawn only when the scene changes. */
export class GroundMapView {
  private lastKey = '';

  constructor(private canvas: HTMLCanvasElement) {}

  draw(scene: GroundMapScene): void {
    const c = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const w = scene.frame.w;
    const h = scene.frame.h;
    if (!w || !h) return;
    const W = Math.round(w * dpr);
    const H = Math.round(h * dpr);
    if (c.width !== W || c.height !== H) {
      c.width = W;
      c.height = H;
    }
    const key = JSON.stringify({
      W,
      H,
      dpr,
      f: scene.frame,
      from: scene.from,
      to: scene.to,
      highlight: scene.highlight,
      routeN: scene.route?.length ?? 0,
      routeLast: scene.route ? scene.route[scene.route.length - 1] : null,
      routeFirst: scene.route ? scene.route[0] : null,
      ap: scene.ap.icao,
      planes: scene.planes?.map((p) => [p.p.x, p.p.z, p.headingDeg, p.type]) ?? null,
      scenery: !!scene.scenery,
      theme: scene.theme,
    });
    if (key === this.lastKey) return;
    this.lastKey = key;

    const pal = scene.palette;
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.fillStyle = pal.bg;
    g.fillRect(0, 0, w, h);

    const ap = scene.ap;
    const map = scene.map;
    const f = scene.frame;
    const p2 = (p: P2) => toPx(ap, f, p);

    if (scene.scenery) {
      scene.scenery.draw(g, f, dpr, pal);
    }

    // runway end labels "02" and "20" just outside its two ends
    {
      g.save();
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const pts = polyPoints(ap, f, map.json.pavement.pts);
      if (pts.length >= 2) {
        const a = pts[0]!;
        const b = pts[pts.length - 1]!;
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        g.fillStyle = pal.labelText;
        g.font = `bold 12px ${UI_FONT}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        const off = 18;
        g.fillText('02', a.x - Math.cos(ang) * off, a.y - Math.sin(ang) * off);
        g.fillText('20', b.x + Math.cos(ang) * off, b.y + Math.sin(ang) * off);
      }
      g.restore();
    }

    // highlighted taxiway
    if (scene.highlight) {
      g.save();
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.strokeStyle = pal.highlight;
      g.lineWidth = Math.max(4, 10 * f.scale);
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.setLineDash([]);
      for (const t of map.json.taxiways) {
        if (`${t.ref}|${t.status}` !== scene.highlight) continue;
        strokePolyline(g, polyPoints(ap, f, t.pts));
      }
      g.restore();
    }

    // example aircraft (above ground, below route)
    if (scene.planes && detailAt(f.scale) !== 'far') {
      g.save();
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (const pl of scene.planes) {
        const at = p2(pl.p);
        const r = toRunway(ap, pl.p);
        const hrad = (pl.headingDeg * Math.PI) / 180;
        const d = toRunway(ap, { x: pl.p.x + Math.sin(hrad) * 10, z: pl.p.z - Math.cos(hrad) * 10 });
        const ang = Math.atan2(d.y - r.y, d.x - r.x);
        drawPlane(g, f, at, ang, pl.type, pal.planeExample, pal.planeOutline, pal.planeDetail);
      }
      g.restore();
    }

    // route overlay
    if (scene.route && scene.route.length > 1) {
      g.save();
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const pts = scene.route.map(p2);
      g.strokeStyle = pal.route;
      g.lineWidth = 4;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.setLineDash([]);
      strokePolyline(g, pts);
      // arrow head at end
      const a = pts[pts.length - 2]!;
      const b = pts[pts.length - 1]!;
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      g.fillStyle = pal.routeArrow;
      drawArrowHead(g, b.x, b.y, ang, 10);
      g.restore();
    }

    // labels
    g.save();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawLabels(g, scene);
    // north arrow and scale bar
    this.drawNorth(g, scene);
    this.drawScaleBar(g, scene);
    g.restore();
  }

  private drawLabels(g: CanvasRenderingContext2D, scene: GroundMapScene): void {
    const ap = scene.ap;
    const map = scene.map;
    const f = scene.frame;
    const p2 = (p: P2) => toPx(ap, f, p);
    const ll = (pt: LatLon) => toPx(ap, f, llToGround(ap, pt));
    const pal = scene.palette;
    const labels: Label[] = [];
    const detail = detailAt(f.scale);
    // hold names stand beside the right-hand end of the painted line, not on it
    const holdEnd = (h: { a: P2; b: P2; taxiway: string }) => {
      const line = paintedHold(ap, map, h);
      const [a, b] = [p2(line.a), p2(line.b)];
      return a.x > b.x ? a : b;
    };

    g.font = `11px ${UI_FONT}`;
    const measure = (text: string, font?: string) => {
      g.font = font ?? `11px ${UI_FONT}`;
      return g.measureText(text).width;
    };

    // selected stand and hold first (priority 0)
    if (scene.from) {
      const s = map.stands.find((x) => x.id === scene.from);
      if (s) {
        const pos = p2(s.stop);
        const dir = standLabelOffset(ap, f, s.stop, s.headingDeg);
        const text = f.scale >= 1.5 ? `${s.id} · ${standSize(s)}` : s.id;
        const w = measure(text) + 8;
        labels.push({
          id: `stand:${s.id}`,
          text,
          x: pos.x + dir.x + (dir.x / Math.hypot(dir.x, dir.y)) * Math.max(0, w / 2 - 12) - w / 2, // clear of the nose
          y: pos.y + dir.y - 7,
          w,
          h: 14,
          color: pal.labelSelectedText,
          bg: pal.labelSelectedBg,
          border: pal.labelSelectedBorder,
          radius: 3,
          priority: 0,
        });
      }
    }
    if (scene.to) {
      const h = map.holds.find((x) => x.id === scene.to);
      if (h) {
        const end = holdEnd(h);
        const text = `Hold ${h.id}`;
        const w = measure(text, `bold 11px ${UI_FONT}`) + 8;
        labels.push({
          id: `hold:${h.id}`,
          text,
          x: end.x + 7,
          y: end.y - 7,
          w,
          h: 14,
          color: pal.labelHoldText,
          bg: pal.labelHoldBg,
          font: `bold 11px ${UI_FONT}`,
          priority: 0,
        });
      }
    }

    const holdMids = map.holds.map((h) => p2({ x: (h.a.x + h.b.x) / 2, z: (h.a.z + h.b.z) / 2 }));

    // taxiway names
    const taxiGroups = new Map<string, { name: string; status: string; pts: LatLon[]; lenM: number }[]>();
    for (const t of map.json.taxiways) {
      if (!t.ref) continue;
      const key = `${t.ref}|${t.status}`;
      let lenM = 0;
      const gpts = t.pts.map((pt) => llToGround(ap, pt));
      for (let i = 1; i < gpts.length; i++)
        lenM += Math.hypot(gpts[i]!.x - gpts[i - 1]!.x, gpts[i]!.z - gpts[i - 1]!.z);
      const list = taxiGroups.get(key) ?? [];
      list.push({ name: t.ref, status: t.status, pts: t.pts, lenM });
      taxiGroups.set(key, list);
    }
    for (const [key, list] of taxiGroups) {
      // short connectors (U1) only when there is room
      if (detail === 'far' && list[0]!.name.length > 1) continue;
      list.sort((a, b) => b.lenM - a.lenM);
      const open = list[0]!.status === 'open';
      const color = open ? pal.labelTaxiOpen : pal.labelTaxiClosed;
      const drawOne = (tg: { name: string; status: string; pts: LatLon[]; lenM: number }, suffix: string) => {
        const pts = polyPoints(ap, f, tg.pts);
        // as near the middle as it can be without covering a hold
        const clear = (t: number) => {
          const p = pointAlong(pts, t);
          return holdMids.every((m) => Math.hypot(m.x - p.x, m.y - p.y) > 18);
        };
        const mid = pointAlong(pts, [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8].find(clear) ?? 0.5);
        const text = tg.name;
        const w = measure(text, `bold 11px ${UI_FONT}`) + 10;
        labels.push({
          id: `tw:${key}:${suffix}`,
          text,
          x: mid.x - w / 2,
          y: mid.y - 7,
          w,
          h: 16,
          color,
          bg: pal.labelBg,
          radius: 3,
          font: `bold 11px ${UI_FONT}`,
          priority: 1,
        });
      };
      // representative
      drawOne(list[0]!, 'rep');
      // repetition when zoomed in past 0.9 px/m
      if (f.scale >= 0.9) {
        for (let i = 1; i < list.length; i++) {
          const tg = list[i]!;
          if (tg.lenM < 160) continue;
          // at most once every 400 m: place labels along this line
          const count = Math.max(1, Math.floor(tg.lenM / 400));
          for (let k = 0; k < count; k++) {
            const t = count === 1 ? 0.5 : (k + 1) / (count + 1);
            const pts = polyPoints(ap, f, tg.pts);
            const mid = pointAlong(pts, t);
            const text = tg.name;
            const w = measure(text, `bold 11px ${UI_FONT}`) + 10;
            labels.push({
              id: `tw:${key}:${i}:${k}`,
              text,
              x: mid.x - w / 2,
              y: mid.y - 7,
              w,
              h: 16,
              color,
              bg: pal.labelBg,
              radius: 3,
              font: `bold 11px ${UI_FONT}`,
              priority: 1,
            });
          }
        }
      }
    }

    // runway holds: further out the red bar beside the taxiway's letter says enough
    for (const h of detail === 'near' ? map.holds : []) {
      if (h.kind !== 'runway') continue;
      if (scene.to === h.id) continue; // already added as selected
      const end = holdEnd(h);
      const text = `Hold ${h.id}`;
      const w = measure(text) + 6;
      labels.push({
        id: `hold:${h.id}`,
        text,
        x: end.x + 7,
        y: end.y - 7,
        w,
        h: 14,
        color: pal.labelHoldRunway,
        bg: pal.labelBg,
        radius: 3,
        priority: 2,
      });
    }

    // intermediate holds
    for (const h of detail === 'near' ? map.holds : []) {
      if (h.kind !== 'intermediate') continue;
      const end = holdEnd(h);
      const text = h.id;
      const w = measure(text) + 6;
      labels.push({
        id: `hold:${h.id}`,
        text,
        x: end.x + 7,
        y: end.y - 7,
        w,
        h: 14,
        color: pal.labelHoldIntermediate,
        bg: pal.labelBg,
        radius: 3,
        priority: 3,
      });
    }

    // stands: one name per group from far, then every number
    if (detail === 'far')
      for (const gr of standGroups(map)) {
        const pos = p2(gr.p);
        const w = measure(gr.text) + 4;
        labels.push({
          id: `group:${gr.text}`,
          text: gr.text,
          x: pos.x - w / 2,
          y: pos.y - 2,
          w,
          h: 13,
          color: pal.labelStand,
          priority: 4,
        });
      }
    for (const s of detail === 'far' ? [] : map.stands) {
      if (scene.from === s.id || (s.unused && detail !== 'near')) continue;
      const pos = p2(s.stop);
      const dir = standLabelOffset(ap, f, s.stop, s.headingDeg);
      const text = f.scale >= 1.5 ? `${s.id} · ${standSize(s)}` : s.id;
      const w = measure(text) + 8;
      labels.push({
        id: `stand:${s.id}`,
        text,
        x: pos.x + dir.x + (dir.x / Math.hypot(dir.x, dir.y)) * Math.max(0, w / 2 - 12) - w / 2, // clear of the nose
        y: pos.y + dir.y - 7,
        w,
        h: 14,
        color: s.unused ? pal.labelStandUnused : pal.labelStand,
        priority: 4,
      });
    }

    // areas
    for (const a of map.json.areas) {
      if (detail !== 'near' && a.minor) continue;
      const pos = ll(a.p);
      const text = a.name;
      const w = Math.max(measure(text), a.note ? measure(a.note, `11px ${UI_FONT}`) : 0) + 4;
      labels.push({
        id: `area:${a.name}`,
        text,
        x: pos.x - w / 2,
        y: pos.y - 6,
        w,
        h: a.note && f.scale >= 0.35 ? 26 : 13,
        color: pal.labelArea,
        priority: 5,
        sub: a.note && f.scale >= 0.35 ? a.note : undefined,
        subColor: pal.labelArea,
      });
    }

    // buildings (name when 40 px or wider)
    for (const b of map.json.buildings) {
      if (!b.name) continue;
      const ring = polyPoints(ap, f, b.ring);
      const xs = ring.map((p) => p.x);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const width = maxX - minX;
      if (width < 40) continue;
      const ys = ring.map((p) => p.y);
      const cx = (minX + maxX) / 2;
      const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      const text = b.name;
      const w = measure(text) + 4;
      labels.push({
        id: `bld:${b.name}`,
        text,
        x: cx - w / 2,
        y: cy - 6,
        w,
        h: 13,
        color: pal.labelBuilding,
        priority: 6,
      });
    }

    // Place in priority order (stable). placeLabels keeps first.
    labels.sort((a, b) => a.priority - b.priority);
    const placed = placeLabels(labels);

    // draw placed labels
    for (const l of placed) {
      if (l.bg) {
        g.fillStyle = l.bg;
        const r = l.radius ?? 0;
        if (r > 0) {
          roundRect(g, l.x - 2, l.y - 1, l.w, l.h + (l.sub ? 2 : 0), r);
          g.fill();
        } else {
          g.fillRect(l.x - 2, l.y - 1, l.w, l.h);
        }
        if (l.border) {
          g.strokeStyle = l.border;
          g.lineWidth = 1;
          roundRect(g, l.x - 2, l.y - 1, l.w, l.h + (l.sub ? 2 : 0), r);
          g.stroke();
        }
      }
      g.fillStyle = l.color;
      g.font = l.font ?? `11px ${UI_FONT}`;
      g.textAlign = 'left';
      g.textBaseline = 'top';
      if (!l.bg) {
        // a dark edge keeps it readable on any ground
        g.strokeStyle = pal.labelOutline;
        g.lineWidth = 3;
        g.lineJoin = 'round';
        g.strokeText(l.text, l.x, l.y + 1);
      }
      g.fillText(l.text, l.x, l.y + 1);
      if (l.sub) {
        if (!l.bg) g.strokeText(l.sub, l.x, l.y + 13);
        g.fillStyle = l.subColor ?? l.color;
        g.font = `11px ${UI_FONT}`;
        g.fillText(l.sub, l.x, l.y + 13);
      }
    }
  }

  private drawNorth(g: CanvasRenderingContext2D, scene: GroundMapScene): void {
    const r = landing(scene.ap);
    const hdg = (r.heading * Math.PI) / 180;
    // north in runway coords is (cos(hdg), -sin(hdg)), screen delta = (cos(hdg), -sin(hdg)) * len
    const len = 28;
    const ox = 28;
    const oy = 34;
    const nx = Math.cos(hdg) * len;
    const ny = -Math.sin(hdg) * len;
    const pal = scene.palette;
    g.save();
    g.strokeStyle = pal.north;
    g.fillStyle = pal.north;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(ox, oy);
    g.lineTo(ox + nx, oy + ny);
    g.stroke();
    drawArrowHead(g, ox + nx, oy + ny, Math.atan2(ny, nx), 7);
    g.font = `bold 11px ${UI_FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'bottom';
    g.fillText('N', ox + nx, oy + ny - 6);
    g.restore();
  }

  private drawScaleBar(g: CanvasRenderingContext2D, scene: GroundMapScene): void {
    const f = scene.frame;
    const candidates = [100, 200, 500, 50, 1000, 2000];
    let best = candidates[0]!;
    let bestScore = Infinity;
    for (const m of candidates) {
      const px = m * f.scale;
      const score = px >= 60 && px <= 180 ? 0 : Math.min(Math.abs(px - 60), Math.abs(px - 180));
      if (
        score < bestScore ||
        (score === bestScore && Math.abs(m * f.scale - 120) < Math.abs(best * f.scale - 120))
      ) {
        bestScore = score;
        best = m;
      }
    }
    // Prefer one in range
    const inRange = candidates.filter((m) => m * f.scale >= 60 && m * f.scale <= 180);
    const m = inRange.length
      ? inRange.sort((a, b) => Math.abs(a * f.scale - 120) - Math.abs(b * f.scale - 120))[0]!
      : best;
    const pxLen = m * f.scale;
    const x = 16;
    const y = f.h - 18;
    const pal = scene.palette;
    g.save();
    g.strokeStyle = pal.scale;
    g.fillStyle = pal.scale;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + pxLen, y);
    g.moveTo(x, y - 4);
    g.lineTo(x, y + 4);
    g.moveTo(x + pxLen, y - 4);
    g.lineTo(x + pxLen, y + 4);
    g.stroke();
    g.font = `11px ${UI_FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'bottom';
    g.fillText(`${m} m`, x + pxLen / 2, y - 4);
    g.restore();
  }
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + rr, y);
  g.arcTo(x + w, y, x + w, y + h, rr);
  g.arcTo(x + w, y + h, x, y + h, rr);
  g.arcTo(x, y + h, x, y, rr);
  g.arcTo(x, y, x + w, y, rr);
  g.closePath();
}

function standLabelOffset(
  ap: Pick<Airport, 'config' | 'runways'>,
  f: MapFrame,
  stop: P2,
  headingDeg: number,
): { x: number; y: number } {
  // 8 m beyond the stop point, ahead of the nose (in heading direction).
  const hrad = (headingDeg * Math.PI) / 180;
  const ahead = { x: stop.x + Math.sin(hrad) * 8, z: stop.z - Math.cos(hrad) * 8 };
  const a = toRunway(ap, ahead);
  const b = toRunway(ap, stop);
  return { x: (a.x - b.x) * f.scale, y: (a.y - b.y) * f.scale };
}
