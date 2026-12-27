/**
 * Ground map view maths: is a point in the free part of the map, a frame that shows two points,
 * and where a label that points at an off-screen point sits. Pure, no DOM.
 */
import type { Airport } from '../core';
import type { P2 } from '../core/ground/graph';
import { toPx, toRunway, type MapFrame } from './groundmap';

/** Pixels of the canvas covered by buttons and panels, on each side. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type EdgeDir = '←' | '→' | '↑' | '↓' | '↖' | '↗' | '↘' | '↙';

function freePart(f: MapFrame, insets: Insets) {
  const left = Math.max(0, Math.min(f.w, insets.left));
  const right = Math.max(left, f.w - Math.max(0, Math.min(f.w, insets.right)));
  const top = Math.max(0, Math.min(f.h, insets.top));
  const bottom = Math.max(top, f.h - Math.max(0, Math.min(f.h, insets.bottom)));
  return { left, right, top, bottom, w: right - left, h: bottom - top };
}

/** Is the ground point at least `margin` px inside the free part of the canvas? */
export function inView(
  ap: Pick<Airport, 'config' | 'runways'>,
  f: MapFrame,
  p: P2,
  insets: Insets,
  margin = 40,
): boolean {
  const r = freePart(f, insets);
  if (r.w < margin * 2 || r.h < margin * 2) return false;
  const at = toPx(ap, f, p);
  return (
    at.x >= r.left + margin && at.x <= r.right - margin && at.y >= r.top + margin && at.y <= r.bottom - margin
  );
}

/** The same frame up to a fraction of a pixel. */
function sameFrame(a: MapFrame, b: MapFrame): boolean {
  return (
    a.w === b.w &&
    a.h === b.h &&
    Math.abs(a.scale - b.scale) < 1e-6 &&
    Math.abs(a.cx - b.cx) * b.scale < 0.01 &&
    Math.abs(a.cy - b.cy) * b.scale < 0.01
  );
}

/**
 * Move the frame so the two ground points are at `margin` px inside the free part.
 * panFrame and zoomFrame clamp to the base view, which would push a far point back out,
 * so the centre is set here directly; the scale never goes below the base scale.
 */
export function frameBoth(
  ap: Pick<Airport, 'config' | 'runways'>,
  base: MapFrame,
  f: MapFrame,
  a: P2,
  b: P2,
  insets: Insets,
  margin = 60,
): MapFrame {
  if (inView(ap, f, a, insets, margin) && inView(ap, f, b, insets, margin)) return f;
  const r = freePart(f, insets);
  const ra = toRunway(ap, a);
  const rb = toRunway(ap, b);
  const spanX = Math.abs(ra.x - rb.x);
  const spanY = Math.abs(ra.y - rb.y);
  const fx = (r.left + r.right) / 2;
  const fy = (r.top + r.bottom) / 2;
  const midX = (ra.x + rb.x) / 2;
  const midY = (ra.y + rb.y) / 2;

  // Keep the margin asked for if it fits; otherwise settle for the least margin that does.
  for (const m of [margin, Math.min(margin, 40), 14, 0]) {
    const availW = r.w - m * 2;
    const availH = r.h - m * 2;
    if (availW <= 0 || availH <= 0) continue;
    let scale = f.scale;
    if (spanX > 0) scale = Math.min(scale, availW / spanX);
    if (spanY > 0) scale = Math.min(scale, availH / spanY);
    if (scale < base.scale) scale = base.scale;
    const fits = (spanX === 0 || spanX * scale <= availW) && (spanY === 0 || spanY * scale <= availH);
    if (!fits && m > 0) continue;
    const nf: MapFrame = {
      ...f,
      scale: scale * (1 - 1e-9),
      cx: midX - (fx - f.w / 2) / scale,
      cy: midY - (fy - f.h / 2) / scale,
    };
    return sameFrame(nf, f) ? f : nf;
  }
  return f;
}

/** Where a box of `size` fits in the free part, on the line from the free centre to an off-screen point. */
export function edgeLabel(
  ap: Pick<Airport, 'config' | 'runways'>,
  f: MapFrame,
  p: P2,
  insets: Insets,
  size: { w: number; h: number },
): { x: number; y: number; dir: EdgeDir } | null {
  if (inView(ap, f, p, insets, 14)) return null;
  const r = freePart(f, insets);
  const pad = 4;
  const minX = r.left + size.w / 2 + pad;
  const maxX = r.right - size.w / 2 - pad;
  const minY = r.top + size.h / 2 + pad;
  const maxY = r.bottom - size.h / 2 - pad;
  if (minX > maxX || minY > maxY) return null;

  const at = toPx(ap, f, p);
  const cx = (r.left + r.right) / 2;
  const cy = (r.top + r.bottom) / 2;
  const dx = at.x - cx;
  const dy = at.y - cy;
  const angle = Math.atan2(dy, dx);
  const dirs: [EdgeDir, number][] = [
    ['→', 0],
    ['↘', Math.PI / 4],
    ['↓', Math.PI / 2],
    ['↙', (3 * Math.PI) / 4],
    ['←', Math.PI],
    ['↖', (-3 * Math.PI) / 4],
    ['↑', -Math.PI / 2],
    ['↗', -Math.PI / 4],
  ];
  let dir: EdgeDir = '→';
  let best = Infinity;
  for (const [d, a] of dirs) {
    let diff = Math.abs(angle - a);
    if (diff > Math.PI) diff = Math.PI * 2 - diff;
    if (diff < best) {
      best = diff;
      dir = d;
    }
  }

  let t = 1;
  if (dx !== 0) t = Math.min(t, (dx > 0 ? maxX - cx : minX - cx) / dx);
  if (dy !== 0) t = Math.min(t, (dy > 0 ? maxY - cy : minY - cy) / dy);
  t = Math.max(0, t);
  const ox = cx + dx * t;
  const oy = cy + dy * t;
  return { x: ox - size.w / 2, y: oy - size.h / 2, dir };
}
