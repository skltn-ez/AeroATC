/**
 * Painted airport ground for the Kathmandu map: coloured shapes built once as Path2D in runway
 * coordinates (metres), then drawn with one transform. No DOM and no per-point projection in draw().
 */
import { type Airport, llToGround } from '../core';
import { SIZES } from '../core/aircraft/size';
import type { GroundMap } from '../core/ground/map';
import type { P2, LatLon } from '../core/ground/graph';
import { detailAt, paintedHold, toRunway, type MapFrame } from './groundmap';
import { junctionFillets } from './fillets';
import { at, runwayFrame, runwayMarkings } from './tower3d/ground';
import { UI_FONT } from './font';
import type { GroundMapPalette } from './groundPalette';

/** Surrounding land and buildings (data/ground/VNKT-context.json), half-metre steps on the ground plane. */
export interface GroundContext {
  source: string;
  licence: string;
  attribution: string;
  boundary: number[][];
  buildings: number[][];
  green: number[][];
  trees: number[][];
  water: number[][];
  rivers: number[][];
  roads: Record<string, number[][]>;
  fences: number[][];
}

/** A flat [x, z, dx, dz, ...] line or ring in half metres (first point, then steps) to ground points in metres. */
export function unpack(flat: number[]): P2[] {
  if (flat.length < 2) return [];
  const out: P2[] = [{ x: flat[0]! / 2, z: flat[1]! / 2 }];
  let x = flat[0]!;
  let z = flat[1]!;
  for (let i = 2; i + 1 < flat.length; i += 2) {
    x += flat[i]!;
    z += flat[i + 1]!;
    out.push({ x: x / 2, z: z / 2 });
  }
  return out;
}

type Ap = Pick<Airport, 'config' | 'runways' | 'lat' | 'lon'>;
type Rxy = { x: number; y: number };

/** toRunway as a matrix, worked out once per airport: there are over 100,000 points to turn. */
const turns = new WeakMap<Ap, { o: Rxy; ex: Rxy; ez: Rxy }>();
function rw(ap: Ap, p: P2): Rxy {
  let m = turns.get(ap);
  if (!m) {
    const o = toRunway(ap, { x: 0, z: 0 });
    const x = toRunway(ap, { x: 1, z: 0 });
    const z = toRunway(ap, { x: 0, z: 1 });
    m = { o, ex: { x: x.x - o.x, y: x.y - o.y }, ez: { x: z.x - o.x, y: z.y - o.y } };
    turns.set(ap, m);
  }
  return { x: m.o.x + p.x * m.ex.x + p.z * m.ez.x, y: m.o.y + p.x * m.ex.y + p.z * m.ez.y };
}

function addRing(path: Path2D, ap: Ap, flat: number[]): void {
  const pts = unpack(flat);
  if (pts.length === 0) return;
  const p0 = rw(ap, pts[0]!);
  path.moveTo(p0.x, p0.y);
  for (let i = 1; i < pts.length; i++) {
    const p = rw(ap, pts[i]!);
    path.lineTo(p.x, p.y);
  }
  path.closePath();
}

function addLine(path: Path2D, ap: Ap, flat: number[]): void {
  const pts = unpack(flat);
  if (pts.length === 0) return;
  const p0 = rw(ap, pts[0]!);
  path.moveTo(p0.x, p0.y);
  for (let i = 1; i < pts.length; i++) {
    const p = rw(ap, pts[i]!);
    path.lineTo(p.x, p.y);
  }
}

function addLlRing(path: Path2D, ap: Ap, ring: LatLon[]): void {
  if (ring.length === 0) return;
  const p0 = rw(ap, llToGround(ap, ring[0]!));
  path.moveTo(p0.x, p0.y);
  for (let i = 1; i < ring.length; i++) {
    const p = rw(ap, llToGround(ap, ring[i]!));
    path.lineTo(p.x, p.y);
  }
  path.closePath();
}

/** Points this close to straight on (radians) are taken as part of a curve, sharper ones as a corner. */
const CURVE_RAD = 0.7;

