import {
  TICK,
  approachName,
  headingVec,
  onRadar,
  priorityTag,
  type Aircraft,
  type Airport,
  type Vec,
} from '../../core';
import {
  conflictIds,
  finalPoint,
  fl3,
  minimumAltitudeMarks,
  runwayEnd,
  smoothPos,
  toScreen,
  type HitMap,
  type Scene,
  type View,
} from '../common';
import { fieldLayout, fieldTextX, measureIn, type FieldAlign } from '../fields';
import { UI_FONT } from '../font';
import { drawRose, hdg3, roseLayout } from '../headings';
import type { ScopeColors } from '../scopePalette';

/** Modern scope: smooth motion, intent lines, conflict prediction, friendly data blocks. */
/** Data block corners: [right of the target, above it]. */
const QUADS: [boolean, boolean][] = [
  [true, true],
  [false, true],
  [true, false],
  [false, false],
];
/** How far the block sits from the target: the normal corner, and one step further out. */
const NEAR = 14;
const FAR = 42;
/** Space kept around each block when testing for overlap, px. */
const SPACE = 3;
/** Last corner each data block used: kept while it is free, so blocks don't jump about between frames. */
const lastQuad = new Map<number, number>();

type Rect = { x: number; y: number; w: number; h: number };
const hits = (a: Rect, b: Rect) =>
  a.x - SPACE < b.x + b.w && b.x - SPACE < a.x + a.w && a.y - SPACE < b.y + b.h && b.y - SPACE < a.y + a.h;
const inside = (r: Rect, view: View) => r.x >= 0 && r.y >= 0 && r.x + r.w <= view.w && r.y + r.h <= view.h;

const PAD = 8;
const BLOCK_H = 38;
const CALLSIGN_FONT = `700 12.5px ${UI_FONT}`;
const LINE_FONT = `12px ${UI_FONT}`;
const TYPE_FONT = `11.5px ${UI_FONT}`;
const SMALL_FONT = `11px ${UI_FONT}`;

interface DataCell {
  text: string;
  widest: string;
  align: FieldAlign;
  before: number;
}

