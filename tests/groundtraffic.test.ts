import { describe, expect, test, vi } from 'vitest';
import { GROUND_MAPS, VNKT } from '../src/core';
import type { GroundAircraft } from '../src/core/ground/types';
import { apronFrame, fitFrame, fromPx, toPx, zoomFrame } from '../src/render/groundmap';
import {
  GroundTrafficView,
  edgeMarker,
  pickAircraft,
  placeTrafficLabels,
  trafficLabel,
  type LabelBox,
  type LabelItem,
  type TrafficScene,
} from '../src/render/groundtraffic';
import { GROUND } from '../src/render/groundPalette';

const ap = VNKT;
const map = GROUND_MAPS.VNKT!;

function makeAc(overrides: Partial<GroundAircraft> = {}): GroundAircraft {
  return {
    id: 1,
    callsign: 'BHA205',
    type: 'AT72',
    kind: 'arrival',
    phase: 'taxi',
    comms: 'ground',
    pos: { x: 0, z: 0 },
    headingDeg: 22,
    speedKt: 15,
    stand: '5',
    cleared: true,
    started: true,
    goal: { kind: 'stand', id: '5' },
    via: ['F'],
    ahead: [],
    holdShort: null,
    waiting: null,
    waitingFor: null,
    stoppedAt: null,
    ...overrides,
  };
}

describe('trafficLabel', () => {
  test('formats arrival, departure on stand and departure with a goal', () => {
    const arr = makeAc({ callsign: 'AIC214', type: 'A320', kind: 'arrival', stand: '5', goal: null });
    expect(trafficLabel(arr)).toEqual({
      lines: ['AIC214', 'ARR A320 \u2192 5'],
      tone: 'normal',
    });

    const dep = makeAc({
      callsign: 'THA319',
      type: 'AT72',
      kind: 'departure',
      stand: '5',
      goal: { kind: 'hold', id: 'L' },
    });
    expect(trafficLabel(dep)).toEqual({
      lines: ['THA319', 'DEP AT72 \u2192 L'],
      tone: 'normal',
    });

    const onStand = makeAc({
      callsign: 'THA319',
      type: 'AT72',
      kind: 'departure',
      phase: 'parked',
      stand: 'D2',
      goal: null,
    });
    expect(trafficLabel(onStand)).toEqual({
      lines: ['THA319', 'DEP AT72 at D2'],
      tone: 'normal',
    });

    const pushing = makeAc({
      callsign: 'THA319',
      type: 'AT72',
      kind: 'departure',
      phase: 'pushback',
      stand: 'D2',
      goal: null,
    });
    expect(trafficLabel(pushing)).toEqual({
      lines: ['THA319', 'DEP AT72 at D2'],
      tone: 'normal',
    });

    const unknown = makeAc({ callsign: 'RNA401', type: 'A320', kind: 'arrival', stand: null, goal: null });
    expect(trafficLabel(unknown)).toEqual({
      lines: ['RNA401', 'ARR A320'],
      tone: 'normal',
    });

    const depNoStand = makeAc({
      callsign: 'RNA401',
      type: 'A320',
      kind: 'departure',
      stand: null,
      goal: null,
    });
    expect(trafficLabel(depNoStand)).toEqual({
      lines: ['RNA401', 'DEP A320'],
      tone: 'normal',
    });
  });

  test('formats waiting reasons and tones', () => {
    expect(trafficLabel(makeAc({ waiting: 'clearance' }))).toEqual({
      lines: ['BHA205', 'ARR AT72 \u2192 5', 'waiting for you'],
      tone: 'warn',
    });
    expect(trafficLabel(makeAc({ waiting: 'told' }))).toEqual({
      lines: ['BHA205', 'ARR AT72 \u2192 5', 'holding, told to'],
      tone: 'normal',
    });
    expect(trafficLabel(makeAc({ waiting: 'runwayHold' }))).toEqual({
      lines: ['BHA205', 'ARR AT72 \u2192 5', 'at the runway hold'],
      tone: 'normal',
    });
    expect(trafficLabel(makeAc({ waiting: 'traffic', waitingFor: 'BHA205' }))).toEqual({
      lines: ['BHA205', 'ARR AT72 \u2192 5', 'behind BHA205'],
      tone: 'normal',
    });
    expect(trafficLabel(makeAc({ waiting: 'giveWay', waitingFor: 'BHA205' }))).toEqual({
      lines: ['BHA205', 'ARR AT72 \u2192 5', 'giving way to BHA205'],
      tone: 'normal',
    });
    expect(trafficLabel(makeAc({ waiting: 'headOn', waitingFor: 'BHA205' }))).toEqual({
      lines: ['BHA205', 'ARR AT72 \u2192 5', 'HEAD-ON with BHA205'],
      tone: 'alert',
    });
  });

  test('far zoom shows only callsign, plus third line for headOn and clearance', () => {
    expect(trafficLabel(makeAc({ waiting: null }), 'far').lines).toEqual(['BHA205']);
    expect(trafficLabel(makeAc({ waiting: 'traffic', waitingFor: 'AIC214' }), 'far').lines).toEqual([
      'BHA205',
    ]);
    expect(trafficLabel(makeAc({ waiting: 'told' }), 'far').lines).toEqual(['BHA205']);
    expect(trafficLabel(makeAc({ waiting: 'clearance' }), 'far')).toEqual({
      lines: ['BHA205', 'waiting for you'],
      tone: 'warn',
    });
    expect(trafficLabel(makeAc({ waiting: 'headOn', waitingFor: 'AIC214' }), 'far')).toEqual({
      lines: ['BHA205', 'HEAD-ON with AIC214'],
      tone: 'alert',
    });
  });
});

