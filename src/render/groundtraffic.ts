/**
 * Live ground traffic overlay: drawn on a transparent canvas above GroundMapView every frame.
 * Pure label/picking helpers first (no DOM), then the canvas renderer.
 */
import type { Airport } from '../core';
import { sizeFor } from '../core/aircraft/size';
import type { P2 } from '../core/ground/graph';
import type { GroundAircraft, WaitReason } from '../core/ground/types';
import { detailAt, toPx, toRunway, type Detail, type MapFrame } from './groundmap';
import { edgeLabel, inView, type Insets } from './groundview';
import { drawPlane } from './planform';

export interface SceneGoal {
  id: string;
  pos: P2;
  state: 'open' | 'advised' | 'refused';
}

export interface TrafficScene {
  ap: Pick<Airport, 'config' | 'runways'>;
  frame: MapFrame;
  aircraft: readonly Readonly<GroundAircraft>[];
  selected: string | null;
  /** Callsign of the aircraft the player is currently talking to. */
  heard?: string | null;
  /** A route being built by the player. */
  draft?: readonly P2[] | null;
  draftOk?: boolean;
  /** The draft already has a goal, so its end circle is filled. */
  draftGoal?: boolean;
  /** Holding points and stands the route can end at, while no goal is picked. */
  goals?: readonly SceneGoal[];
  /** Pixels of the canvas covered by buttons and panels. */
  insets?: Insets;
  time: number;
}

export interface EdgeBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Is a press on the edge label? A finger gets at least 44 x 44 px around its centre. */
export function inEdgeBox(b: EdgeBox, px: number, py: number, touch: boolean): boolean {
  const w = touch ? Math.max(44, b.w) : b.w;
  const h = touch ? Math.max(44, b.h) : b.h;
  return Math.abs(px - (b.x + b.w / 2)) <= w / 2 && Math.abs(py - (b.y + b.h / 2)) <= h / 2;
}

export type LabelTone = 'normal' | 'warn' | 'alert';

export interface TrafficLabel {
  lines: string[];
  tone: LabelTone;
}

export interface LabelItem {
  id: string;
  /** Anchor point in canvas pixels (aircraft nose). */
  ax: number;
  ay: number;
  w: number;
  h: number;
}

export interface LabelBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const FONT = '"Atkinson Hyperlegible Mono Variable", ui-monospace, monospace';
const FONT_PX = 11;
const LINE_H = 13;
const PAD_X = 6;
const PAD_Y = 4;
const LABEL_GAP = 3;
const CANVAS_PAD = 2;
const MAX_TETHER_PX = 110;
/** Minimum gap between an aircraft anchor and a shifted label; closer means the label would hide it. */
const MIN_ANCHOR_GAP_PX = 8;
const PICK_RADIUS_PX = 14;

/** Colours of the traffic overlay, in one table for the themes to come. */
const COLOUR = {
  blue: 'rgba(92,200,255,0.8)',
  white: '#ffffff',
  arrival: '#8fd3ff',
  departure: '#f2c94c',
  amber: '#ffd54a',
  warn: '#f2b84b',
  alert: '#ff7b72',
  edge: '#33425c',
  text: '#e6edf7',
  panel: 'rgba(13,20,34,0.88)',
  shade: 'rgba(13,20,34,0.9)',
  grey: 'rgba(230,237,247,0.45)',
} as const;

function waitText(reason: WaitReason, waitingFor: string | null): string {
  switch (reason) {
    case 'clearance':
      return 'waiting for you';
    case 'told':
      return 'holding, told to';
    case 'runwayHold':
      return 'at the runway hold';
    case 'traffic':
      return waitingFor ? `behind ${waitingFor}` : 'behind traffic';
    case 'giveWay':
      return waitingFor ? `giving way to ${waitingFor}` : 'giving way';
    case 'headOn':
      return waitingFor ? `HEAD-ON with ${waitingFor}` : 'HEAD-ON';
  }
}

