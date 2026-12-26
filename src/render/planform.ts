/**
 * Aircraft top-down shapes (metres), centred on the middle of the fuselage, nose along +x.
 * Pure geometry; the canvas drawer uses the same outlines at true scale.
 */
import { sizeFor } from '../core/aircraft/size';
import type { MapFrame } from './groundmap';

type Ring = number[]; // [x,y, x,y, ...]

const TURBOPROPS = new Set(['AT72', 'DH8D']);

function fuselageWidth(len: number, type: string): number {
  if (len > 55) return 5.6;
  if (TURBOPROPS.has(type)) return 2.8;
  return 3.9;
}

function mirrorY(ring: Ring): Ring {
  // ring is assumed to be the right side (y >= 0) in order; build full symmetric ring.
  const out: Ring = [];
  for (let i = 0; i < ring.length; i += 2) out.push(ring[i]!, ring[i + 1]!);
  for (let i = ring.length - 2; i >= 0; i -= 2) out.push(ring[i]!, -ring[i + 1]!);
  return out;
}

function makeFuselage(len: number, w: number): Ring {
  const hw = w / 2;
  const nose = len / 2;
  const tail = -len / 2;
  const noseLen = Math.min(len * 0.18, 5.5);
  const tailLen = Math.min(len * 0.28, 10);
  const midFront = nose - noseLen;
  const midBack = tail + tailLen;
  // build right side then mirror
  const right: Ring = [];
  const n = 28; // >= 24 points overall
  // nose tip to midFront along right side (upper in y)
  for (let i = 0; i <= n / 4; i++) {
    const t = i / (n / 4);
    // elliptical nose
    const x = nose - noseLen * (1 - Math.cos((t * Math.PI) / 2));
    const y = hw * Math.sin((t * Math.PI) / 2);
    right.push(x, y);
  }
  // midFront to midBack (straight-ish)
  right.push(midFront - (midFront - midBack) * 0.33, hw);
  right.push(midBack, hw * 0.7);
  // tail taper
  for (let i = 1; i <= 4; i++) {
    const t = i / 4;
    const x = midBack + (tail - midBack) * t;
    const y = hw * (0.7 * (1 - t) + 0.15 * t);
    right.push(x, y);
  }
  // tail end
  right.push(tail, hw * 0.12);
  return mirrorY(right);
}

/** Where the wing's front edge meets the fuselage, and how far it goes back per metre of span. */
function wingEdge(len: number, turboprop: boolean): { root: number; slope: number } {
  return turboprop ? { root: len * 0.09, slope: 0.02 } : { root: len * 0.13, slope: len > 55 ? 0.6 : 0.52 };
}

function makeWing(span: number, len: number, turboprop: boolean): Ring {
  const half = span / 2;
  const { root, slope } = wingEdge(len, turboprop);
  const chord = turboprop ? len * 0.095 : len * 0.18;
  const tip = turboprop ? len * 0.055 : len * 0.04;
  const tipLE = root - half * slope;
  // the inner third of a jet's trailing edge is nearly straight across, then it sweeps back
  const kink = half * 0.35;
  const kinkTE = turboprop ? root - chord : root - chord - len * 0.008;
  return mirrorY([root, 0.4, tipLE, half, tipLE - tip, half, kinkTE, kink, root - chord, 0.4]);
}

function makeTailplane(span: number, len: number): Ring {
  const half = span * 0.18;
  const rootLE = -len / 2 + len * 0.18;
  const rootTE = -len / 2 + len * 0.04;
  const tipLE = rootLE - len * 0.08;
  const tipTE = rootTE - len * 0.02;
  const right: Ring = [rootLE, 0.4, tipLE, half, tipTE, half, rootTE, 0.4];
  return mirrorY(right);
}

function makeEngineBox(cx: number, cy: number, len: number, w: number): Ring {
  const hl = len / 2;
  const hw = w / 2;
  // rounded-ish box
  return [
    cx + hl,
    cy - hw,
    cx + hl,
    cy + hw,
    cx - hl * 0.6,
    cy + hw,
    cx - hl,
    cy + hw * 0.6,
    cx - hl,
    cy - hw * 0.6,
    cx - hl * 0.6,
    cy - hw,
  ];
}

function makeEngines(span: number, len: number, turboprop: boolean): Ring[] {
  const { root, slope } = wingEdge(len, turboprop);
  const y = (span / 2) * (turboprop ? 0.3 : 0.33);
  const front = root - y * slope;
  if (turboprop) {
    // a nacelle through the wing, and the propeller disc seen from above as a thin bar
    const l = len * 0.17;
    const nose = front + len * 0.075;
    return [y, -y].flatMap((c) => [
      makeEngineBox(nose - l / 2, c, l, 1.3),
      [nose, c - 1.95, nose + 0.25, c - 1.95, nose + 0.25, c + 1.95, nose, c + 1.95],
    ]);
  }
  const l = len * 0.11;
  const w = len > 55 ? 3 : 2.2;
  return [y, -y].map((c) => makeEngineBox(front + len * 0.025, c, l, w));
}

/** Top-down aircraft outlines in metres, nose along +x, centred on the fuselage middle. */
export function planform(type: string): number[][] {
  const sz = sizeFor(type);
  const len = sz.len;
  const span = sz.span;
  const turboprop = TURBOPROPS.has(type);
  const fw = fuselageWidth(len, type);
  // engines first: a jet's hang under the wing
  const engines = makeEngines(span, len, turboprop);
  const wing = makeWing(span, len, turboprop);
  const rings: number[][] = turboprop ? [wing, ...engines] : [...engines, wing];
  const tail = makeTailplane(span, len);
  if (tail.length > 0) rings.push(tail);
  rings.push(makeFuselage(len, fw));
  return rings;
}

/** Draw an aircraft at true scale. `at` is the screen-pixel position of the nose. */
export function drawPlane(
  g: CanvasRenderingContext2D,
  f: MapFrame,
  at: { x: number; y: number } /* px */,
  headingPxRad: number,
  type: string,
  colour: string,
): void {
  const sz = sizeFor(type);
  const rings = planform(type);
  let scale = f.scale; // pixels per metre
  if (sz.len * scale < 9) scale = 9 / sz.len;
  g.save();
  g.translate(at.x, at.y);
  g.rotate(headingPxRad);
  g.scale(scale, scale);
  // nose is at +len/2 in model coords; we want nose at origin
  g.translate(-sz.len / 2, 0);
  g.fillStyle = colour;
  g.strokeStyle = '#07090d';
  g.lineWidth = 0.8 / scale;
  for (const ring of rings) {
    if (ring.length < 6) continue;
    g.beginPath();
    g.moveTo(ring[0]!, ring[1]!);
    for (let i = 2; i < ring.length; i += 2) g.lineTo(ring[i]!, ring[i + 1]!);
    g.closePath();
    g.fill();
    g.stroke();
  }
  g.restore();
}
