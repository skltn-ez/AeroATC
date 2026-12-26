/**
 * Kathmandu ground map: a 2D view of the airport (stands, taxiways, holds, runway) with a route check overlay.
 * Pure geometry first (no DOM), then a canvas renderer. Reads the ground map and airport data only.
 */
import { M_PER_NM, llToGround, type Airport } from '../core';
import type { GroundMap } from '../core/ground/map';
import type { P2, LatLon } from '../core/ground/graph';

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

/** Zoom by k about a pixel (1 to 12 times the base scale), keeping the point under it in place. */
export function zoomFrame(base: MapFrame, f: MapFrame, k: number, px: number, py: number): MapFrame {
  const newScale = Math.max(base.scale, Math.min(base.scale * 12, f.scale * k));
  const rx = f.cx + (px - f.w / 2) / f.scale;
  const ry = f.cy + (py - f.h / 2) / f.scale;
  const cx = rx - (px - f.w / 2) / newScale;
  const cy = ry - (py - f.h / 2) / newScale;
  return clampCentre(base, { ...f, scale: newScale, cx, cy });
}

/** Pan by screen pixels. */
export function panFrame(base: MapFrame, f: MapFrame, dx: number, dy: number): MapFrame {
  return clampCentre(base, { ...f, cx: f.cx - dx / f.scale, cy: f.cy - dy / f.scale });
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const abx = bx - ax;
  const aby = by - ay;
  const l2 = abx * abx + aby * aby;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / l2)) : 0;
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