/**
 * A line through points taken off a curve, drawn as that curve. At each point it heads mostly the way of the longer
 * neighbour, so that a long straight stays straight; at a corner it stays a corner.
 */
function addCurve(path: Path2D, pts: Rxy[]): void {
  const p = pts.filter((q, i) => !i || dist(q, pts[i - 1]!) > 0.01);
  if (!p.length) return;
  path.moveTo(p[0]!.x, p[0]!.y);
  const seg = p.slice(1).map((b, i) => {
    const len = dist(b, p[i]!);
    return { len, x: (b.x - p[i]!.x) / len, y: (b.y - p[i]!.y) / len };
  });
  /** The direction through point i, seen from segment `own`. */
  const dir = (i: number, own: number) => {
    const [a, b] = [seg[i - 1], seg[i]];
    if (!a || !b || a.x * b.x + a.y * b.y < Math.cos(CURVE_RAD)) return seg[own]!;
    const x = a.x * a.len + b.x * b.len;
    const y = a.y * a.len + b.y * b.len;
    const n = Math.hypot(x, y);
    return { x: x / n, y: y / n };
  };
  seg.forEach((s, i) => {
    const [a, b] = [p[i]!, p[i + 1]!];
    const [da, db] = [dir(i, i), dir(i + 1, i)];
    const h = s.len / 3;
    path.bezierCurveTo(a.x + da.x * h, a.y + da.y * h, b.x - db.x * h, b.y - db.y * h, b.x, b.y);
  });
}

const addLlLine = (path: Path2D, ap: Ap, pts: LatLon[]) =>
  addCurve(
    path,
    pts.map((p) => rw(ap, llToGround(ap, p))),
  );

const addP2Line = (path: Path2D, ap: Ap, pts: P2[]) =>
  addCurve(
    path,
    pts.map((p) => rw(ap, p)),
  );

function pointInRing(p: P2, ring: P2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z + 1e-12) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

function pathFromTris(ap: Ap, tris: number[]): Path2D {
  const path = new Path2D();
  for (let i = 0; i + 5 < tris.length; i += 6) {
    const a = rw(ap, { x: tris[i]!, z: tris[i + 1]! });
    const b = rw(ap, { x: tris[i + 2]!, z: tris[i + 3]! });
    const c = rw(ap, { x: tris[i + 4]!, z: tris[i + 5]! });
    path.moveTo(a.x, a.y);
    path.lineTo(b.x, b.y);
    path.lineTo(c.x, c.y);
    path.closePath();
  }
  return path;
}

interface LineFeature {
  path: Path2D;
  w: number;
}

function addOffsetRing(path: Path2D, ap: Ap, flat: number[], dx: number, dy: number): void {
  const pts = unpack(flat);
  if (pts.length === 0) return;
  const p0 = rw(ap, pts[0]!);
  path.moveTo(p0.x + dx, p0.y + dy);
  for (let i = 1; i < pts.length; i++) {
    const p = rw(ap, pts[i]!);
    path.lineTo(p.x + dx, p.y + dy);
  }
  path.closePath();
}

function addOffsetLlRing(path: Path2D, ap: Ap, ring: LatLon[], dx: number, dy: number): void {
  if (ring.length === 0) return;
  const p0 = rw(ap, llToGround(ap, ring[0]!));
  path.moveTo(p0.x + dx, p0.y + dy);
  for (let i = 1; i < ring.length; i++) {
    const p = rw(ap, llToGround(ap, ring[i]!));
    path.lineTo(p.x + dx, p.y + dy);
  }
  path.closePath();
}

function dist(a: Rxy, b: Rxy): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export interface PaintedHold {
  a: P2;
  b: P2;
  kind: 'runway' | 'intermediate';
}

export interface PaintedStand {
  stop: P2;
  next: P2;
  headingDeg: number;
  maxType: string;
  maxSpan: number;
  unused: boolean;
}

interface ClosedCross {
  p: Rxy;
}

// font comes from the caller's palette use: UI_FONT

function headingDirRad(headingDeg: number): { x: number; z: number } {
  const h = (headingDeg * Math.PI) / 180;
  return { x: Math.sin(h), z: -Math.cos(h) }; // z points south
}