describe('placeTrafficLabels', () => {
  const overlap = (a: LabelBox, b: LabelBox) =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  test('places 20 aircraft in a tight cluster with no overlaps and inside the canvas', () => {
    const w = 1000;
    const h = 700;
    const items: LabelItem[] = Array.from({ length: 20 }, (_, i) => ({
      id: `AC${i + 1}`,
      ax: 500 + (i % 4) * 5,
      ay: 350 + Math.floor(i / 4) * 5,
      w: 110,
      h: 34,
    }));

    const placed = placeTrafficLabels(items, w, h);
    expect(placed.size).toBe(20);

    const boxes: LabelBox[] = [];
    for (const it of items) {
      const p = placed.get(it.id);
      expect(p).toBeDefined();
      const box = { x: p!.x, y: p!.y, w: it.w, h: it.h };
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.w).toBeLessThanOrEqual(w);
      expect(box.y + box.h).toBeLessThanOrEqual(h);
      boxes.push(box);
    }

    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(overlap(boxes[i]!, boxes[j]!)).toBe(false);
      }
    }
  });

  test('keeps labels inside the canvas near edges and corners', () => {
    const w = 600;
    const h = 400;
    const items: LabelItem[] = [
      { id: 'TL', ax: 2, ay: 2, w: 100, h: 30 },
      { id: 'TR', ax: w - 2, ay: 2, w: 100, h: 30 },
      { id: 'BL', ax: 2, ay: h - 2, w: 100, h: 30 },
      { id: 'BR', ax: w - 2, ay: h - 2, w: 100, h: 30 },
    ];
    const placed = placeTrafficLabels(items, w, h);
    expect(placed.size).toBe(4);
    for (const it of items) {
      const p = placed.get(it.id)!;
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.x + it.w).toBeLessThanOrEqual(w);
      expect(p.y + it.h).toBeLessThanOrEqual(h);
    }
  });

  test('is stable when nothing moved', () => {
    const w = 1000;
    const h = 700;
    const items: LabelItem[] = Array.from({ length: 10 }, (_, i) => ({
      id: `BHA${100 + i}`,
      ax: 300 + (i % 3) * 12,
      ay: 250 + Math.floor(i / 3) * 12,
      w: 115,
      h: 34,
    }));
    const first = placeTrafficLabels(items, w, h);
    const second = placeTrafficLabels(items, w, h, first);
    for (const it of items) {
      expect(second.get(it.id)).toEqual(first.get(it.id));
    }
  });

  test('falls back to the first position when no free spot is found nearby', () => {
    // Tiny canvas: labels cannot all fit without overlap.
    const w = 120;
    const h = 40;
    const items: LabelItem[] = [
      { id: 'A', ax: 60, ay: 20, w: 110, h: 30 },
      { id: 'B', ax: 60, ay: 20, w: 110, h: 30 },
      { id: 'C', ax: 60, ay: 20, w: 110, h: 30 },
    ];
    const placed = placeTrafficLabels(items, w, h);
    // Every label is placed, even when there is no non-overlapping spot.
    expect(placed.size).toBe(3);
    for (const it of items) {
      const p = placed.get(it.id)!;
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.x + it.w).toBeLessThanOrEqual(w);
      expect(p.y + it.h).toBeLessThanOrEqual(h);
    }
  });
});