function waitTone(reason: WaitReason | null): LabelTone {
  if (reason === 'headOn') return 'alert';
  if (reason === 'clearance') return 'warn';
  return 'normal';
}

/** Format an aircraft's data-block lines and border tone. */
export function trafficLabel(ac: Readonly<GroundAircraft>, detail: Detail = 'near'): TrafficLabel {
  const tone = waitTone(ac.waiting);
  const lines: string[] = [ac.callsign];
  if (detail !== 'far') {
    const kind = ac.kind === 'arrival' ? 'ARR' : 'DEP';
    if (ac.goal) lines.push(`${kind} ${ac.type} \u2192 ${ac.goal.id}`);
    else if (ac.kind === 'departure' && ac.stand) lines.push(`${kind} ${ac.type} at ${ac.stand}`);
    else if (ac.stand) lines.push(`${kind} ${ac.type} \u2192 ${ac.stand}`);
    else lines.push(`${kind} ${ac.type}`);
  }
  if (ac.waiting !== null && (detail !== 'far' || ac.waiting === 'headOn' || ac.waiting === 'clearance')) {
    lines.push(waitText(ac.waiting, ac.waitingFor));
  }
  return { lines, tone };
}

function boxesOverlap(a: LabelBox, b: LabelBox, gap: number): boolean {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
}

function clampToCanvas(
  x: number,
  y: number,
  w: number,
  h: number,
  cw: number,
  ch: number,
): { x: number; y: number } {
  const maxX = Math.max(CANVAS_PAD, cw - w - CANVAS_PAD);
  const maxY = Math.max(CANVAS_PAD, ch - h - CANVAS_PAD);
  return {
    x: Math.max(CANVAS_PAD, Math.min(maxX, x)),
    y: Math.max(CANVAS_PAD, Math.min(maxY, y)),
  };
}

function insideCanvas(b: LabelBox, cw: number, ch: number): boolean {
  return b.x >= 0 && b.y >= 0 && b.x + b.w <= cw && b.y + b.h <= ch;
}

function distToBox(px: number, py: number, b: LabelBox): number {
  const nx = Math.max(b.x, Math.min(b.x + b.w, px));
  const ny = Math.max(b.y, Math.min(b.y + b.h, py));
  return Math.hypot(px - nx, py - ny);
}

function candidatePositions(ax: number, ay: number, w: number, h: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  const rings = [14, 34, 58, 86, 118, 154, 194, 240, 290];
  for (const d of rings) {
    // right, left, above, below first
    out.push({ x: ax + d, y: ay - h / 2 });
    out.push({ x: ax - d - w, y: ay - h / 2 });
    out.push({ x: ax - w / 2, y: ay - d - h });
    out.push({ x: ax - w / 2, y: ay + d });
    // diagonals
    out.push({ x: ax + d, y: ay - d - h });
    out.push({ x: ax + d, y: ay + d });
    out.push({ x: ax - d - w, y: ay - d - h });
    out.push({ x: ax - d - w, y: ay + d });
  }
  return out;
}

/**
 * Place aircraft labels without overlaps, inside the canvas, keeping each label's last position while it
 * still fits so labels do not jump.
 */