/** The stand (by its stop) or RUNWAY hold nearest the click within 14 px. Unused stands and intermediate holds are not picked. */
export function pickStandOrHold(
  ap: Pick<Airport, 'config' | 'runways'>,
  map: GroundMap,
  f: MapFrame,
  px: number,
  py: number,
): { kind: 'stand' | 'hold'; id: string } | null {
  let best: { kind: 'stand' | 'hold'; id: string; d: number } | null = null;
  for (const s of map.stands) {
    if (s.unused) continue;
    const sp = toPx(ap, f, s.stop);
    const d = Math.hypot(sp.x - px, sp.y - py);
    if (d <= 14 && (best === null || d < best.d)) best = { kind: 'stand', id: s.id, d };
  }
  for (const h of map.holds) {
    if (h.kind !== 'runway') continue;
    const a = toPx(ap, f, h.a);
    const b = toPx(ap, f, h.b);
    const d = distToSegment(px, py, a.x, a.y, b.x, b.y);
    if (d <= 14 && (best === null || d < best.d)) best = { kind: 'hold', id: h.id, d };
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

interface Label {
  id: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  bg?: string;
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

function fillPolygon(g: CanvasRenderingContext2D, rings: { x: number; y: number }[][]) {
  g.beginPath();
  for (const ring of rings) {
    ring.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
    g.closePath();
  }
  g.fill('evenodd');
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

const FONT = '"Atkinson Hyperlegible Mono Variable", ui-monospace, monospace';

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
    });
    if (key === this.lastKey) return;
    this.lastKey = key;

    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#0a0f1a';
    g.fillRect(0, 0, w, h);

    const ap = scene.ap;
    const map = scene.map;
    const f = scene.frame;
    const p2 = (p: P2) => toPx(ap, f, p);

    // aprons
    g.fillStyle = '#182131';
    for (const apron of map.json.aprons) fillPolygon(g, [polyPoints(ap, f, apron)]);

    // buildings
    for (const b of map.json.buildings) {
      const ring = polyPoints(ap, f, b.ring);
      g.fillStyle = '#2b3850';
      fillPolygon(g, [ring]);
    }

    // pads (turning loops) and open taxiways as rounded lines of real width, at least 2 px
    g.strokeStyle = '#33415a';
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (const pad of map.json.pads) {
      g.lineWidth = Math.max(2, 23 * f.scale);
      strokePolyline(g, polyPoints(ap, f, pad));
    }
    for (const t of map.json.taxiways) {
      if (t.status !== 'open') continue;
      g.lineWidth = Math.max(2, t.w * f.scale);
      strokePolyline(g, polyPoints(ap, f, t.pts));
    }

    // runway pavement
    {
      const pts = polyPoints(ap, f, map.json.pavement.pts);
      g.strokeStyle = '#5a6a84';
      g.lineCap = 'butt';
      g.lineJoin = 'round';
      g.lineWidth = Math.max(2, map.json.pavement.w * f.scale);
      strokePolyline(g, pts);
      // runway end labels "02" and "20" just outside its two ends
      if (pts.length >= 2) {
        const a = pts[0]!;
        const b = pts[pts.length - 1]!;
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        g.fillStyle = '#c7d0de';
        g.font = `bold 12px ${FONT}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        const off = 18;
        g.fillText('02', a.x - Math.cos(ang) * off, a.y - Math.sin(ang) * off);
        g.fillText('20', b.x + Math.cos(ang) * off, b.y + Math.sin(ang) * off);
      }
    }

    // thin centreline on open taxiways, at scale 0.5 px/m and above
    if (f.scale >= 0.5) {
      g.save();
      g.strokeStyle = '#c9a227';
      g.lineWidth = 1;
      g.lineCap = 'round';
      g.setLineDash([]);
      for (const t of map.json.taxiways) {
        if (t.status !== 'open') continue;
        strokePolyline(g, polyPoints(ap, f, t.pts));
      }
      g.restore();
    }

    // closed taxiways: outline with small red crosses every 40 m
    for (const t of map.json.taxiways) {
      if (t.status !== 'closed') continue;
      const pts = polyPoints(ap, f, t.pts);
      g.save();
      g.strokeStyle = '#ff8a80';
      g.lineWidth = 1.5;
      g.setLineDash([]);
      g.lineCap = 'round';
      strokePolyline(g, pts);
      // crosses every 40 m
      const gpts = t.pts.map((pt) => llToGround(ap, pt));
      let acc = 0;
      let next = 20;
      for (let i = 1; i < gpts.length; i++) {
        const a = gpts[i - 1]!;
        const b = gpts[i]!;
        const seg = Math.hypot(b.x - a.x, b.z - a.z);
        while (next <= acc + seg) {
          const r = (next - acc) / seg;
          const p = p2({ x: a.x + (b.x - a.x) * r, z: a.z + (b.z - a.z) * r });
          const s = 3;
          g.beginPath();
          g.moveTo(p.x - s, p.y - s);
          g.lineTo(p.x + s, p.y + s);
          g.moveTo(p.x + s, p.y - s);
          g.lineTo(p.x - s, p.y + s);
          g.stroke();
          next += 40;
        }
        acc += seg;
      }
      g.restore();
    }

    // works taxiways: dashed amber outline
    for (const t of map.json.taxiways) {
      if (t.status !== 'works') continue;
      const pts = polyPoints(ap, f, t.pts);
      g.save();
      g.strokeStyle = '#e0a03a';
      g.lineWidth = 1.5;
      g.setLineDash([6, 4]);
      g.lineCap = 'round';
      strokePolyline(g, pts);
      g.restore();
    }

    // highlighted taxiway
    if (scene.highlight) {
      g.save();
      g.strokeStyle = 'rgba(92, 200, 255, 0.4)';
      g.lineWidth = Math.max(4, 10 * f.scale);
      g.lineCap = 'round';
      g.setLineDash([]);
      for (const t of map.json.taxiways) {
        if (`${t.ref}|${t.status}` !== scene.highlight) continue;
        strokePolyline(g, polyPoints(ap, f, t.pts));
      }
      g.restore();
    }

    // holds
    for (const h of map.holds) {
      const a = p2(h.a);
      const b = p2(h.b);
      g.save();
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      if (h.kind === 'runway') {
        g.strokeStyle = '#ff6b6b';
        g.lineWidth = 3;
        g.setLineDash([]);
      } else {
        g.strokeStyle = '#f2c94c';
        g.lineWidth = 2;
        g.setLineDash([5, 4]);
      }
      g.stroke();
      g.restore();
    }

    // stands: last 25 m yellow (or grey for unused) and the id
    for (const s of map.stands) {
      const color = s.unused ? '#5d6a80' : '#c9a227';
      const pts = s.pts;
      // draw last 25m
      let remain = 25;
      const tail: P2[] = [pts[pts.length - 1]!];
      for (let i = pts.length - 1; i > 0 && remain > 0; i--) {
        const a = pts[i]!;
        const b = pts[i - 1]!;
        const d = Math.hypot(a.x - b.x, a.z - b.z);
        if (d >= remain) {
          const r = remain / d;
          tail.push({ x: a.x + (b.x - a.x) * r, z: a.z + (b.z - a.z) * r });
          remain = 0;
        } else {
          tail.push(b);
          remain -= d;
        }
      }
      tail.reverse();
      g.save();
      g.strokeStyle = color;
      g.lineWidth = 2;
      g.lineCap = 'round';
      g.setLineDash([]);
      strokePolyline(g, tail.map(p2));
      g.restore();
    }

    // route overlay
    if (scene.route && scene.route.length > 1) {
      const pts = scene.route.map(p2);
      g.save();
      g.strokeStyle = '#5cc8ff';
      g.lineWidth = 4;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.setLineDash([]);
      strokePolyline(g, pts);
      // arrow head at end
      const a = pts[pts.length - 2]!;
      const b = pts[pts.length - 1]!;
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      g.fillStyle = '#5cc8ff';
      drawArrowHead(g, b.x, b.y, ang, 10);
      g.restore();
    }

    // labels
    this.drawLabels(g, scene);
    // north arrow and scale bar
    this.drawNorth(g, scene);
    this.drawScaleBar(g, scene);
  }

  private drawLabels(g: CanvasRenderingContext2D, scene: GroundMapScene): void {
    const ap = scene.ap;
    const map = scene.map;
    const f = scene.frame;
    const p2 = (p: P2) => toPx(ap, f, p);
    const ll = (pt: LatLon) => toPx(ap, f, llToGround(ap, pt));
    const labels: Label[] = [];

    g.font = `11px ${FONT}`;
    const measure = (text: string, font?: string) => {
      g.font = font ?? `11px ${FONT}`;
      return g.measureText(text).width;
    };

    // selected stand and hold first (priority 0)
    if (scene.from) {
      const s = map.stands.find((x) => x.id === scene.from);
      if (s) {
        const pos = p2(s.stop);
        const text = s.id;
        const w = measure(text) + 6;
        labels.push({
          id: `stand:${s.id}`,
          text,
          x: pos.x - w / 2,
          y: pos.y - 18,
          w,
          h: 14,
          color: '#ffe08a',
          bg: '#3a2f10',
          priority: 0,
        });
      }
    }
    if (scene.to) {
      const h = map.holds.find((x) => x.id === scene.to);
      if (h) {
        const mid = p2({ x: (h.a.x + h.b.x) / 2, z: (h.a.z + h.b.z) / 2 });
        const text = `Hold ${h.id}`;
        const w = measure(text, `bold 11px ${FONT}`) + 6;
        labels.push({
          id: `hold:${h.id}`,
          text,
          x: mid.x + 6,
          y: mid.y - 6,
          w,
          h: 14,
          color: '#000',
          bg: '#f2c94c',
          font: `bold 11px ${FONT}`,
          priority: 0,
        });
      }
    }

    // taxiway names (one box per name and status) at middle of longest line
    const taxiGroups = new Map<string, { name: string; status: string; pts: LatLon[]; len: number }>();
    for (const t of map.json.taxiways) {
      if (!t.ref) continue;
      const key = `${t.ref}|${t.status}`;
      let len = 0;
      const gpts = t.pts.map((pt) => llToGround(ap, pt));
      for (let i = 1; i < gpts.length; i++)
        len += Math.hypot(gpts[i]!.x - gpts[i - 1]!.x, gpts[i]!.z - gpts[i - 1]!.z);
      const prev = taxiGroups.get(key);
      if (!prev || len > prev.len) taxiGroups.set(key, { name: t.ref, status: t.status, pts: t.pts, len });
    }
    for (const [, tg] of taxiGroups) {
      const pts = polyPoints(ap, f, tg.pts);
      const mid = pointAlong(pts, 0.5);
      const text = tg.name;
      const w = measure(text, `bold 11px ${FONT}`) + 8;
      const open = tg.status === 'open';
      labels.push({
        id: `tw:${tg.name}:${tg.status}`,
        text,
        x: mid.x - w / 2,
        y: mid.y - 7,
        w,
        h: 14,
        color: open ? '#000000' : '#d0d0d0',
        bg: open ? '#f2c94c' : '#555e6b',
        font: `bold 11px ${FONT}`,
        priority: 1,
      });
    }

    // runway holds
    for (const h of map.holds) {
      if (h.kind !== 'runway') continue;
      if (scene.to === h.id) continue; // already added as selected
      const mid = p2({ x: (h.a.x + h.b.x) / 2, z: (h.a.z + h.b.z) / 2 });
      const text = `Hold ${h.id}`;
      const w = measure(text) + 6;
      labels.push({
        id: `hold:${h.id}`,
        text,
        x: mid.x + 6,
        y: mid.y - 6,
        w,
        h: 14,
        color: '#ffb3b3',
        priority: 2,
      });
    }

    // intermediate holds
    for (const h of map.holds) {
      if (h.kind !== 'intermediate') continue;
      const mid = p2({ x: (h.a.x + h.b.x) / 2, z: (h.a.z + h.b.z) / 2 });
      const text = h.id;
      const w = measure(text) + 6;
      labels.push({
        id: `hold:${h.id}`,
        text,
        x: mid.x + 4,
        y: mid.y - 6,
        w,
        h: 14,
        color: '#f2e3a0',
        priority: 3,
      });
    }

    // stands
    for (const s of map.stands) {
      if (scene.from === s.id) continue;
      const pos = p2(s.stop);
      const text = s.id;
      const w = measure(text) + 4;
      labels.push({
        id: `stand:${s.id}`,
        text,
        x: pos.x - w / 2,
        y: pos.y - 17,
        w,
        h: 13,
        color: s.unused ? '#5d6a80' : '#e8d28a',
        priority: 4,
      });
    }

    // areas
    for (const a of map.json.areas) {
      const pos = ll(a.p);
      const text = a.name;
      const w = Math.max(measure(text), a.note ? measure(a.note, `10px ${FONT}`) : 0) + 4;
      labels.push({
        id: `area:${a.name}`,
        text,
        x: pos.x - w / 2,
        y: pos.y - 6,
        w,
        h: a.note && f.scale >= 0.35 ? 26 : 13,
        color: '#8b97ab',
        priority: 5,
        sub: a.note && f.scale >= 0.35 ? a.note : undefined,
        subColor: '#8b97ab',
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
        color: '#8b97ab',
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
        g.fillRect(l.x - 2, l.y - 1, l.w, l.h);
      }
      g.fillStyle = l.color;
      g.font = l.font ?? `11px ${FONT}`;
      g.textAlign = 'left';
      g.textBaseline = 'top';
      g.fillText(l.text, l.x, l.y + 1);
      if (l.sub) {
        g.fillStyle = l.subColor ?? l.color;
        g.font = `10px ${FONT}`;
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
    g.save();
    g.strokeStyle = '#8b97ab';
    g.fillStyle = '#8b97ab';
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(ox, oy);
    g.lineTo(ox + nx, oy + ny);
    g.stroke();
    drawArrowHead(g, ox + nx, oy + ny, Math.atan2(ny, nx), 7);
    g.font = `bold 11px ${FONT}`;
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
    const px = m * f.scale;
    const x = 16;
    const y = f.h - 18;
    g.save();
    g.strokeStyle = '#8b97ab';
    g.fillStyle = '#8b97ab';
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + px, y);
    g.moveTo(x, y - 4);
    g.lineTo(x, y + 4);
    g.moveTo(x + px, y - 4);
    g.lineTo(x + px, y + 4);
    g.stroke();
    g.font = `10px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'bottom';
    g.fillText(`${m} m`, x + px / 2, y - 4);
    g.restore();
  }
}
