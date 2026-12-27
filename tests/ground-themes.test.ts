import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GROUND, type GroundMapPalette, type GroundTrafficPalette } from '../src/render/groundPalette';
import type { ThemeId } from '../src/render/themeId';

const __dirname = dirname(fileURLToPath(import.meta.url));

const THEMES: ThemeId[] = ['midnight', 'graphite', 'daylight', 'sand', 'contrast'];

// WCAG contrast helpers. sRGB as in the spec.
function srgb(hex: string): [number, number, number] {
  const m = hex.trim().match(/^#([0-9a-f]{6})$/i);
  if (!m) throw new Error(`not a hex colour: ${hex}`);
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function lum(hex: string): number {
  const [r, g, b] = srgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const l1 = lum(a);
  const l2 = lum(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

// Parse a colour that may be rgba() by compositing it over a background.
function rgbaOn(fg: string, bg: string): string {
  const m = fg.trim().match(/^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)$/i);
  if (!m) return fg;
  const [, rs, gs, bs, as] = m;
  const a = Number(as);
  const [br, bgc, bb] = srgb(bg);
  const mix = (f: number, b: number) => Math.round(f * a + b * (1 - a));
  const r = mix(Number(rs), br);
  const g = mix(Number(gs), bgc);
  const bch = mix(Number(bs), bb);
  return `#${[r, g, bch].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function c(fg: string, bg: string): number {
  const f = fg.startsWith('rgba') ? rgbaOn(fg, bg) : fg;
  const b = bg.startsWith('rgba') ? rgbaOn(bg, '#000000') : bg;
  return contrast(f, b);
}

function expectAtLeast(actual: number, min: number, name: string, theme: string) {
  expect(actual, `${theme} ${name} contrast ${actual.toFixed(2)}`).toBeGreaterThanOrEqual(min);
}

describe('GROUND palettes', () => {
  test('every theme has every map and traffic key', () => {
    const mapKeys: (keyof GroundMapPalette)[] = [
      'bg',
      'grass',
      'grassAirport',
      'airportGround',
      'tree',
      'water',
      'river',
      'road',
      'roadFar',
      'cityBuilding',
      'cityBuildingFar',
      'cityEdge',
      'boundary',
      'fence',
      'shoulder',
      'taxiEdge',
      'taxiFill',
      'apronFill',
      'apronEdge',
      'apronGrid',
      'worksEdge',
      'worksFill',
      'closedFill',
      'closedCross',
      'runwayFill',
      'runwayMarking',
      'buildingShadow',
      'airportBuilding',
      'airportBuildingEdge',
      'terminal',
      'terminalEdge',
      'standLine',
      'standLineUnused',
      'standStop',
      'standBox',
      'holdRunway',
      'holdIntermediate',
      'labelText',
      'labelBg',
      'labelBorder',
      'labelSelectedText',
      'labelSelectedBg',
      'labelSelectedBorder',
      'labelHoldText',
      'labelHoldBg',
      'labelHoldRunway',
      'labelHoldIntermediate',
      'labelTaxiOpen',
      'labelTaxiClosed',
      'labelStand',
      'labelStandUnused',
      'labelArea',
      'labelBuilding',
      'labelOutline',
      'route',
      'routeArrow',
      'north',
      'scale',
      'highlight',
      'planeExample',
      'planeOutline',
      'planeDetail',
    ];
    const trafficKeys: (keyof GroundTrafficPalette)[] = [
      'route',
      'draftOk',
      'draftBad',
      'goalOpen',
      'goalAdvised',
      'goalAdvisedText',
      'goalRefused',
      'aircraftSelected',
      'aircraftArrival',
      'aircraftDeparture',
      'heardRing',
      'heardShadow',
      'labelText',
      'labelBg',
      'labelEdge',
      'labelWarn',
      'labelAlert',
      'edgeLabelBg',
      'edgeLabelBorder',
      'edgeLabelText',
      'planeOutline',
      'planeDetail',
    ];
    for (const id of THEMES) {
      const p = GROUND[id];
      for (const k of mapKeys) {
        expect(typeof p.map[k], `${id} map.${k}`).toBe('string');
        expect(p.map[k].length, `${id} map.${k} not empty`).toBeGreaterThan(0);
      }
      for (const k of trafficKeys) {
        expect(typeof p.traffic[k], `${id} traffic.${k}`).toBe('string');
        expect(p.traffic[k].length, `${id} traffic.${k} not empty`).toBeGreaterThan(0);
      }
    }
  });

  test('Midnight keeps the original values', () => {
    const m = GROUND.midnight;
    expect(m.map.bg).toBe('#070b12');
    expect(m.map.grass).toBe('#0b1615');
    expect(m.map.grassAirport).toBe('#14221c');
    expect(m.map.airportGround).toBe('#101a16');
    expect(m.map.tree).toBe('#0c1b17');
    expect(m.map.water).toBe('#0c2036');
    expect(m.map.river).toBe('#0c2036');
    expect(m.map.road).toBe('#151d29');
    expect(m.map.roadFar).toBe('#10161f');
    expect(m.map.cityBuilding).toBe('#131a26');
    expect(m.map.cityBuildingFar).toBe('#0d131c');
    expect(m.map.cityEdge).toBe('#1d2736');
    expect(m.map.boundary).toBe('#2c3a4c');
    expect(m.map.fence).toBe('#243041');
    expect(m.map.shoulder).toBe('#161f27');
    expect(m.map.taxiEdge).toBe('#566473');
    expect(m.map.taxiFill).toBe('#3b4754');
    expect(m.map.apronFill).toBe('#2d3845');
    expect(m.map.apronEdge).toBe('#566473');
    expect(m.map.apronGrid).toBe('#36424f');
    expect(m.map.worksEdge).toBe('#e0a03a');
    expect(m.map.worksFill).toBe('#2a2618');
    expect(m.map.closedFill).toBe('#1d2128');
    expect(m.map.closedCross).toBe('#ff8a80');
    expect(m.map.runwayFill).toBe('#3b4754');
    expect(m.map.runwayMarking).toBe('#cfd8e3');
    expect(m.map.buildingShadow).toBe('#05080d');
    expect(m.map.airportBuilding).toBe('#263145');
    expect(m.map.airportBuildingEdge).toBe('#3a4a63');
    expect(m.map.terminal).toBe('#33425c');
    expect(m.map.terminalEdge).toBe('#56688a');
    expect(m.map.standLine).toBe('#b8962e');
    expect(m.map.standLineUnused).toBe('#4b5668');
    expect(m.map.standStop).toBe('#d6c46a');
    expect(m.map.standBox).toBe('#7a4a4a');
    expect(m.map.holdRunway).toBe('#ff6b6b');
    expect(m.map.holdIntermediate).toBe('#f2c94c');
    expect(m.map.labelText).toBe('#c7d0de');
    expect(m.map.labelBg).toBe('rgba(10,15,24,0.82)');
    expect(m.map.labelSelectedText).toBe('#ffe08a');
    expect(m.map.labelSelectedBg).toBe('rgba(10,15,24,0.82)');
    expect(m.map.labelSelectedBorder).toBe('#8a7240');
    expect(m.map.labelHoldText).toBe('#000000');
    expect(m.map.labelHoldBg).toBe('#f2c94c');
    expect(m.map.labelHoldRunway).toBe('#ffb3b3');
    expect(m.map.labelHoldIntermediate).toBe('#f2e3a0');
    expect(m.map.labelTaxiOpen).toBe('#d5deea');
    expect(m.map.labelTaxiClosed).toBe('#8f9bad');
    expect(m.map.labelStand).toBe('#e8d28a');
    expect(m.map.labelStandUnused).toBe('#8c97a8');
    expect(m.map.labelArea).toBe('#8b97ab');
    expect(m.map.labelBuilding).toBe('#aebbd0');
    expect(m.map.labelOutline).toBe('rgba(7,11,18,0.85)');
    expect(m.map.route).toBe('#5cc8ff');
    expect(m.map.routeArrow).toBe('#5cc8ff');
    expect(m.map.north).toBe('#8b97ab');
    expect(m.map.scale).toBe('#8b97ab');
    expect(m.map.highlight).toBe('rgba(92, 200, 255, 0.4)');
    expect(m.map.planeExample).toBe('#e8b93c');
    expect(m.traffic.route).toBe('rgba(92,200,255,0.8)');
    expect(m.traffic.draftOk).toBe('#ffffff');
    expect(m.traffic.draftBad).toBe('#ff7b72');
    expect(m.traffic.goalOpen).toBe('rgba(92,200,255,0.8)');
    expect(m.traffic.goalAdvised).toBe('#ffd54a');
    expect(m.traffic.goalAdvisedText).toBe('#e6edf7');
    expect(m.traffic.goalRefused).toBe('rgba(230,237,247,0.45)');
    expect(m.traffic.aircraftSelected).toBe('#ffffff');
    expect(m.traffic.aircraftArrival).toBe('#8fd3ff');
    expect(m.traffic.aircraftDeparture).toBe('#f2c94c');
    expect(m.traffic.heardRing).toBe('#ffd54a');
    expect(m.traffic.labelText).toBe('#e6edf7');
    expect(m.traffic.labelBg).toBe('rgba(13,20,34,0.88)');
    expect(m.traffic.labelEdge).toBe('#33425c');
    expect(m.traffic.labelWarn).toBe('#f2b84b');
    expect(m.traffic.labelAlert).toBe('#ff7b72');
  });

  test('text is readable on its own background and on the ground', () => {
    for (const id of THEMES) {
      const { map: m, traffic: t } = GROUND[id];
      const min = id === 'contrast' ? 7 : 4.5;
      const boxes: [string, string, string][] = [
        ['taxiway name', m.labelTaxiOpen, m.labelBg],
        ['closed taxiway name', m.labelTaxiClosed, m.labelBg],
        ['runway hold name', m.labelHoldRunway, m.labelBg],
        ['intermediate hold name', m.labelHoldIntermediate, m.labelBg],
        ['picked place', m.labelSelectedText, m.labelSelectedBg],
        ['picked hold', m.labelHoldText, m.labelHoldBg],
        ['aircraft label', t.labelText, t.labelBg],
        ['use this', t.goalAdvisedText, t.labelBg],
        ['edge label', t.edgeLabelText, t.edgeLabelBg],
        // names without a box have this outline all around
        ['stand name', m.labelStand, m.labelOutline],
        ['unused stand name', m.labelStandUnused, m.labelOutline],
        ['area name', m.labelArea, m.labelOutline],
        ['building name', m.labelBuilding, m.labelOutline],
      ];
      for (const [name, text, box] of boxes) {
        // the box lets a little of the ground through
        for (const ground of [m.grassAirport, m.taxiFill, m.apronFill, m.bg]) {
          expectAtLeast(contrast(rgbaOn(text, '#000000'), rgbaOn(box, ground)), min, name, id);
        }
      }
      for (const [name, colour] of [
        ['north arrow', m.north],
        ['scale', m.scale],
      ] as const) {
        for (const ground of [m.bg, m.grass, m.grassAirport, m.airportGround]) {
          expectAtLeast(c(colour, ground), min, name, id);
        }
      }
    }
  });

  test('aircraft, routes, rings and hold bars stand out on the ground, the runway too', () => {
    // Midnight's old value: 2.99 on the taxiway
    const old = new Set(['midnight refused place']);
    for (const id of THEMES) {
      const { map: m, traffic: t } = GROUND[id];
      const marks: [string, string][] = [
        ['arrival', t.aircraftArrival],
        ['departure', t.aircraftDeparture],
        ['selected aircraft', t.aircraftSelected],
        ['heard ring', t.heardRing],
        ['way ahead', t.route],
        ['drawn route', t.draftOk],
        ['drawn route, refused', t.draftBad],
        ['open place', t.goalOpen],
        ['advised place', t.goalAdvised],
        ['refused place', t.goalRefused],
        ['route on the map page', m.route],
      ];
      for (const ground of [m.runwayFill, m.taxiFill, m.apronFill, m.grass, m.grassAirport]) {
        for (const [name, colour] of marks) {
          expectAtLeast(c(colour, ground), old.has(`${id} ${name}`) ? 2.95 : 3, `${name} on ${ground}`, id);
        }
      }
      for (const ground of [m.taxiFill, m.apronFill]) {
        expectAtLeast(c(m.holdRunway, ground), 3, 'runway hold bar', id);
        expectAtLeast(c(m.holdIntermediate, ground), 3, 'intermediate hold bar', id);
        expectAtLeast(c(m.standStop, ground), 3, 'stand stop bar', id);
      }
      for (const grass of [m.grass, m.grassAirport]) {
        expectAtLeast(c(m.taxiFill, grass), 1.3, 'taxiway against grass', id);
        expectAtLeast(c(m.runwayFill, grass), 1.6, 'runway against grass', id);
      }
    }
  });

  test('high contrast text is at least 7:1', () => {
    const p = GROUND.contrast;
    const grounds = [p.map.bg, p.map.grass, p.map.taxiFill, p.map.apronFill];
    for (const ground of grounds) {
      expectAtLeast(c(p.map.labelStand, ground), 7, 'stand label on ground', 'contrast');
      expectAtLeast(c(p.map.labelBuilding, ground), 7, 'building label on ground', 'contrast');
    }
    expectAtLeast(c(p.traffic.labelText, p.traffic.labelBg), 7, 'traffic label on bg', 'contrast');
    expectAtLeast(c(p.map.labelText, p.map.labelBg), 7, 'map label on bg', 'contrast');
  });
});

describe('ground render files have no fixed colours or font names', () => {
  const files = [
    'src/render/groundscene.ts',
    'src/render/groundmap.ts',
    'src/render/groundtraffic.ts',
    'src/render/planform.ts',
  ];
  for (const rel of files) {
    test(`${rel} has no hex/rgba colours and no Atkinson`, () => {
      const src = readFileSync(resolve(__dirname, '..', rel), 'utf8');
      // No colour literals.
      expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(src).not.toMatch(/\brgba?\(/);
      // No font name.
      expect(src).not.toMatch(/Atkinson/i);
    });
  }
});

describe('GroundMapView cache key includes the theme', () => {
  test('redraws when the theme changes', async () => {
    // A minimal fake canvas that records fillStyle values used to clear the background.
    const fills: string[] = [];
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
      arc() {},
      closePath() {},
      fillText() {},
      strokeText() {},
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
      fillRect() {
        // record background clears (full-canvas fillRect)
        fills.push(ctx.fillStyle);
      },
    };
    const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
    // Import at test time so the module is the real one.
    const { GroundMapView, fitFrame } = await import('../src/render/groundmap');
    const { AIRPORTS, GROUND_MAPS } = await import('../src/core');
    const ap = AIRPORTS.VNKT!;
    const map = GROUND_MAPS.VNKT!;
    const frame = fitFrame(ap, map, 800, 600);
    const view = new GroundMapView(canvas);
    const sceneBase = {
      ap,
      map,
      frame,
      from: null,
      to: null,
      route: null,
      highlight: null,
    };

    const prev = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = { devicePixelRatio: 1 };
    try {
      view.draw({ ...sceneBase, palette: GROUND.midnight.map, theme: 'midnight' });
      const afterFirst = fills.length;
      expect(afterFirst).toBeGreaterThan(0);
      // Same theme: cache hit, no extra draw.
      view.draw({ ...sceneBase, palette: GROUND.midnight.map, theme: 'midnight' });
      expect(fills.length).toBe(afterFirst);
      // Different theme: must redraw.
      view.draw({ ...sceneBase, palette: GROUND.daylight.map, theme: 'daylight' });
      expect(fills.length).toBeGreaterThan(afterFirst);
    } finally {
      if (prev === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prev;
    }
  });
});