const CITY_TILE_M = 300;

export class GroundScenery {
  private green = new Path2D();
  private trees = new Path2D();
  private water = new Path2D();
  private rivers = new Path2D();
  private roads: { path: Path2D; w: number }[] = [];
  private boundary = new Path2D();
  private fences = new Path2D();
  /** City buildings in square tiles: one path of 20,000 shapes takes seconds to build, and most are off screen. */
  private city: { path: Path2D; x0: number; y0: number; x1: number; y1: number }[] = [];
  private airportBuildings = new Path2D();
  private terminals = new Path2D();
  private airportBuildingsShadow = new Path2D();

  private aprons = new Path2D();
  private apronGrid = new Path2D();

  private openTaxi: LineFeature[] = [];
  private pads = new Path2D();
  private padLines = new Path2D();
  private apronLines = new Path2D();
  private closedTaxi: LineFeature[] = [];
  private worksTaxi: LineFeature[] = [];
  private closedCrosses: ClosedCross[] = [];

  /** Rounded pavement corners where open taxiways meet. */
  private fillets = new Path2D();
  private runwayLines = new Path2D();
  private markings = new Path2D();
  private runwayLine = new Path2D();
  private runwayPavementW = 45;

  private standLines = new Path2D();
  private standLinesUnused = new Path2D();

  readonly holds: PaintedHold[] = [];
  readonly stands: PaintedStand[] = [];
  readonly designators: {
    number: string;
    letter: string;
    numberAt: Rxy;
    letterAt: Rxy;
    headingDeg: number;
  }[] = [];
  private readonly ap: Ap;