export function placeTrafficLabels(
  items: readonly LabelItem[],
  w: number,
  h: number,
  last?: ReadonlyMap<string, { x: number; y: number }>,
): Map<string, { x: number; y: number }> {
  const result = new Map<string, { x: number; y: number }>();
  const placed: LabelBox[] = [];
  const fits = (box: LabelBox) =>
    insideCanvas(box, w, h) && !placed.some((p) => boxesOverlap(p, box, LABEL_GAP));

  for (const it of items) {
    const prev = last?.get(it.id);
    if (prev) {
      const box: LabelBox = { x: prev.x, y: prev.y, w: it.w, h: it.h };
      if (distToBox(it.ax, it.ay, box) <= MAX_TETHER_PX && fits(box)) {
        placed.push(box);
        result.set(it.id, { x: box.x, y: box.y });
        continue;
      }
    }

    let chosen: LabelBox | null = null;
    for (const c of candidatePositions(it.ax, it.ay, it.w, it.h)) {
      const cl = clampToCanvas(c.x, c.y, it.w, it.h, w, h);
      const box: LabelBox = { x: cl.x, y: cl.y, w: it.w, h: it.h };
      if (fits(box)) {
        chosen = box;
        break;
      }
    }

    // Fallback: search a 64 px grid around the aircraft, at most 60 tries.
    if (!chosen) {
      const step = 64;
      let tries = 0;
      outer: for (let ring = 0; ring <= 10; ring++) {
        for (let dy = -ring; dy <= ring; dy++) {
          for (let dx = -ring; dx <= ring; dx++) {
            if (ring > 0 && Math.abs(dx) !== ring && Math.abs(dy) !== ring) continue;
            if (tries >= 60) break outer;
            tries++;
            const x = Math.round(it.ax + dx * step - it.w / 2);
            const y = Math.round(it.ay + dy * step - it.h / 2);
            const cl = clampToCanvas(x, y, it.w, it.h, w, h);
            const box: LabelBox = { x: cl.x, y: cl.y, w: it.w, h: it.h };
            if (fits(box)) {
              chosen = box;
              break outer;
            }
          }
        }
      }
    }

    // No free spot nearby: keep the first position so the label is still drawn.
    if (!chosen) {
      const c = candidatePositions(it.ax, it.ay, it.w, it.h)[0] ?? { x: it.ax + 14, y: it.ay - it.h / 2 };
      const cl = clampToCanvas(c.x, c.y, it.w, it.h, w, h);
      chosen = { x: cl.x, y: cl.y, w: it.w, h: it.h };
    }

    placed.push(chosen);
    result.set(it.id, { x: chosen.x, y: chosen.y });
  }

  return result;
}

/** Heading in degrees true -> screen-space angle in radians (matches GroundMapView). */
function headingPxRad(ap: Pick<Airport, 'config' | 'runways'>, pos: P2, headingDeg: number): number {
  const r = toRunway(ap, pos);
  const hrad = (headingDeg * Math.PI) / 180;
  const d = toRunway(ap, { x: pos.x + Math.sin(hrad) * 10, z: pos.z - Math.cos(hrad) * 10 });
  return Math.atan2(d.y - r.y, d.x - r.x);
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const abx = bx - ax;
  const aby = by - ay;
  const l2 = abx * abx + aby * aby;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / l2)) : 0;
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

/**
 * Return the callsign under `(px, py)`, within its body or `reach` px of its nose-to-tail line (nearest wins).
 * When `labels` is passed, clicking inside a label box also picks that aircraft.
 */
export function pickAircraft(
  ap: Pick<Airport, 'config' | 'runways'>,
  frame: MapFrame,
  aircraft: readonly Readonly<GroundAircraft>[],
  px: number,
  py: number,
  labels?: ReadonlyMap<string, LabelBox>,
  reach = PICK_RADIUS_PX,
): string | null {
  const grow = reach > PICK_RADIUS_PX ? 8 : 0;
  if (labels) {
    for (const ac of aircraft) {
      const box = labels.get(ac.callsign);
      if (
        box &&
        px >= box.x - grow &&
        px <= box.x + box.w + grow &&
        py >= box.y - grow &&
        py <= box.y + box.h + grow
      ) {
        return ac.callsign;
      }
    }
  }

  let best: { callsign: string; d: number } | null = null;
  for (const ac of aircraft) {
    const nose = toPx(ap, frame, ac.pos);
    const ang = headingPxRad(ap, ac.pos, ac.headingDeg);
    const { len, span } = sizeFor(ac.type);
    const scale = Math.max(frame.scale, 9 / len);
    const lenPx = len * scale;
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    const tail = { x: nose.x - cos * lenPx, y: nose.y - sin * lenPx };
    const d = distToSegment(px, py, nose.x, nose.y, tail.x, tail.y);

    const dx = px - nose.x;
    const dy = py - nose.y;
    const along = dx * cos + dy * sin;
    const across = Math.abs(-dx * sin + dy * cos);
    const inBody = along >= -lenPx && along <= 0 && across <= (span * scale) / 2;

    if ((d <= reach || inBody) && (best === null || d < best.d)) {
      best = { callsign: ac.callsign, d };
    }
  }
  return best?.callsign ?? null;
}