describe('pickAircraft', () => {
  test('picks aircraft at nose, within 14 px of nose-to-tail line, or inside wide body; nearest wins', () => {
    const base = fitFrame(ap, map, 1200, 700);
    const stand5 = map.stands.find((s) => s.id === '5')!;
    const s5px = toPx(ap, base, stand5.stop);
    const frame = zoomFrame(base, base, 6, s5px.x, s5px.y); // zoomed in: ~1.5+ px/m

    const ac1 = makeAc({
      callsign: 'AIC214',
      type: 'A388',
      pos: stand5.stop,
      headingDeg: stand5.headingDeg,
    });
    const nose1 = toPx(ap, frame, ac1.pos);

    // At nose
    expect(pickAircraft(ap, frame, [ac1], nose1.x, nose1.y)).toBe('AIC214');

    // Within 14 px of nose
    expect(pickAircraft(ap, frame, [ac1], nose1.x + 10, nose1.y)).toBe('AIC214');

    // Far away -> null
    expect(pickAircraft(ap, frame, [ac1], nose1.x + 250, nose1.y + 250)).toBeNull();

    // Nearest wins when two aircraft are near each other
    const offsetPos = fromPx(ap, frame, nose1.x + 30, nose1.y);
    const ac2 = makeAc({
      id: 2,
      callsign: 'BHA205',
      type: 'AT72',
      pos: offsetPos,
      headingDeg: stand5.headingDeg,
    });
    const nose2 = toPx(ap, frame, ac2.pos);
    expect(pickAircraft(ap, frame, [ac1, ac2], nose1.x + 5, nose1.y)).toBe('AIC214');
    expect(pickAircraft(ap, frame, [ac1, ac2], nose2.x + 2, nose2.y)).toBe('BHA205');
  });

  test('picks aircraft when clicking its label box if labels are passed', () => {
    const frame = fitFrame(ap, map, 1200, 700);
    const ac = makeAc({ callsign: 'BHA205', pos: { x: 0, z: 0 } });
    const labels = new Map<string, LabelBox>([['BHA205', { x: 800, y: 500, w: 100, h: 30 }]]);
    expect(pickAircraft(ap, frame, [ac], 850, 515)).toBeNull();
    expect(pickAircraft(ap, frame, [ac], 850, 515, labels)).toBe('BHA205');
  });

  test('GroundTrafficView and TrafficScene type-check without a DOM', () => {
    const checkType = (view: GroundTrafficView, scene: TrafficScene) => {
      void view;
      void scene;
    };
    expect(typeof GroundTrafficView).toBe('function');
    expect(typeof checkType).toBe('function');
  });
});