  constructor(ap: Ap, map: GroundMap, ctx: GroundContext | null) {
    this.ap = ap;
    this.runwayPavementW = map.json.pavement.w;

    if (ctx) {
      for (const r of ctx.green) addRing(this.green, ap, r);
      for (const r of ctx.trees) addRing(this.trees, ap, r);
      for (const r of ctx.water) addRing(this.water, ap, r);
      for (const l of ctx.rivers) addLine(this.rivers, ap, l);
      for (const [wStr, lines] of Object.entries(ctx.roads)) {
        const w = Number(wStr);
        if (!Number.isFinite(w) || w <= 0) continue;
        const path = new Path2D();
        for (const l of lines) addLine(path, ap, l);
        this.roads.push({ path, w });
      }
      for (const r of ctx.boundary) addRing(this.boundary, ap, r);
      for (const l of ctx.fences) addLine(this.fences, ap, l);

      const boundaryRings = ctx.boundary.map(unpack);
      const isInsideAirport = (flat: number[]) => {
        const p = unpack(flat)[0];
        if (!p) return false;
        return boundaryRings.some((ring) => pointInRing(p, ring));
      };
      const tiles = new Map<string, GroundScenery['city'][number]>();
      for (const b of ctx.buildings) {
        if (isInsideAirport(b)) {
          addRing(this.airportBuildings, ap, b);
          addOffsetRing(this.airportBuildingsShadow, ap, b, 5, 5);
        } else {
          const ps = unpack(b).map((p) => rw(ap, p));
          if (!ps[0]) continue;
          const key = `${Math.floor(ps[0].x / CITY_TILE_M)},${Math.floor(ps[0].y / CITY_TILE_M)}`;
          let tile = tiles.get(key);
          if (!tile) {
            tile = { path: new Path2D(), x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
            tiles.set(key, tile);
          }
          ps.forEach((p, i) => (i ? tile.path.lineTo(p.x, p.y) : tile.path.moveTo(p.x, p.y)));
          tile.path.closePath();
          tile.x0 = Math.min(tile.x0, ...ps.map((p) => p.x));
          tile.x1 = Math.max(tile.x1, ...ps.map((p) => p.x));
          tile.y0 = Math.min(tile.y0, ...ps.map((p) => p.y));
          tile.y1 = Math.max(tile.y1, ...ps.map((p) => p.y));
        }
      }
      this.city = [...tiles.values()];
    }

    for (const b of map.json.buildings) {
      addLlRing(this.terminals, ap, b.ring);
      addOffsetLlRing(this.airportBuildingsShadow, ap, b.ring, 5, 5);
    }

    for (const pad of map.json.pads) addLlRing(this.pads, ap, pad);
    for (const line of map.json.padLines) addLlLine(this.padLines, ap, line);
    for (const t of map.json.taxiways) {
      const path = new Path2D();
      addLlLine(path, ap, t.pts);
      const feat = { path, w: t.w };
      if (t.lineOnly) addLlLine(this.apronLines, ap, t.pts);
      else if (t.status === 'open') this.openTaxi.push(feat);
      else if (t.status === 'works') this.worksTaxi.push(feat);
      else {
        this.closedTaxi.push(feat);
        // crosses every 40m
        const gpts = t.pts.map((pt) => llToGround(ap, pt));
        let acc = 0;
        let next = 20;
        for (let i = 1; i < gpts.length; i++) {
          const a = gpts[i - 1]!;
          const b = gpts[i]!;
          const seg = Math.hypot(b.x - a.x, b.z - a.z);
          while (next <= acc + seg) {
            const r = seg ? (next - acc) / seg : 0;
            const p = { x: a.x + (b.x - a.x) * r, z: a.z + (b.z - a.z) * r };
            this.closedCrosses.push({ p: rw(ap, p) });
            next += 40;
          }
          acc += seg;
        }
      }
    }

    const open = map.json.taxiways
      .filter((t) => t.status === 'open' && !t.lineOnly)
      .map((t) => ({ w: t.w, pts: t.pts.map((p) => llToGround(ap, p)) }));
    for (const ring of junctionFillets(open)) {
      addP2Line(this.fillets, ap, ring);
      this.fillets.closePath();
    }

    addLlLine(this.runwayLine, ap, map.json.pavement.pts);

    for (const apron of map.json.aprons) {
      // all the same way round, or two that overlap would cut a hole in each other
      const area = apron.reduce((n, a, i) => {
        const b = apron[(i + 1) % apron.length]!;
        return n + a[1] * b[0] - b[1] * a[0];
      }, 0);
      addLlRing(this.aprons, ap, area > 0 ? apron : [...apron].reverse());
    }

    // apron grid
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const apron of map.json.aprons) {
      for (const ll of apron) {
        const r = rw(ap, llToGround(ap, ll));
        if (r.x < minX) minX = r.x;
        if (r.x > maxX) maxX = r.x;
        if (r.y < minY) minY = r.y;
        if (r.y > maxY) maxY = r.y;
      }
    }
    if (Number.isFinite(minX)) {
      const step = 7.5;
      const startX = Math.floor(minX / step) * step;
      const startY = Math.floor(minY / step) * step;
      for (let x = startX; x <= maxX + step; x += step) {
        this.apronGrid.moveTo(x, minY - step);
        this.apronGrid.lineTo(x, maxY + step);
      }
      for (let y = startY; y <= maxY + step; y += step) {
        this.apronGrid.moveTo(minX - step, y);
        this.apronGrid.lineTo(maxX + step, y);
      }
    }

    const landing = ap.runways.find((r) => r.id === ap.config.landing);
    if (landing) {
      // Lines along the runway are laid out on its pavement, x from one paved end to the other: the published
      // heading is rounded, which is metres off at the far end.
      const [p0, p1] = map.json.pavement.pts.map((p) => rw(ap, llToGround(ap, p))) as [Rxy, Rxy];
      const paved = dist(p0, p1);
      const u = { x: (p1.x - p0.x) / paved, y: (p1.y - p0.y) / paved };
      const along = (p: P2) => (rw(ap, p).x - p0.x) * u.x + (rw(ap, p).y - p0.y) * u.y;
      const lines = new Path2D();
      const side = this.runwayPavementW / 2;
      lines.rect(0, -side, paved, 0.9);
      lines.rect(0, side - 0.9, paved, 0.9);
      // before a displaced threshold: a line across it, and arrows along the centreline up to it
      const f = runwayFrame(landing, ap);
      for (const [from, thr] of [
        [0, along(f.thr)],
        [paved, along(at(f, f.lengthM, 0))],
      ] as const) {
        const d = Math.sign(thr - from);
        lines.rect(Math.min(thr, thr + d * 1.8), -side, 1.8, 2 * side);
        for (let tip = thr - d * 8; (tip - d * 30 - from) * d > 0; tip -= d * 42) {
          lines.rect(Math.min(tip - d * 30, tip - d * 9), -0.5, 21, 1);
          lines.moveTo(tip, 0);
          lines.lineTo(tip - d * 10, -2.6);
          lines.lineTo(tip - d * 10, 2.6);
          lines.closePath();
        }
      }
      this.runwayLines.addPath(lines, new DOMMatrix([u.x, u.y, -u.y, u.x, p0.x, p0.y]));

      for (const end of ap.runways) {
        const fe = runwayFrame(end, ap);
        const m = runwayMarkings(end, fe, []);
        this.markings.addPath(pathFromTris(ap, m.tris));
        const des = m.designator;
        this.designators.push({
          number: des.number,
          letter: des.letter,
          numberAt: rw(ap, des.numberAt),
          letterAt: rw(ap, des.letterAt),
          headingDeg: des.headingDeg,
        });
      }
    }

    for (const s of map.stands) {
      const target = s.unused ? this.standLinesUnused : this.standLines;
      addP2Line(target, ap, s.pts);
      if (s.out.length > 0) addP2Line(target, ap, s.out);
      this.stands.push({
        stop: s.stop,
        next: s.pts.length >= 2 ? s.pts[s.pts.length - 2]! : s.stop,
        headingDeg: s.headingDeg,
        maxType: s.maxType,
        maxSpan: s.maxSpan,
        unused: s.unused,
      });
    }

    for (const h of map.holds) this.holds.push({ ...paintedHold(ap, map, h), kind: h.kind });
  }