/**
 * Position an off-screen marker on the inset edge of a canvas, pointing toward `at`.
 * Returns null when `at` is inside the canvas.
 */
export function edgeMarker(
  at: { x: number; y: number },
  w: number,
  h: number,
  inset: number,
): { x: number; y: number; angle: number } | null {
  if (at.x >= 0 && at.x <= w && at.y >= 0 && at.y <= h) return null;
  const cx = w / 2;
  const cy = h / 2;
  const dx = at.x - cx;
  const dy = at.y - cy;
  if (dx === 0 && dy === 0) return null;
  const minX = inset;
  const maxX = w - inset;
  const minY = inset;
  const maxY = h - inset;
  let t = Infinity;
  if (dx !== 0) {
    const tx = dx > 0 ? (maxX - cx) / dx : (minX - cx) / dx;
    if (tx > 0) t = Math.min(t, tx);
  }
  if (dy !== 0) {
    const ty = dy > 0 ? (maxY - cy) / dy : (minY - cy) / dy;
    if (ty > 0) t = Math.min(t, ty);
  }
  if (!Number.isFinite(t)) return null;
  return {
    x: Math.max(minX, Math.min(maxX, cx + dx * t)),
    y: Math.max(minY, Math.min(maxY, cy + dy * t)),
    angle: Math.atan2(dy, dx),
  };
}