describe('edgeMarker', () => {
  const w = 800;
  const h = 600;
  const inset = 26;

  test('returns null when inside the canvas', () => {
    expect(edgeMarker({ x: 400, y: 300 }, w, h, inset)).toBeNull();
    expect(edgeMarker({ x: 0, y: 0 }, w, h, inset)).toBeNull();
    expect(edgeMarker({ x: w, y: h }, w, h, inset)).toBeNull();
  });

  test('marks a point off the left side', () => {
    const m = edgeMarker({ x: -200, y: 300 }, w, h, inset);
    expect(m).not.toBeNull();
    expect(m!.x).toBe(inset);
    expect(m!.y).toBeCloseTo(300, 5);
    expect(m!.angle).toBeCloseTo(Math.PI, 5);
  });

  test('marks a point off the right side', () => {
    const m = edgeMarker({ x: 1200, y: 300 }, w, h, inset);
    expect(m).not.toBeNull();
    expect(m!.x).toBe(w - inset);
    expect(m!.y).toBeCloseTo(300, 5);
    expect(m!.angle).toBeCloseTo(0, 5);
  });

  test('marks a point off the top side', () => {
    const m = edgeMarker({ x: 400, y: -200 }, w, h, inset);
    expect(m).not.toBeNull();
    expect(m!.x).toBeCloseTo(400, 5);
    expect(m!.y).toBe(inset);
    expect(m!.angle).toBeCloseTo(-Math.PI / 2, 5);
  });

  test('marks a point off the bottom side', () => {
    const m = edgeMarker({ x: 400, y: 900 }, w, h, inset);
    expect(m).not.toBeNull();
    expect(m!.x).toBeCloseTo(400, 5);
    expect(m!.y).toBe(h - inset);
    expect(m!.angle).toBeCloseTo(Math.PI / 2, 5);
  });

  test('marks a corner point on the correct edge', () => {
    const m = edgeMarker({ x: 1200, y: -400 }, w, h, inset);
    expect(m).not.toBeNull();
    const onRight = Math.abs(m!.x - (w - inset)) < 1e-6;
    const onTop = Math.abs(m!.y - inset) < 1e-6;
    expect(onRight || onTop).toBe(true);
    expect(m!.x).toBeGreaterThanOrEqual(inset);
    expect(m!.x).toBeLessThanOrEqual(w - inset);
    expect(m!.y).toBeGreaterThanOrEqual(inset);
    expect(m!.y).toBeLessThanOrEqual(h - inset);
    expect(m!.angle).toBeCloseTo(Math.atan2(-400 - 300, 1200 - 400), 5);
  });
});

