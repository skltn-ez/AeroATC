/**
 * Aircraft from above, at true size (metres), nose along +x, centred on the middle of the fuselage. The outlines are
 * RexKramer1's AircraftShapesSVG (GPL-3.0), converted by scripts/build-planes.py.
 */
import { sizeFor } from '../core/aircraft/size';
import planes from '../../data/ground/planes.json';
import type { MapFrame } from './groundmap';

type Line = number[]; // [x, y, x, y, ...]
export interface Planform {
  outline: Line[];
  /** Cockpit windows, fin, engines and flaps: the lines inside the outline. */
  detail: Line[];
}

const PLANES = planes as Record<string, Planform>;

export const planform = (type: string): Planform => PLANES[type] ?? PLANES.B738!;

const paths = new Map<string, { outline: Path2D; detail: Path2D }>();

function pathsFor(type: string) {
  let p = paths.get(type);
  if (!p) {
    const shape = planform(type);
    const trace = (lines: Line[]) => {
      const path = new Path2D();
      for (const l of lines) {
        path.moveTo(l[0]!, l[1]!);
        for (let i = 2; i < l.length; i += 2) path.lineTo(l[i]!, l[i + 1]!);
      }
      return path;
    };
    p = { outline: trace(shape.outline), detail: trace(shape.detail) };
    paths.set(type, p);
  }
  return p;
}

/** Draw an aircraft at true scale. `at` is the screen-pixel position of the nose. */
export function drawPlane(
  g: CanvasRenderingContext2D,
  f: MapFrame,
  at: { x: number; y: number } /* px */,
  headingPxRad: number,
  type: string,
  colour: string,
  outlineColour: string,
  detailColour: string,
): void {
  const { len } = sizeFor(type);
  const { outline, detail } = pathsFor(type);
  // never smaller than 9 px, or it can't be seen
  const scale = Math.max(f.scale, 9 / len);
  g.save();
  g.translate(at.x, at.y);
  g.rotate(headingPxRad);
  g.scale(scale, scale);
  g.translate(-len / 2, 0);
  g.lineJoin = 'round';
  g.fillStyle = colour;
  g.strokeStyle = outlineColour;
  g.lineWidth = 1.2 / scale;
  // the dark edge first, so that it doesn't eat into thin wings
  g.stroke(outline);
  g.fill(outline);
  if (len * scale >= 45) {
    g.lineWidth = Math.min(0.8, len * scale * 0.008) / scale;
    g.strokeStyle = detailColour;
    g.stroke(detail);
  }
  g.restore();
}