function strokePolyline(g: CanvasRenderingContext2D, pts: { x: number; y: number }[]): void {
  if (pts.length === 0) return;
  g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
  g.stroke();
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

function borderColour(tone: LabelTone): string {
  if (tone === 'alert') return COLOUR.alert;
  if (tone === 'warn') return COLOUR.warn;
  return COLOUR.edge;
}

function aircraftColour(ac: Readonly<GroundAircraft>, selected: boolean): string {
  if (selected) return COLOUR.white;
  return ac.kind === 'arrival' ? COLOUR.arrival : COLOUR.departure;
}

/** Transparent overlay canvas for live ground aircraft, routes and data blocks. */
export class GroundTrafficView {
  private lastLabels = new Map<string, { x: number; y: number }>();
  private lastAnchors = new Map<string, { ax: number; ay: number }>();
  private labelBoxes = new Map<string, LabelBox>();
  private lastEdgeBox: EdgeBox | null = null;

  constructor(private canvas: HTMLCanvasElement) {}

  /** Placed label boxes from the most recent draw, keyed by callsign. */
  get labels(): ReadonlyMap<string, LabelBox> {
    return this.labelBoxes;
  }

  /** The edge label that points at an advised goal outside the view, if there is one. */
  get edgeBox(): EdgeBox | null {
    return this.lastEdgeBox;
  }

  draw(scene: TrafficScene): void {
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

    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    const { ap, frame } = scene;
    const p2 = (p: P2) => toPx(ap, frame, p);

    // Selected aircraft's way ahead
    const selAc = scene.selected ? scene.aircraft.find((a) => a.callsign === scene.selected) : undefined;
    if (selAc && selAc.ahead.length >= 2) {
      const pts = selAc.ahead.map(p2);
      g.save();
      g.strokeStyle = COLOUR.blue;
      g.lineWidth = 3;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.setLineDash([]);
      strokePolyline(g, pts);
      const a = pts[pts.length - 2]!;
      const b = pts[pts.length - 1]!;
      const perp = Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2;
      const bar = 6;
      g.beginPath();
      g.moveTo(b.x - Math.cos(perp) * bar, b.y - Math.sin(perp) * bar);
      g.lineTo(b.x + Math.cos(perp) * bar, b.y + Math.sin(perp) * bar);
      g.stroke();
      g.restore();
    }

    // Draft route being built by the player
    if (scene.draft && scene.draft.length >= 1) {
      const pts = scene.draft.map(p2);
      const colour = scene.draftOk ? COLOUR.white : COLOUR.alert;
      g.save();
      if (pts.length >= 2) {
        g.strokeStyle = colour;
        g.lineWidth = 3;
        g.lineCap = 'round';
        g.lineJoin = 'round';
        g.setLineDash([8, 6]);
        strokePolyline(g, pts);
        g.setLineDash([]);
      }
      const last = pts[pts.length - 1]!;
      g.beginPath();
      g.arc(last.x, last.y, 6, 0, Math.PI * 2);
      if (scene.draftGoal) {
        g.fillStyle = colour;
        g.fill();
      } else {
        g.strokeStyle = colour;
        g.lineWidth = 2;
        g.stroke();
      }
      g.restore();
    }

    // Goals the route can end at, under the aircraft
    const insets = scene.insets ?? { top: 0, right: 0, bottom: 0, left: 0 };
    const edgeGoals: SceneGoal[] = [];
    for (const goal of scene.goals ?? []) {
      if (goal.state === 'advised' && !inView(ap, frame, goal.pos, insets, 14)) {
        edgeGoals.push(goal);
        continue;
      }
      const at = p2(goal.pos);
      g.save();
      if (goal.state === 'refused') {
        g.strokeStyle = COLOUR.grey;
        g.lineWidth = 1;
        g.setLineDash([3, 3]);
        g.beginPath();
        g.arc(at.x, at.y, 7, 0, Math.PI * 2);
        g.stroke();
        g.setLineDash([]);
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(at.x - 4, at.y - 4);
        g.lineTo(at.x + 4, at.y + 4);
        g.moveTo(at.x - 4, at.y + 4);
        g.lineTo(at.x + 4, at.y - 4);
        g.stroke();
      } else if (goal.state === 'advised') {
        g.strokeStyle = COLOUR.amber;
        g.lineWidth = 2.5;
        g.beginPath();
        g.arc(at.x, at.y, 10, 0, Math.PI * 2);
        g.stroke();
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(at.x, at.y, 5, 0, Math.PI * 2);
        g.stroke();
        // The words beside the ring, inside the canvas
        g.font = `12px ${FONT}`;
        const words = 'use this';
        const bw = Math.ceil(g.measureText(words).width) + 8;
        const bh = 16;
        let bx = at.x + 14;
        if (bx + bw > w - CANVAS_PAD) bx = at.x - 14 - bw;
        bx = Math.max(CANVAS_PAD, Math.min(w - bw - CANVAS_PAD, bx));
        const by = Math.max(CANVAS_PAD, Math.min(h - bh - CANVAS_PAD, at.y - bh / 2));
        g.fillStyle = COLOUR.panel;
        roundRect(g, bx, by, bw, bh, 3);
        g.fill();
        g.fillStyle = COLOUR.text;
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        g.fillText(words, bx + 4, by + bh / 2 + 0.5);
      } else {
        g.strokeStyle = COLOUR.blue;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(at.x, at.y, 7, 0, Math.PI * 2);
        g.stroke();
      }
      g.restore();
    }

    // Aircraft (draw selected/heard last so they sit on top)
    const ordered = [...scene.aircraft].sort((a, b) => {
      const top = (x: Readonly<GroundAircraft>) =>
        x.callsign === scene.heard ? 2 : x.callsign === scene.selected ? 1 : 0;
      return top(a) - top(b);
    });
    for (const ac of ordered) {
      const isSelected = ac.callsign === scene.selected;
      const isHeard = ac.callsign === scene.heard;
      const at = p2(ac.pos);
      const ang = headingPxRad(ap, ac.pos, ac.headingDeg);
      const { len } = sizeFor(ac.type);
      const lenPx = len * Math.max(frame.scale, 9 / len);
      g.save();
      if (ac.phase === 'parked' && !isSelected && !isHeard) g.globalAlpha = 0.55;
      drawPlane(g, frame, at, ang, ac.type, aircraftColour(ac, isSelected));
      if (isHeard) {
        const midX = at.x - (Math.cos(ang) * lenPx) / 2;
        const midY = at.y - (Math.sin(ang) * lenPx) / 2;
        const radius = Math.max(18, lenPx / 2 + 8);
        g.beginPath();
        g.arc(midX, midY, radius, 0, Math.PI * 2);
        g.strokeStyle = COLOUR.shade;
        g.lineWidth = 6;
        g.stroke();
        g.strokeStyle = COLOUR.amber;
        g.lineWidth = 3;
        g.stroke();
      }
      g.restore();
    }

    // Labels for non-parked aircraft and always for the selected or heard one
    const detail = detailAt(frame.scale);
    g.font = `${FONT_PX}px ${FONT}`;
    const labelSpecs: {
      item: LabelItem;
      label: TrafficLabel;
      isHeard: boolean;
    }[] = [];
    for (const ac of ordered) {
      const isSelected = ac.callsign === scene.selected;
      const isHeard = ac.callsign === scene.heard;
      if (ac.phase === 'parked' && !isSelected && !isHeard) continue;
      const label = trafficLabel(ac, detail);
      const textW = Math.max(...label.lines.map((ln) => g.measureText(ln).width));
      const boxW = Math.ceil(textW + PAD_X * 2);
      const boxH = label.lines.length * LINE_H + PAD_Y * 2;
      const at = p2(ac.pos);
      labelSpecs.push({
        item: { id: ac.callsign, ax: at.x, ay: at.y, w: boxW, h: boxH },
        label,
        isHeard,
      });
    }

    // Off the map a label waits at the edge; it starts to travel once its aircraft is on the map.
    const onMap = (p: { ax: number; ay: number }) => p.ax >= 0 && p.ax <= w && p.ay >= 0 && p.ay <= h;
    const shiftedLast = new Map<string, { x: number; y: number }>();
    for (const spec of labelSpecs) {
      const prev = this.lastLabels.get(spec.item.id);
      const prevAnchor = this.lastAnchors.get(spec.item.id);
      if (prev && prevAnchor) {
        const shifted = {
          x: prev.x + (spec.item.ax - prevAnchor.ax),
          y: prev.y + (spec.item.ay - prevAnchor.ay),
        };
        const box: LabelBox = { x: shifted.x, y: shifted.y, w: spec.item.w, h: spec.item.h };
        if (onMap(prevAnchor) && distToBox(spec.item.ax, spec.item.ay, box) >= MIN_ANCHOR_GAP_PX) {
          shiftedLast.set(spec.item.id, shifted);
        }
      } else if (prev) {
        shiftedLast.set(spec.item.id, prev);
      }
    }

    const placed = placeTrafficLabels(
      labelSpecs.map((s) => s.item),
      w,
      h,
      shiftedLast,
    );
    this.lastLabels = placed;
    this.lastAnchors = new Map(labelSpecs.map((s) => [s.item.id, { ax: s.item.ax, ay: s.item.ay }]));
    const boxes = new Map<string, LabelBox>();

    for (const spec of labelSpecs) {
      const pos = placed.get(spec.item.id);
      if (!pos) continue;
      const { w: bw, h: bh, ax, ay } = spec.item;
      const rx = Math.round(pos.x * dpr) / dpr;
      const ry = Math.round(pos.y * dpr) / dpr;
      boxes.set(spec.item.id, { x: rx, y: ry, w: bw, h: bh });
      const border = spec.isHeard ? COLOUR.amber : borderColour(spec.label.tone);

      // Leader line from nearest point on label box to aircraft nose
      const lx = Math.max(rx, Math.min(rx + bw, ax));
      const ly = Math.max(ry, Math.min(ry + bh, ay));
      g.save();
      g.strokeStyle = border;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(lx, ly);
      g.lineTo(ax, ay);
      g.stroke();

      // Label box
      g.fillStyle = COLOUR.panel;
      roundRect(g, rx, ry, bw, bh, 3);
      g.fill();
      g.strokeStyle = border;
      g.lineWidth = spec.isHeard ? 2 : 1;
      roundRect(g, rx, ry, bw, bh, 3);
      g.stroke();

      // Label text
      g.fillStyle = COLOUR.text;
      g.font = `${FONT_PX}px ${FONT}`;
      g.textAlign = 'left';
      g.textBaseline = 'top';
      spec.label.lines.forEach((line, i) => {
        g.fillText(line, rx + PAD_X, ry + PAD_Y + i * LINE_H + 1);
      });
      g.restore();
    }
    this.labelBoxes = boxes;

    // Advised goal out of view: its words wait at the edge with an arrow instead of a ring
    let edge: EdgeBox | null = null;
    for (const goal of edgeGoals) {
      if (edge) break;
      const measure = (dir: string) => {
        g.font = `bold 12px ${FONT}`;
        const text = `${dir} ${goal.id}, use this`;
        return { text, w: Math.ceil(g.measureText(text).width) + 12, h: 18 };
      };
      let spec = measure('\u2192');
      let at = edgeLabel(ap, frame, goal.pos, insets, { w: spec.w, h: spec.h });
      if (!at) continue;
      spec = measure(at.dir);
      at = edgeLabel(ap, frame, goal.pos, insets, { w: spec.w, h: spec.h }) ?? at;
      g.save();
      g.fillStyle = COLOUR.panel;
      roundRect(g, at.x, at.y, spec.w, spec.h, 3);
      g.fill();
      g.strokeStyle = COLOUR.amber;
      g.lineWidth = 1.5;
      roundRect(g, at.x, at.y, spec.w, spec.h, 3);
      g.stroke();
      g.fillStyle = COLOUR.text;
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.fillText(spec.text, at.x + 6, at.y + spec.h / 2 + 0.5);
      g.restore();
      edge = { id: goal.id, x: at.x, y: at.y, w: spec.w, h: spec.h };
    }
    this.lastEdgeBox = edge;

    // Off-screen arrow for the heard aircraft (its label is already kept inside the canvas)
    if (scene.heard) {
      const heardAc = scene.aircraft.find((a) => a.callsign === scene.heard);
      if (heardAc) {
        const at = p2(heardAc.pos);
        const marker = edgeMarker(at, w, h, 26);
        if (marker) {
          g.save();
          g.translate(marker.x, marker.y);
          g.rotate(marker.angle);
          const drawArrow = () => {
            g.beginPath();
            g.moveTo(10, 0);
            g.lineTo(-8, -7);
            g.lineTo(-4, 0);
            g.lineTo(-8, 7);
            g.closePath();
          };
          drawArrow();
          g.strokeStyle = COLOUR.shade;
          g.lineWidth = 6;
          g.lineJoin = 'round';
          g.stroke();
          drawArrow();
          g.fillStyle = COLOUR.amber;
          g.fill();
          g.strokeStyle = COLOUR.amber;
          g.lineWidth = 1.5;
          g.stroke();
          g.restore();
        }
      }
    }
  }
}