describe('GroundTrafficView advised goal', () => {
  function makeHarness() {
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    vi.stubGlobal(
      'Path2D',
      class {
        moveTo() {}
        lineTo() {}
        closePath() {}
      },
    );
    const rings: { x: number; y: number; r: number }[] = [];
    const texts: string[] = [];
    const ctx = {
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      fill() {},
      arcTo() {},
      arc: (x: number, y: number, r: number) => void rings.push({ x, y, r }),
      closePath() {},
      fillText: (text: string) => void texts.push(text),
      measureText: (s: string) => ({ width: s.length * 7 }),
      font: '',
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      lineCap: '',
      lineJoin: '',
      textAlign: '',
      textBaseline: '',
      globalAlpha: 1,
      setLineDash() {},
      translate() {},
      rotate() {},
      scale() {},
      fillRect() {},
    };
    const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
    const view = new GroundTrafficView(canvas);
    const base = fitFrame(ap, map, 1000, 700);
    const hold = map.holds.find((h) => h.id === 'L')!;
    const pos = { x: (hold.a.x + hold.b.x) / 2, z: (hold.a.z + hold.b.z) / 2 };
    const scene = (frame: typeof base): TrafficScene => ({
      ap,
      frame,
      aircraft: [],
      selected: null,
      draft: null,
      draftOk: true,
      goals: [{ id: 'L', pos, state: 'advised' }],
      time: 0,
      palette: GROUND.midnight.traffic,
    });
    return { view, base, scene, rings, texts };
  }

  test('draws the arrow label at the edge and no ring when the goal is out of view', () => {
    const { view, base, scene, rings, texts } = makeHarness();
    try {
      const frame = apronFrame(ap, map, base);
      view.draw(scene(frame));
      expect(rings).toHaveLength(0);
      expect(texts).toContain('\u2190 L, use this');
      const box = view.edgeBox!;
      expect(box).not.toBeNull();
      expect(box.id).toBe('L');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.w).toBeLessThanOrEqual(frame.w);
      expect(box.y + box.h).toBeLessThanOrEqual(frame.h);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('draws the ring and "use this" when the goal is in view', () => {
    const { view, base, scene, rings, texts } = makeHarness();
    try {
      view.draw(scene(base));
      expect(rings).toHaveLength(2);
      expect(texts).toContain('use this');
      expect(view.edgeBox).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('GroundTrafficView label follow', () => {
  function makeTrafficHarness() {
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    vi.stubGlobal(
      'Path2D',
      class {
        moveTo() {}
        lineTo() {}
        closePath() {}
      },
    );
    const rings: { x: number; y: number; r: number }[] = [];
    const ctx = {
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      fill() {},
      arcTo() {},
      arc: (x: number, y: number, r: number) => void rings.push({ x, y, r }),
      closePath() {},
      fillText() {},
      measureText: (s: string) => ({ width: s.length * 7 }),
      font: '',
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      lineCap: '',
      lineJoin: '',
      textAlign: '',
      textBaseline: '',
      globalAlpha: 1,
      setLineDash() {},
      translate() {},
      rotate() {},
      scale() {},
      fillRect() {},
    };
    const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
    const view = new GroundTrafficView(canvas);
    const frame = fitFrame(ap, map, 1200, 700);
    const scene = (ac: GroundAircraft): TrafficScene => ({
      ap,
      frame,
      aircraft: [ac],
      selected: null,
      draft: null,
      draftOk: true,
      time: 0,
      palette: GROUND.midnight.traffic,
    });
    return { view, frame, scene, rings };
  }

  test('label moves by the same amount as the aircraft', () => {
    const { view, frame, scene } = makeTrafficHarness();
    try {
      const base = makeAc({ callsign: 'BHA205', pos: { x: 0, z: 0 }, phase: 'taxi' });

      view.draw(scene(base));
      const first = view.labels.get('BHA205')!;
      expect(first).toBeDefined();

      const moved = makeAc({ callsign: 'BHA205', pos: { x: 20, z: 0 }, phase: 'taxi' });
      view.draw(scene(moved));
      const second = view.labels.get('BHA205')!;
      expect(second).toBeDefined();

      const a1 = toPx(ap, frame, base.pos);
      const a2 = toPx(ap, frame, moved.pos);
      const dxAc = a2.x - a1.x;
      const dyAc = a2.y - a1.y;
      expect(Math.abs(second.x - first.x - dxAc)).toBeLessThanOrEqual(1);
      expect(Math.abs(second.y - first.y - dyAc)).toBeLessThanOrEqual(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('the ring around the called aircraft travels with it', () => {
    const { view, frame, scene, rings } = makeTrafficHarness();
    try {
      const centres = [0, 5, 10].map((x) => {
        const ac = makeAc({ callsign: 'BHA205', pos: { x, z: 0 }, phase: 'taxi' });
        rings.length = 0;
        view.draw({ ...scene(ac), heard: 'BHA205' });
        expect(rings).toHaveLength(1);
        const nose = toPx(ap, frame, ac.pos);
        return { dx: rings[0]!.x - nose.x, dy: rings[0]!.y - nose.y };
      });
      for (const c of centres) {
        expect(c.dx).toBeCloseTo(centres[0]!.dx, 5);
        expect(c.dy).toBeCloseTo(centres[0]!.dy, 5);
      }
      rings.length = 0;
      view.draw(scene(makeAc({ callsign: 'BHA205', pos: { x: 10, z: 0 }, phase: 'taxi' })));
      expect(rings).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('label is re-placed away from nose after entering the canvas', () => {
    const { view, frame, scene } = makeTrafficHarness();
    try {
      // Move from 100 px left of the canvas to its middle in small steps.
      const startPx = { x: -100, y: frame.h / 2 };
      const endPx = { x: frame.w / 2, y: frame.h / 2 };
      const steps = 40;
      let checks = 0;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const px = startPx.x + (endPx.x - startPx.x) * t;
        const py = startPx.y + (endPx.y - startPx.y) * t;
        const pos = fromPx(ap, frame, px, py);
        view.draw(scene(makeAc({ callsign: 'BHA205', pos, phase: 'taxi' })));

        const nose = toPx(ap, frame, pos);
        // Once the nose is 60 px or more inside, the label must not sit on it.
        if (nose.x >= 60 && nose.x <= frame.w - 60 && nose.y >= 60 && nose.y <= frame.h - 60) {
          const box = view.labels.get('BHA205')!;
          expect(box).toBeDefined();
          const nx = Math.max(box.x, Math.min(box.x + box.w, nose.x));
          const ny = Math.max(box.y, Math.min(box.y + box.h, nose.y));
          const dist = Math.hypot(nose.x - nx, nose.y - ny);
          // 8 px gap, allow 1 px for rounding.
          expect(dist).toBeGreaterThanOrEqual(7);
          // nor hang far from it, as when it was waiting at the edge
          expect(dist).toBeLessThanOrEqual(20);
          checks++;
        }
      }
      expect(checks).toBeGreaterThan(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