  draw(g: CanvasRenderingContext2D, f: MapFrame, dpr: number, pal: GroundMapPalette): void {
    const w = f.w;
    const h = f.h;
    const scale = f.scale * dpr;
    const tx = dpr * (w / 2 - f.cx * f.scale);
    const ty = dpr * (h / 2 - f.cy * f.scale);
    const px = (n: number) => n / f.scale;
    const detail = detailAt(f.scale);

    g.save();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = pal.bg;
    g.fillRect(0, 0, w, h);

    g.setTransform(scale, 0, 0, scale, tx, ty);

    // 2. green, trees, water, rivers
    g.fillStyle = pal.grass;
    g.fill(this.green);
    g.fillStyle = pal.tree;
    g.fill(this.trees);
    g.fillStyle = pal.water;
    g.fill(this.water);
    g.strokeStyle = pal.river;
    g.lineWidth = 8;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.stroke(this.rivers);

    // 3. roads
    // from far the city is only a texture: keep it quiet
    g.strokeStyle = detail === 'far' ? pal.roadFar : pal.road;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (const road of this.roads) {
      g.lineWidth = Math.max(px(0.6), road.w);
      g.stroke(road.path);
    }

    // 4. city buildings, only the tiles in view
    const [hw, hh] = [w / 2 / f.scale, h / 2 / f.scale];
    g.fillStyle = detail === 'far' ? pal.cityBuildingFar : pal.cityBuilding;
    g.strokeStyle = pal.cityEdge;
    g.lineWidth = px(0.7);
    for (const t of this.city) {
      if (t.x1 < f.cx - hw || t.x0 > f.cx + hw || t.y1 < f.cy - hh || t.y0 > f.cy + hh) continue;
      g.fill(t.path);
      if (f.scale >= 0.6) g.stroke(t.path);
    }

    // 5. airport ground inside boundary
    g.save();
    g.fillStyle = pal.airportGround;
    g.fill(this.boundary);
    g.clip(this.boundary);
    g.fillStyle = pal.grassAirport;
    g.fill(this.green);
    g.restore();
    g.strokeStyle = pal.boundary;
    g.lineWidth = px(1.2);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.stroke(this.boundary);
    g.strokeStyle = pal.fence;
    g.lineWidth = px(0.8);
    if (f.scale >= 0.6) g.setLineDash([4, 3]);
    else g.setLineDash([]);
    g.stroke(this.fences);
    g.setLineDash([]);

    // 6. shoulders
    g.strokeStyle = pal.shoulder;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (const t of this.openTaxi) {
      g.lineWidth = t.w + 9;
      g.stroke(t.path);
    }
    g.lineWidth = 9;
    g.stroke(this.pads);
    g.lineCap = 'butt';
    g.lineWidth = this.runwayPavementW + 9;
    g.stroke(this.runwayLine);
    g.lineCap = 'round';

    // 7. pavement: first every edge, then every surface, so that no edge shows where two surfaces meet
    const [taxiGrey, apronGrey] = [pal.taxiFill, pal.apronFill];
    g.setLineDash([]);
    g.strokeStyle = pal.taxiEdge;
    g.lineWidth = 6 + px(2);
    g.stroke(this.aprons);
    for (const t of this.openTaxi) {
      g.lineWidth = t.w + px(2);
      g.stroke(t.path);
    }
    g.lineWidth = px(2);
    g.stroke(this.fillets);
    g.stroke(this.pads);
    g.lineCap = 'butt';
    g.lineWidth = this.runwayPavementW + px(2);
    g.stroke(this.runwayLine);
    g.lineCap = 'round';
    // an apron reaches 3 m past its outline: that closes the slit between it and the taxiway along it
    g.strokeStyle = apronGrey;
    g.lineWidth = 6;
    g.stroke(this.aprons);
    g.strokeStyle = taxiGrey;
    g.fillStyle = taxiGrey;
    g.fill(this.fillets);
    g.fill(this.pads);
    for (const t of this.openTaxi) {
      g.lineWidth = t.w;
      g.stroke(t.path);
    }
    // aprons over the taxiways: a lane across an apron is only a painted line
    g.fillStyle = apronGrey;
    g.fill(this.aprons);
    if (f.scale >= 0.9) {
      g.save();
      g.clip(this.aprons);
      g.strokeStyle = pal.apronGrid;
      g.lineWidth = px(0.5);
      g.stroke(this.apronGrid);
      g.restore();
    }

    // works taxiways
    for (const t of this.worksTaxi) {
      g.setLineDash([]);
      g.lineCap = 'butt';
      g.strokeStyle = pal.worksEdge;
      g.lineWidth = t.w + px(3);
      g.setLineDash([px(6), px(4)]);
      g.stroke(t.path);
      g.setLineDash([]);
      g.strokeStyle = pal.worksFill;
      g.lineWidth = t.w;
      g.stroke(t.path);
      g.lineCap = 'round';
    }
    // closed taxiways
    for (const t of this.closedTaxi) {
      g.setLineDash([]);
      g.strokeStyle = pal.closedFill;
      g.lineWidth = t.w;
      g.stroke(t.path);
    }
    g.setLineDash([]);

    // closed crosses (scaled)
    if (this.closedCrosses.length > 0) {
      g.strokeStyle = pal.closedCross;
      g.lineWidth = Math.max(px(1.5), 0.3);
      const s = Math.max(px(3), 2.5);
      g.beginPath();
      for (const c of this.closedCrosses) {
        g.moveTo(c.p.x - s, c.p.y - s);
        g.lineTo(c.p.x + s, c.p.y + s);
        g.moveTo(c.p.x + s, c.p.y - s);
        g.lineTo(c.p.x - s, c.p.y + s);
      }
      g.stroke();
    }

    // runway
    g.lineCap = 'butt';
    g.strokeStyle = pal.runwayFill;
    g.lineWidth = this.runwayPavementW;
    g.stroke(this.runwayLine);
    g.lineCap = 'round';
    g.fillStyle = pal.runwayMarking;
    g.globalAlpha = 0.85;
    g.fill(this.markings);
    g.fill(this.runwayLines);
    g.globalAlpha = 1;

    // runway numbers
    g.fillStyle = pal.runwayMarking;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const landingHdg = this.ap.runways.find((r) => r.id === this.ap.config.landing)?.heading ?? 0;
    for (const d of this.designators) {
      const diff = ((d.headingDeg - landingHdg + 540) % 360) - 180;
      const angle = Math.abs(diff) < 90 ? Math.PI / 2 : -Math.PI / 2;
      const drawText = (text: string, at: Rxy) => {
        g.save();
        g.translate(at.x, at.y);
        g.rotate(angle);
        g.scale(0.65, 1);
        g.font = `700 9px ${UI_FONT}`;
        g.fillText(text, 0, 0);
        g.restore();
      };
      drawText(d.number, d.numberAt);
      if (d.letter) drawText(d.letter, d.letterAt);
    }

    // 9. airport buildings shadow + buildings
    g.fillStyle = pal.buildingShadow;
    g.globalAlpha = 0.6;
    g.fill(this.airportBuildingsShadow);
    g.globalAlpha = 1;
    g.fillStyle = pal.airportBuilding;
    g.fill(this.airportBuildings);
    g.strokeStyle = pal.airportBuildingEdge;
    g.lineWidth = px(1);
    g.stroke(this.airportBuildings);
    g.fillStyle = pal.terminal;
    g.fill(this.terminals);
    g.strokeStyle = pal.terminalEdge;
    g.lineWidth = px(1.2);
    g.stroke(this.terminals);

    // 10. painted lines
    if (detail !== 'far') {
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.setLineDash([]);
      g.strokeStyle = pal.standLineUnused;
      g.lineWidth = Math.max(px(0.9), 0.3);
      g.stroke(this.standLinesUnused);
      g.strokeStyle = pal.standLine;
      g.lineWidth = Math.max(px(0.9), 0.3);
      g.stroke(this.standLines);
      // taxi centrelines for open taxiways
      for (const t of this.openTaxi) {
        g.stroke(t.path);
      }
      g.stroke(this.padLines);
      g.stroke(this.apronLines);
    }

    // 11. stands
    if (detail === 'near') {
      this.drawStands(g, px, pal);
    }

    // 12. holds
    this.drawHolds(g, f, px, pal);

    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.restore();
  }