export function drawModern(
  ctx: CanvasRenderingContext2D,
  view: View,
  scene: Scene,
  ap: Airport,
  C: ScopeColors,
): HitMap {
  const hit: HitMap = { targets: [], labels: [] };
  /** Conflict banners and data blocks already drawn: later data blocks take a free corner. */
  const taken: Rect[] = [];
  const S = (p: Vec) => toScreen(view, p);
  const { sim } = scene;
  ctx.clearRect(0, 0, view.w, view.h);
  ctx.lineWidth = 1;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  // range rings
  const o = S({ x: 0, y: 0 });
  ctx.strokeStyle = C.ring;
  ctx.fillStyle = C.ringText;
  ctx.font = SMALL_FONT;
  for (let r = 10; r <= 60; r += 10) {
    ctx.beginPath();
    ctx.arc(o.x, o.y, r * view.scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillText(r === 40 ? '40 NM' : String(r), o.x + r * view.scale + 4, o.y - 4);
  }

  // TMA boundary
  ctx.strokeStyle = C.tma;
  ctx.setLineDash([2, 5]);
  ctx.beginPath();
  ap.airspace.poly.forEach((p, i) => {
    const s = S(p);
    if (i) ctx.lineTo(s.x, s.y);
    else ctx.moveTo(s.x, s.y);
  });
  ctx.closePath();
  ctx.stroke();

  // minimum safe altitudes
  if (ap.minimumAltitudes) {
    const m = minimumAltitudeMarks(ap);
    ctx.strokeStyle = C.fix;
    ctx.fillStyle = C.fixText;
    ctx.globalAlpha = 0.45;
    ctx.setLineDash([2, 6]);
    for (const [p1, p2] of m.lines) {
      const s1 = S(p1);
      const s2 = S(p2);
      ctx.beginPath();
      ctx.moveTo(s1.x, s1.y);
      ctx.lineTo(s2.x, s2.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.font = SMALL_FONT;
    for (const l of m.labels) {
      const s = S(l.at);
      ctx.fillText(`MSA ${Math.round(l.ft / 100)}`, s.x - 14, s.y + 4);
    }
    ctx.globalAlpha = 1;
  }

  // final approach course with 5 NM ticks
  const rwy = sim.env.landing;
  const finalNm = rwy.vor ? 25 : 18;
  const a = S(rwy.pos);
  const b = S(finalPoint(rwy, finalNm));
  ctx.strokeStyle = C.final;
  ctx.setLineDash([6, 6]);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  ctx.setLineDash([]);
  const side = headingVec(rwy.heading + 90, 0.45);
  for (let d = 5; d <= (rwy.vor ? 20 : 15); d += 5) {
    const p = finalPoint(rwy, d);
    const p1 = S({ x: p.x + side.x, y: p.y + side.y });
    const p2 = S({ x: p.x - side.x, y: p.y - side.y });
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  }

  // lesson guide: the path to fly, faint so the traffic stays on top
  if (scene.guide) {
    ctx.strokeStyle = C.guide;
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 6]);
    ctx.beginPath();
    scene.guide.path.forEach((p, i) => {
      const s = S(p);
      if (i) ctx.lineTo(s.x, s.y);
      else ctx.moveTo(s.x, s.y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
    ctx.save();
    ctx.fillStyle = C.guideText;
    ctx.font = `600 ${SMALL_FONT}`;
    for (const l of scene.guide.labels) {
      const s = S(l.at);
      ctx.textAlign = l.left ? 'right' : 'left';
      ctx.fillText(l.text, s.x + (l.left ? -6 : 6), s.y - 4);
    }
    ctx.restore();
  }

  // runways (each physical runway once)
  ctx.strokeStyle = C.runway;
  ctx.lineWidth = Math.max(2, Math.min(4, view.scale * 0.25));
  ctx.lineCap = 'round';
  ap.runways.forEach((r, i) => {
    if (i % 2) return;
    const p1 = S(r.pos);
    const p2 = S(runwayEnd(r));
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  });
  ctx.lineCap = 'butt';
  ctx.lineWidth = 1.2;

  // fixes
  const major = new Set([...ap.stars.map((s) => s.iaf), ...ap.departures.exits, ...(ap.majorFixes ?? [])]);
  ctx.font = SMALL_FONT;
  for (const [name, pos] of Object.entries(ap.fixes)) {
    const isMajor = major.has(name);
    if (!isMajor && view.scale < 9) continue;
    const s = S(pos);
    ctx.strokeStyle = C.fix;
    ctx.globalAlpha = isMajor ? 1 : 0.6;
    ctx.beginPath();
    ctx.moveTo(s.x, s.y - 6);
    ctx.lineTo(s.x + 7, s.y + 6);
    ctx.lineTo(s.x - 7, s.y + 6);
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = C.fixText;
    ctx.fillText(name, s.x + 11, s.y + 5);
  }
  ctx.globalAlpha = 1;

  const { loss, predicted } = conflictIds(sim.conflicts);
  const pos = new Map<number, Vec>();
  for (const ac of sim.aircraft.filter(onRadar)) pos.set(ac.id, S(smoothPos(ac, scene.tickFraction, TICK)));

  if (scene.showHeadings) {
    const sel = scene.selectedId !== null ? sim.byId(scene.selectedId) : undefined;
    const selPos = sel ? pos.get(sel.id) : undefined;
    const rose = roseLayout(view, o, selPos ?? null);
    drawRose(
      ctx,
      rose,
      sel && selPos ? sel.hdg : null,
      { ring: C.roseRing, text: C.dim, heading: C.blue },
      UI_FONT,
    );
  }

  // intent lines
  if (scene.showIntent) {
    ctx.setLineDash([3, 4]);
    for (const ac of sim.aircraft.filter(onRadar)) {
      if (ac.comms !== 'app') continue;
      const p = pos.get(ac.id)!;
      let to: Vec | null = null;
      if (ac.nav.mode === 'heading') {
        const v = headingVec(ac.tgtHdg, Math.max(3, (ac.gs / 3600) * 90));
        to = S({ x: ac.pos.x + v.x, y: ac.pos.y + v.y });
      } else if (ac.nav.mode === 'direct' || ac.nav.mode === 'hold') to = S(ap.fixes[ac.nav.fix]!);
      if (!to) continue;
      const sel = ac.id === scene.selectedId || ac.id === scene.heardId;
      ctx.strokeStyle = sel ? C.intentSelected : C.intent;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  // trails
  if (scene.showTrails) {
    ctx.fillStyle = C.dim;
    for (const ac of sim.aircraft.filter(onRadar)) {
      ac.trail.slice(0, 4).forEach((t, i) => {
        const s = S(t);
        ctx.globalAlpha = i === 0 ? 1 : 0.55 - i * 0.13;
        ctx.beginPath();
        ctx.arc(s.x, s.y, 1.6, 0, Math.PI * 2);
        ctx.fill();
      });
    }
    ctx.globalAlpha = 1;
  }

  // conflicts
  if (scene.showConflicts) {
    for (const c of sim.conflicts) {
      const p1 = pos.get(c.a);
      const p2 = pos.get(c.b);
      if (!p1 || !p2) continue;
      const hot = c.kind !== 'predicted';
      const col = hot ? C.red : C.amber;
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      const mx = (p1.x + p2.x) / 2;
      const my = (p1.y + p2.y) / 2;
      ctx.setLineDash([4, 4]);
      ctx.fillStyle = hot ? C.conflictHotFill : C.conflictCoolFill;
      ctx.beginPath();
      ctx.arc(mx, my, Math.max(24, Math.hypot(p1.x - p2.x, p1.y - p2.y) / 2 + 14), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      const title =
        c.kind === 'loss'
          ? 'SEPARATION LOST'
          : c.kind === 'wake'
            ? `WAKE ${c.required} NM`
            : `CONFLICT ${c.timeTo}s`;
      const detail = `${c.dist.toFixed(1)} NM · ${Math.round(c.altDiff / 100) * 100} ft`;
      ctx.font = `700 11.5px ${UI_FONT}`;
      const tw = measureIn(ctx, title);
      ctx.font = SMALL_FONT;
      const w = Math.max(tw, measureIn(ctx, detail)) + 16;
      // beside the pair, but never cut off at the edge
      const bx = Math.max(0, Math.min(view.w - w, mx + 30));
      const by = Math.max(0, Math.min(view.h - 34, my - 44));
      const box = { x: bx, y: by, w, h: 34 };
      taken.push(box);
      ctx.fillStyle = hot ? C.redBg : C.amberBg;
      ctx.beginPath();
      ctx.roundRect(box.x, box.y, box.w, box.h, 5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.font = `700 11.5px ${UI_FONT}`;
      ctx.fillText(title, bx + 8, by + 15);
      ctx.font = SMALL_FONT;
      ctx.fillStyle = hot ? C.redBoxText : C.amberBoxText;
      ctx.fillText(detail, bx + 8, by + 28);
    }
  }

  // aircraft
  const apName = approachName(rwy);
  for (const ac of sim.aircraft.filter(onRadar)) {
    const p = pos.get(ac.id)!;
    if (p.x < -80 || p.y < -80 || p.x > view.w + 80 || p.y > view.h + 80) continue;
    const selected = ac.id === scene.selectedId || ac.id === scene.heardId;
    const est = ac.nav.mode === 'loc' || ac.nav.mode === 'rollout';
    const mine = ac.comms === 'app';
    const terrain = sim.terrainAlerts.has(ac.id);
    const alert = loss.has(ac.id) || (scene.showConflicts && predicted.has(ac.id));
    const col = selected
      ? C.blue
      : loss.has(ac.id)
        ? C.red
        : alert || terrain
          ? C.amber
          : est
            ? C.green
            : mine
              ? C.text
              : C.dim;
    hit.targets.push({ id: ac.id, x: p.x, y: p.y });

    if (scene.halos?.has(ac.id)) {
      // separation ring: radius = separation minimum
      ctx.strokeStyle = col;
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, (ap.separationNm ?? 3) * view.scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (selected) {
      ctx.fillStyle = C.selectFill;
      ctx.strokeStyle = C.blue;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    if (ac.id === scene.heardId) {
      ctx.strokeStyle = C.heard;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 20, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = col;
    if (ac.kind === 'departure') {
      // departures: triangle (shape, not only colour, tells them apart)
      ctx.beginPath();
      ctx.moveTo(p.x - 5, p.y - 4);
      ctx.lineTo(p.x + 5, p.y - 4);
      ctx.lineTo(p.x, p.y + 5);
      ctx.closePath();
      ctx.fill();
    } else ctx.fillRect(p.x - 4, p.y - 4, 8, 8);

    // an aircraft off the canvas gets no block
    if (!inside({ x: p.x, y: p.y, w: 0, h: 0 }, view)) continue;

    // data block
    const line1 =
      ac.callsign +
      (ac.priority ? ` ${priorityTag(ac.priority)}` : '') +
      (mine && scene.isNew(ac.callsign) ? ' •' : '');
    ctx.font = CALLSIGN_FONT;
    const w1 = measureIn(ctx, line1);
    let typeW = 0;
    if (selected) {
      ctx.font = TYPE_FONT;
      typeW = measureIn(ctx, ac.type);
    }
    ctx.font = LINE_FONT;
    const space = measureIn(ctx, ' ');
    const cells = dataCells(ac, mine, apName, scene.showHeadings, space);
    const boxes = fieldLayout(
      (s) => measureIn(ctx, s),
      cells.map((c) => ({ widest: c.widest, before: c.before })),
    );
    const last = boxes.at(-1);
    const line2W = last ? last.x + last.w : 0;
    const w = Math.ceil(Math.max(w1 + (selected ? typeW + 8 : 0), line2W) + PAD * 2);
    const blockAt = (slot: number, clamp: boolean): Rect => {
      const [right, up] = QUADS[slot % 4]!;
      const gap = slot >= 4 ? FAR : NEAR;
      let x = right ? p.x + gap : p.x - gap - w;
      let y = up ? p.y - gap - BLOCK_H : p.y + gap;
      if (clamp) {
        x = Math.max(0, Math.min(view.w - w, x));
        y = Math.max(0, Math.min(view.h - BLOCK_H, y));
      }
      return { x, y, w, h: BLOCK_H };
    };
    // corner: the last one used, else one by id (so blocks on final alternate), then the rest
    const byId = (ac.id % 2 === 0 ? 0 : 1) + (ac.id % 4 < 2 ? 0 : 2);
    const order = [byId, 0, 1, 2, 3, 4, 5, 6, 7].filter((q, i, all) => all.indexOf(q) === i);
    const lastQ = lastQuad.get(ac.id);
    if (lastQ !== undefined) {
      const at = order.indexOf(lastQ);
      if (at > 0) {
        order.splice(at, 1);
        order.unshift(lastQ);
      }
    }
    const overlaps = (b: Rect) => taken.some((t) => hits(t, b));
    let slot = order[0]!;
    let box: Rect | null = null;
    // free corners that lie inside, then the same shifted along the edge until inside
    for (const q of order) {
      const b = blockAt(q, false);
      if (inside(b, view) && !overlaps(b)) {
        slot = q;
        box = b;
        break;
      }
    }
    if (!box) {
      for (const q of order) {
        const b = blockAt(q, true);
        if (!overlaps(b)) {
          slot = q;
          box = b;
          break;
        }
      }
    }
    // overlap comes second to being inside
    box ??= blockAt(slot, true);
    lastQuad.set(ac.id, slot);
    taken.push(box);

    // leader line to the nearest point of the block
    const lx = Math.max(box.x, Math.min(p.x, box.x + box.w));
    const ly = Math.max(box.y, Math.min(p.y, box.y + box.h));
    ctx.strokeStyle = selected ? C.blue : C.leader;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const ldx = lx - p.x;
    const ldy = ly - p.y;
    const len = Math.hypot(ldx, ldy);
    const start = len > 8 ? 8 : 0;
    ctx.moveTo(p.x + (len ? (ldx / len) * start : 0), p.y + (len ? (ldy / len) * start : 0));
    ctx.lineTo(lx, ly);
    ctx.stroke();
    if (selected) {
      ctx.fillStyle = C.blueBg;
      ctx.beginPath();
      ctx.roundRect(box.x, box.y, box.w, box.h, 5);
      ctx.fill();
      ctx.stroke();
    }
    ctx.font = CALLSIGN_FONT;
    ctx.fillStyle = selected
      ? C.blueBgText
      : alert
        ? loss.has(ac.id)
          ? C.red
          : C.amberText
        : est
          ? C.green
          : mine
            ? C.text
            : C.dim;
    ctx.fillText(line1, box.x + PAD, box.y + 16);
    if (selected) {
      ctx.font = TYPE_FONT;
      ctx.fillStyle = C.blueBgText;
      ctx.fillText(ac.type, box.x + box.w - PAD - typeW, box.y + 16);
    }
    ctx.font = LINE_FONT;
    ctx.fillStyle = selected ? C.blueText : est ? C.green : mine ? C.sub : C.fixText;
    cells.forEach((c, i) => {
      const b = boxes[i]!;
      ctx.fillText(c.text, box.x + PAD + fieldTextX(b, measureIn(ctx, c.text), c.align), box.y + 32);
    });
    if (terrain) {
      ctx.font = `700 ${SMALL_FONT}`;
      ctx.fillStyle = C.amber;
      const lowY = box.y + BLOCK_H + 12 <= view.h - 2 ? box.y + BLOCK_H + 12 : Math.max(12, box.y - 5);
      ctx.fillText('LOW ALT', box.x, lowY);
    }
    hit.labels.push({ id: ac.id, rect: box });
  }
  return hit;
}

/** Level, trend, cleared level, speed, hold and heading as fixed-width fields. */
function dataCells(
  ac: Readonly<Aircraft>,
  mine: boolean,
  apName: 'ILS' | 'VOR',
  showHeadings: boolean,
  space: number,
): DataCell[] {
  const spd = String(Math.round(ac.ias / 10) * 10);
  const heading: DataCell[] = showHeadings
    ? [{ text: `${hdg3(ac.hdg)}°`, widest: '888°', align: 'right', before: space }]
    : [];
  if (ac.nav.mode === 'rollout' || ac.phase === 'vacating')
    return [{ text: 'LANDED', widest: 'LANDED', align: 'left', before: 0 }];
  if (ac.nav.mode === 'loc') {
    const name = ac.gsEstablished || apName === 'VOR' ? apName : 'LOC';
    return [
      { text: name, widest: 'VOR', align: 'left', before: 0 },
      { text: fl3(ac.alt), widest: '888', align: 'right', before: space },
      { text: spd, widest: '888', align: 'right', before: space },
      ...heading,
    ];
  }
  if (!mine && ac.comms === 'none')
    return [
      { text: fl3(ac.alt), widest: '888', align: 'right', before: 0 },
      { text: spd, widest: '888', align: 'right', before: space },
      ...heading,
    ];
  const d = ac.tgtAlt - ac.alt;
  const arrow = Math.abs(d) < 100 ? '=' : d > 0 ? '↑' : '↓';
  const cells: DataCell[] = [
    { text: fl3(ac.alt), widest: '888', align: 'right', before: 0 },
    { text: arrow, widest: '↓', align: 'center', before: 0 },
    { text: fl3(ac.tgtAlt), widest: '888', align: 'right', before: 0 },
    { text: spd, widest: '888', align: 'right', before: space },
  ];
  if (ac.nav.mode === 'hold') cells.push({ text: ' H', widest: ' H', align: 'left', before: 0 });
  return [...cells, ...heading];
}
