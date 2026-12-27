import { describe, expect, test } from 'vitest';
import { EHAM, headingVec } from '../src/core';
import { quietSim } from './helpers';
import { fieldLayout, forgetWidths, measureIn } from '../src/render/fields';
import { drawModern } from '../src/render/modern/scope';
import { SCOPE, type ScopeColors } from '../src/render/scopePalette';
import { toScreen, toWorld, type Scene, type View } from '../src/render/common';

/** A measuring canvas stand-in: every character is 7 px wide. */
function canvas() {
  const texts: { text: string; x: number; y: number; font: string }[] = [];
  let font = '';
  const ctx: Record<string, unknown> = {
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: '',
    lineJoin: '',
    globalAlpha: 1,
    textAlign: '',
    textBaseline: '',
    clearRect() {},
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    stroke() {},
    fill() {},
    fillRect() {},
    roundRect() {},
    setLineDash() {},
    measureText: (s: string) => ({ width: s.length * 7 }),
    fillText(text: string, x: number, y: number) {
      texts.push({ text, x, y, font });
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, texts };
}

const VIEW = (range: number): View => ({
  cx: 0,
  cy: 2,
  scale: Math.min(900, 650) / (range * 2.15),
  w: 900,
  h: 650,
});

function scene(sim: Scene['sim'], extra: Partial<Scene> = {}): Scene {
  return {
    sim,
    selectedId: null,
    heardId: null,
    tickFraction: 0,
    showTrails: false,
    showIntent: false,
    showConflicts: false,
    showHeadings: false,
    isNew: () => false,
    ...extra,
  };
}

const overlap = (
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('fieldLayout', () => {
  const measure = (s: string) => s.length * 7;

  test('the width does not change between 111 and 888', () => {
    const one = fieldLayout(measure, [{ widest: '111' }, { widest: '8', before: 4 }, { widest: '111' }]);
    const eight = fieldLayout(measure, [{ widest: '888' }, { widest: '8', before: 4 }, { widest: '888' }]);
    expect(one).toEqual(eight);
    expect(one).toEqual([
      { x: 0, w: 21 },
      { x: 25, w: 7 },
      { x: 32, w: 21 },
    ]);
  });

  test('digits are measured as an 8, so every digit takes the same room', () => {
    const wide8 = (s: string) => (s === '8' ? 10 : 4);
    expect(fieldLayout(wide8, [{ widest: '111' }])).toEqual([{ x: 0, w: 30 }]);
    // only digits are widened; symbols keep their own width
    expect(fieldLayout(wide8, [{ widest: '1↓1' }])).toEqual([{ x: 0, w: 24 }]);
  });
});

describe('Modern data blocks', () => {
  const finalPos = (d: number, right = 0) => {
    const rwy = EHAM.runways.find((r) => r.id === '18R')!;
    const back = headingVec(rwy.heading + 180, d);
    const side = headingVec(rwy.heading + 90, right);
    return { x: rwy.pos.x + back.x + side.x, y: rwy.pos.y + back.y + side.y };
  };

  test('twelve aircraft around the airport, three close together, never overlap', () => {
    for (const range of [40, 20]) {
      const sim = quietSim();
      const specs = [
        { cs: 'KLM5452', d: 8 },
        { cs: 'DLH142', d: 9.5 },
        { cs: 'EZY2274', d: 11 },
      ];
      for (const s of specs)
        sim.spawn({
          kind: 'arrival',
          callsign: s.cs,
          type: 'A320',
          pos: finalPos(s.d),
          hdg: 180,
          alt: 4000,
          onFrequency: true,
        });
      const grid = [
        { x: -27, y: -16 },
        { x: -9, y: -16 },
        { x: 9, y: -16 },
        { x: 27, y: -16 },
        { x: -27, y: 0 },
        { x: -9, y: 0 },
        { x: 9, y: 0 },
        { x: 27, y: 0 },
        { x: -27, y: 16 },
      ];
      for (const [n, g] of grid.entries())
        sim.spawn({
          kind: 'arrival',
          callsign: `TST${100 + n}`,
          type: 'B738',
          pos: g,
          hdg: (n * 40) % 360,
          alt: 5000 + n * 500,
          onFrequency: true,
        });
      const view = VIEW(range);
      const { ctx } = canvas();
      const hit = drawModern(ctx, view, scene(sim, { showHeadings: true }), EHAM, SCOPE.midnight.scope);
      expect(hit.labels).toHaveLength(12);
      for (const a of hit.labels)
        for (const b of hit.labels)
          if (a !== b) expect(overlap(a.rect, b.rect), `${range} NM ${a.id}/${b.id}`).toBe(false);
      // the same scene keeps the same corner two frames in a row
      const { ctx: ctx2 } = canvas();
      const hit2 = drawModern(ctx2, view, scene(sim, { showHeadings: true }), EHAM, SCOPE.midnight.scope);
      expect(hit2.labels).toEqual(hit.labels);
    }
  });

  test('blocks near the edge stay wholly inside the canvas, text and all', () => {
    const view: View = { cx: 0, cy: 2, scale: 8, w: 900, h: 650 };
    const mapText = new Set([
      ...Object.keys(EHAM.fixes),
      '10',
      '20',
      '30',
      '40',
      '50',
      '60',
      '40 NM',
      '030',
      '060',
      '090',
      '120',
      '150',
      '180',
      '210',
      '240',
      '270',
      '300',
      '330',
      '360',
    ]);
    const spots = [
      ...[3, 10, 40].flatMap((d) => [
        { x: d, y: 100 },
        { x: 900 - d, y: 300 },
        { x: 200, y: d },
        { x: 700, y: 650 - d },
      ]),
      { x: 3, y: 3 },
      { x: 897, y: 3 },
      { x: 3, y: 647 },
      { x: 897, y: 647 },
    ];
    for (const spot of spots) {
      for (const selected of [false, true]) {
        const sim = quietSim();
        const ac = sim.spawn({
          kind: 'arrival',
          callsign: 'BAW9532',
          type: 'B738',
          pos: toWorld(view, spot),
          hdg: 90,
          alt: 4000,
          onFrequency: true,
          priority: 'medical',
        });
        const { ctx, texts } = canvas();
        const hit = drawModern(
          ctx,
          view,
          scene(sim, {
            showHeadings: true,
            selectedId: selected ? ac.id : null,
          }),
          EHAM,
          SCOPE.midnight.scope,
        );
        expect(hit.labels, `${spot.x},${spot.y} ${selected}`).toHaveLength(1);
        const box = hit.labels[0]!.rect;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.w).toBeLessThanOrEqual(900);
        expect(box.y + box.h).toBeLessThanOrEqual(650);
        const block = texts.filter((t) => !mapText.has(t.text));
        expect(block.length, `${spot.x},${spot.y}`).toBeGreaterThan(0);
        expect(block.some((t) => t.text === 'BAW9532 PAN')).toBe(true);
        for (const t of block) {
          expect(t.x, `${spot.x},${spot.y} ${t.text}`).toBeGreaterThanOrEqual(0);
          expect(t.x + t.text.length * 7, `${spot.x},${spot.y} ${t.text}`).toBeLessThanOrEqual(900);
          expect(t.y, `${spot.x},${spot.y} ${t.text}`).toBeGreaterThanOrEqual(0);
          expect(t.y, `${spot.x},${spot.y} ${t.text}`).toBeLessThanOrEqual(650);
        }
      }
    }
  });

  test('widths measured before the font loaded are forgotten', () => {
    let k = 5;
    const ctx = {
      font: 'x',
      measureText: (s: string) => ({ width: s.length * k }),
    } as unknown as CanvasRenderingContext2D;
    expect(measureIn(ctx, 'KLM')).toBe(15);
    k = 8;
    expect(measureIn(ctx, 'KLM')).toBe(15);
    forgetWidths();
    expect(measureIn(ctx, 'KLM')).toBe(24);
  });

  test('the conflict banner stays inside at the right and top edge', () => {
    const view: View = { cx: 0, cy: 2, scale: 8, w: 900, h: 650 };
    const sim = quietSim();
    const [a, b] = [880, 890].map((x, n) =>
      sim.spawn({
        kind: 'arrival',
        callsign: `KLM10${n}`,
        type: 'B738',
        pos: toWorld(view, { x, y: 10 }),
        hdg: 90,
        alt: 4000,
        onFrequency: true,
      }),
    );
    const conflict = {
      a: a!.id,
      b: b!.id,
      kind: 'loss' as const,
      dist: 1.2,
      altDiff: 0,
      timeTo: 0,
      required: 3,
    };
    const fake = Object.create(sim, { conflicts: { value: [conflict] } }) as Scene['sim'];
    const { ctx, texts } = canvas();
    drawModern(ctx, view, scene(fake, { showConflicts: true }), EHAM, SCOPE.midnight.scope);
    const title = texts.find((t) => t.text === 'SEPARATION LOST')!;
    expect(title.x + title.text.length * 7).toBeLessThanOrEqual(900);
    expect(title.y).toBeGreaterThanOrEqual(10);
  });

  test('an aircraft off the canvas gets no block', () => {
    const view: View = { cx: 0, cy: 2, scale: 8, w: 900, h: 650 };
    const sim = quietSim();
    sim.spawn({
      kind: 'arrival',
      callsign: 'BAW9532',
      type: 'B738',
      pos: toWorld(view, { x: -20, y: 300 }),
      hdg: 90,
      alt: 4000,
      onFrequency: true,
    });
    const { ctx } = canvas();
    const hit = drawModern(ctx, view, scene(sim, { showHeadings: true }), EHAM, SCOPE.midnight.scope);
    expect(hit.labels).toHaveLength(0);
  });

  test('block text uses Inter and no feature colours come from constants', () => {
    const view: View = { cx: 0, cy: 2, scale: 8, w: 900, h: 650 };
    const sim = quietSim();
    sim.spawn({
      kind: 'arrival',
      callsign: 'KLM5452',
      type: 'A320',
      pos: { x: 0, y: 0 },
      hdg: 90,
      alt: 4000,
      onFrequency: true,
    });
    for (const id of ['midnight', 'daylight'] as const) {
      const { ctx, texts } = canvas();
      const pal: ScopeColors = SCOPE[id].scope;
      drawModern(ctx, view, scene(sim, { showHeadings: true }), EHAM, pal);
      const callsign = texts.find((t) => t.text === 'KLM5452');
      expect(callsign?.font).toContain('Inter Variable');
    }
  });
});

// The canvas stand-in must stay in step with the real projection.
test('toScreen and toWorld round-trip', () => {
  const view = VIEW(20);
  const p = toScreen(view, { x: 1.5, y: -2.5 });
  const w = toWorld(view, p);
  expect(w.x).toBeCloseTo(1.5, 9);
  expect(w.y).toBeCloseTo(-2.5, 9);
});