  private drawStands(g: CanvasRenderingContext2D, px: (n: number) => number, pal: GroundMapPalette): void {
    for (const s of this.stands) {
      if (s.unused) continue;
      const stopR = rw(this.ap, s.stop);
      const nextR = rw(this.ap, s.next);
      const dx = stopR.x - nextR.x;
      const dy = stopR.y - nextR.y;
      const len = Math.hypot(dx, dy) || 1;
      // direction along lead-in toward stop, in runway coords
      const ux = dx / len;
      const uy = dy / len;
      // perpendicular (across lead-in)
      const nx = -uy;
      const ny = ux;

      // stop bar 5m wide across lead-in line
      g.strokeStyle = pal.standStop;
      g.lineWidth = Math.max(px(1), 0.4);
      g.beginPath();
      g.moveTo(stopR.x + nx * 2.5, stopR.y + ny * 2.5);
      g.lineTo(stopR.x - nx * 2.5, stopR.y - ny * 2.5);
      g.stroke();

      // safety box
      // a type without published sizes in the game: a square of the stand's widest wingspan
      const sz = SIZES[s.maxType] ?? { len: s.maxSpan, span: s.maxSpan };
      const boxLen = sz.len + 6;
      const boxW = Math.min(s.maxSpan, sz.span) + 4;
      const dir = headingDirRad(s.headingDeg);
      // front edge 3m ahead of stop in heading direction
      const front = { x: s.stop.x + dir.x * 3, z: s.stop.z + dir.z * 3 };
      const back = { x: front.x - dir.x * boxLen, z: front.z - dir.z * boxLen };
      // right of the heading, on the ground plane (z points south)
      const hrad = (s.headingDeg * Math.PI) / 180;
      const rx = Math.cos(hrad);
      const rz = Math.sin(hrad);
      const hw = boxW / 2;
      const corners = [
        { x: front.x + rx * hw, z: front.z + rz * hw },
        { x: front.x - rx * hw, z: front.z - rz * hw },
        { x: back.x - rx * hw, z: back.z - rz * hw },
        { x: back.x + rx * hw, z: back.z + rz * hw },
      ].map((p) => rw(this.ap, p));
      // chamfer 4m
      const ch = 4;
      const chamfered: Rxy[] = [];
      for (let i = 0; i < corners.length; i++) {
        const prev = corners[(i + corners.length - 1) % corners.length]!;
        const cur = corners[i]!;
        const next = corners[(i + 1) % corners.length]!;
        const d1 = dist(cur, prev);
        const d2 = dist(cur, next);
        const t1 = Math.min(ch, d1 / 2);
        const t2 = Math.min(ch, d2 / 2);
        chamfered.push({
          x: cur.x + ((prev.x - cur.x) * t1) / (d1 || 1),
          y: cur.y + ((prev.y - cur.y) * t1) / (d1 || 1),
        });
        chamfered.push({
          x: cur.x + ((next.x - cur.x) * t2) / (d2 || 1),
          y: cur.y + ((next.y - cur.y) * t2) / (d2 || 1),
        });
      }
      g.strokeStyle = pal.standBox;
      g.lineWidth = px(1);
      g.beginPath();
      chamfered.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
      g.closePath();
      g.stroke();
    }
  }

