import { headingVec, type Vec } from '../core';
import type { View } from './common';

export function hdg3(deg: number): string {
  const n = Math.round(deg);
  const m = ((n % 360) + 360) % 360;
  const v = m === 0 ? 360 : m;
  return String(v).padStart(3, '0');
}

export function roseLayout(
  view: View,
  airport: Vec,
  selected: Vec | null,
): { x: number; y: number; r: number } {
  if (selected) {
    const r = Math.max(90, Math.min(170, Math.min(view.w, view.h) * 0.24));
    return { x: selected.x, y: selected.y, r };
  }
  return { x: airport.x, y: airport.y, r: Math.min(view.w, view.h) * 0.36 };
}

export interface RoseColors {
  ring: string;
  text: string;
  heading: string;
}

export function drawRose(
  ctx: CanvasRenderingContext2D,
  rose: { x: number; y: number; r: number },
  hdg: number | null,
  colors: RoseColors,
  font: string,
): void {
  ctx.save();
  const { x: cx, y: cy, r } = rose;

  // ring
  ctx.strokeStyle = colors.ring;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();

  // ticks and labels
  ctx.fillStyle = colors.text;
  ctx.font = `10px ${font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let d = 0; d < 360; d += 10) {
    const hv = headingVec(d, 1);
    const dx = hv.x;
    const dy = -hv.y; // screen y grows downwards
    const major = d % 30 === 0;
    const len = major ? 10 : 5;
    ctx.strokeStyle = colors.ring;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx + dx * r, cy + dy * r);
    ctx.lineTo(cx + dx * (r - len), cy + dy * (r - len));
    ctx.stroke();
    if (major) {
      ctx.fillStyle = colors.text;
      ctx.fillText(hdg3(d), cx + dx * (r + 14), cy + dy * (r + 14));
    }
  }

  // selected heading
  if (hdg !== null) {
    const hv = headingVec(hdg, 1);
    const dx = hv.x;
    const dy = -hv.y;
    ctx.strokeStyle = colors.heading;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(cx + dx * 16, cy + dy * 16);
    ctx.lineTo(cx + dx * r, cy + dy * r);
    ctx.stroke();
    ctx.fillStyle = colors.heading;
    ctx.font = `700 12px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(hdg3(hdg), cx + dx * (r + 32), cy + dy * (r + 32));
  }

  ctx.restore();
}