  private drawHolds(
    g: CanvasRenderingContext2D,
    f: MapFrame,
    px: (n: number) => number,
    pal: GroundMapPalette,
  ): void {
    for (const h of this.holds) {
      if (h.kind === 'intermediate' && detailAt(f.scale) === 'far') continue;
      const a = rw(this.ap, h.a);
      const b = rw(this.ap, h.b);
      if (f.scale < 1 || h.kind === 'intermediate') {
        // simple
        g.save();
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.lineTo(b.x, b.y);
        if (h.kind === 'runway') {
          g.strokeStyle = pal.holdRunway;
          g.lineWidth = px(3);
          g.setLineDash([]);
        } else {
          g.strokeStyle = pal.holdIntermediate;
          g.lineWidth = px(2);
          g.setLineDash([px(5), px(4)]);
        }
        g.stroke();
        g.restore();
        continue;
      }
      // detailed runway hold
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      // unit along hold line
      const ux = dx / len;
      const uy = dy / len;
      // perpendicular
      let nx = -uy;
      let ny = ux;
      // runway side is nearer to runway centreline (y = 0 in runway coords)
      const midY = (a.y + b.y) / 2;
      // test which side of the hold line is closer to y=0
      const testY = midY + ny * 1;
      if (Math.abs(testY) > Math.abs(midY - ny * 1)) {
        nx = -nx;
        ny = -ny;
      }
      // now (nx,ny) points toward runway side (closer to y=0)
      // four lines 0.3 m wide with 0.3 m gaps; the positive offsets are on the runway side
      const centres = [-0.9, -0.3, 0.3, 0.9];
      for (const off of centres) {
        const isRunwaySide = off > 0;
        // draw line across full hold length
        const x1 = a.x + nx * off;
        const y1 = a.y + ny * off;
        const x2 = b.x + nx * off;
        const y2 = b.y + ny * off;
        g.save();
        g.strokeStyle = pal.holdIntermediate;
        g.lineWidth = 0.3;
        if (isRunwaySide) g.setLineDash([0.9, 0.9]);
        else g.setLineDash([]);
        g.beginPath();
        g.moveTo(x1, y1);
        g.lineTo(x2, y2);
        g.stroke();
        g.restore();
      }
      // red bar 0.8m wide beside them on the taxiway side
      const barCentre = -1.05 - 0.4; // 0.8m wide bar, its inner edge at -1.05
      g.save();
      g.strokeStyle = pal.holdRunway;
      g.lineWidth = 0.8;
      g.setLineDash([]);
      g.beginPath();
      g.moveTo(a.x + nx * barCentre, a.y + ny * barCentre);
      g.lineTo(b.x + nx * barCentre, b.y + ny * barCentre);
      g.stroke();
      g.restore();
    }
  }
}
