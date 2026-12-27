import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { EHAM, headingVec } from '../src/core';
import { quietSim } from './helpers';
import { drawRealistic, type RealisticOptions } from '../src/render/realistic/scope';
import { SCOPE, REALISTIC_RADAR, type ScopeColors } from '../src/render/scopePalette';
import { PALETTES, type ThemeId } from '../src/ui/themes';
import { drawModern } from '../src/render/modern/scope';
import type { Scene, View } from '../src/render/common';

const IDS: ThemeId[] = ['midnight', 'graphite', 'daylight', 'sand', 'contrast'];

type Rgb = [number, number, number, number];
const parse = (c: string): Rgb => {
  if (c.startsWith('#')) {
    return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16), 1];
  }
  const m = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(c);
  if (!m) throw new Error(`not a colour: ${c}`);
  return [+m[1]!, +m[2]!, +m[3]!, m[4] === undefined ? 1 : +m[4]];
};
const luminance = ([r, g, b]: Rgb): number => {
  const f = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (a: string, b: string): number => {
  const l1 = luminance(parse(a));
  const l2 = luminance(parse(b));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
};

const SCOPE_KEYS: (keyof ScopeColors)[] = [
  'ring',
  'ringText',
  'tma',
  'final',
  'runway',
  'fix',
  'fixText',
  'text',
  'sub',
  'dim',
  'blue',
  'blueText',
  'blueBg',
  'blueBgText',
  'green',
  'amber',
  'amberText',
  'amberBg',
  'amberBoxText',
  'red',
  'redBg',
  'redBoxText',
  'guide',
  'guideText',
  'roseRing',
  'heard',
  'leader',
  'selectFill',
  'intentSelected',
  'intent',
  'conflictHotFill',
  'conflictCoolFill',
];
const RADAR_KEYS = [
  'target',
  'bg',
  'apron',
  'taxiArea',
  'taxiway',
  'runway',
  'text',
  'coneFill',
  'coneLine',
  'font',
];
const REPLAY_KEYS = ['bg', 'runway', 'trail', 'hot', 'dep', 'arr', 'text'];

const OLD_SCOPE: ScopeColors = {
  ring: '#1A2638',
  ringText: '#7D8BA3',
  tma: '#22324A',
  final: '#2C4466',
  runway: '#C9D3E2',
  fix: '#5E6E88',
  fixText: '#7D8BA3',
  text: '#E6EBF2',
  sub: '#C7D0DE',
  dim: '#8B97AB',
  blue: '#5CC8FF',
  blueText: '#9ADCFF',
  blueBg: '#0E2337',
  blueBgText: '#E9F7FF',
  green: '#7AD7A8',
  amber: '#F5B04C',
  amberText: '#F5D59A',
  amberBg: '#2A1F0C',
  amberBoxText: '#F2D29C',
  red: '#FF6B6B',
  redBg: '#2A1010',
  redBoxText: '#F2B8B8',
  guide: 'rgba(173, 140, 255, 0.55)',
  guideText: '#C9B8FF',
  roseRing: '#3A4D6B',
  heard: '#ffd54a',
  leader: '#6B7A93',
  selectFill: 'rgba(92, 200, 255, 0.12)',
  intentSelected: 'rgba(92, 200, 255, 0.7)',
  intent: 'rgba(139, 151, 171, 0.5)',
  conflictHotFill: 'rgba(255, 107, 107, 0.07)',
  conflictCoolFill: 'rgba(245, 176, 76, 0.06)',
};

const OLD_RADAR = {
  target: { plain: '#e6ebf2', cleared: '#7ad7a8', selected: '#5cc8ff', pending: '#8b97ab' },
  bg: '#0a0f1a',
  apron: '#182131',
  taxiArea: '#222c3d',
  taxiway: '#2a3548',
  runway: ['#5a6a84', '#3a4659'],
  text: ['#c7d0de', '#8b97ab'],
  coneFill: 'rgba(92, 200, 255, 0.08)',
  coneLine: 'rgba(92, 200, 255, 0.35)',
};

const OLD_REPLAY = {
  bg: '#0a0f1a',
  runway: '#5a6a84',
  trail: '#8b97ab',
  hot: '#ff6b6b',
  dep: '#9adcff',
  arr: '#e6ebf2',
  text: '#e6ebf2',
};

describe('canvas palettes', () => {
  test('every theme has every key in every canvas group', () => {
    for (const id of IDS) {
      expect(Object.keys(SCOPE[id].scope).sort(), `${id} scope`).toEqual([...SCOPE_KEYS].sort());
      expect(Object.keys(SCOPE[id].radar).sort(), `${id} radar`).toEqual([...RADAR_KEYS].sort());
      expect(Object.keys(SCOPE[id].radar.target).sort()).toEqual(['cleared', 'pending', 'plain', 'selected']);
      expect(Object.keys(SCOPE[id].replay).sort(), `${id} replay`).toEqual([...REPLAY_KEYS].sort());
      for (const v of Object.values(SCOPE[id].scope))
        expect(v, `${id} ${v}`).toMatch(/^(#[0-9a-fA-F]{6}|rgba\(\d+, \d+, \d+, [\d.]+\))$/);
    }
  });

  test('Midnight keeps the values it had before themes', () => {
    expect(SCOPE.midnight.scope).toEqual(OLD_SCOPE);
    expect(SCOPE.midnight.radar).toEqual({ ...OLD_RADAR, font: expect.any(String) });
    expect(SCOPE.midnight.replay).toEqual(OLD_REPLAY);
  });

  test('the Realistic ground radar keeps its green set', () => {
    expect(REALISTIC_RADAR).toMatchObject({
      bg: '#000000',
      apron: '#141414',
      taxiway: '#202020',
      taxiArea: '#1c1c1c',
      runway: ['#4a4a4a', '#2e2e2e'],
      text: ['#a0a0a0', '#6a6a6a'],
    });
    expect(REALISTIC_RADAR.font).toContain('Atkinson Hyperlegible Mono');
  });
});

describe('scope contrast', () => {
  const BACKGROUND = ['ring', 'tma'] as const;
  const SYMBOLS = ['fix', 'leader', 'roseRing'] as const;
  const MEANING = [
    'runway',
    'final',
    'text',
    'dim',
    'blue',
    'green',
    'amber',
    'red',
    'heard',
    'intent',
    'intentSelected',
  ] as const;
  const TEXT = [
    'ringText',
    'fixText',
    'text',
    'sub',
    'dim',
    'blueText',
    'amberText',
    'green',
    'amber',
    'red',
    'heard',
    'guideText',
  ] as const;
  /** Midnight keeps its old values: these fall outside the bands and are left as they were. */
  const EXCEPTIONS: Partial<Record<keyof ScopeColors, [number, number]>> = {
    ring: [1.17, 1.26],
    final: [1.8, 1.94],
    intent: [2.47, 2.48],
  };

  const ratio = (id: ThemeId, key: keyof ScopeColors, side: 'scope-in' | 'scope-out') => {
    const scope = SCOPE[id].scope[key];
    const flat = scope.startsWith('rgba') ? null : scope;
    return contrast(flat ?? mix(scope, PALETTES[id].css[side]), PALETTES[id].css[side]);
  };
  const mix = (c: string, under: string): string => {
    const [r, g, b, a] = parse(c);
    const [ur, ug, ub] = parse(under);
    const m = (x: number, y: number) => Math.round(x * a + y * (1 - a));
    return `rgb(${m(r, ur)}, ${m(g, ug)}, ${m(b, ub)})`;
  };
  const sides = ['scope-in', 'scope-out'] as const;

  test('background lines are quiet, symbols are clearer, the rest is strong', () => {
    for (const id of IDS) {
      const hi = id === 'contrast';
      for (const side of sides) {
        for (const key of BACKGROUND) {
          const v = ratio(id, key, side);
          const ex = id === 'midnight' ? EXCEPTIONS[key] : undefined;
          if (ex) {
            expect(v, `midnight ${key} ${side}`).toBeCloseTo(ex[side === 'scope-in' ? 0 : 1], 2);
            continue;
          }
          expect(v, `${id} ${key} ${side}`).toBeGreaterThanOrEqual(hi ? 3 : 1.3);
          expect(v, `${id} ${key} ${side}`).toBeLessThanOrEqual(hi ? 6 : 2.2);
        }
        for (const key of SYMBOLS) {
          const v = ratio(id, key, side);
          expect(v, `${id} ${key} ${side}`).toBeGreaterThanOrEqual(hi ? 4.5 : 2);
          if (!hi) expect(v, `${id} ${key} ${side}`).toBeLessThanOrEqual(4.5);
        }
        for (const key of MEANING) {
          const v = ratio(id, key, side);
          const ex = id === 'midnight' ? EXCEPTIONS[key] : undefined;
          if (ex) {
            expect(v, `midnight ${key} ${side}`).toBeCloseTo(ex[side === 'scope-in' ? 0 : 1], 2);
            continue;
          }
          const strong = id === 'daylight' || id === 'sand' || id === 'contrast';
          // runways and aircraft stay at 4.5:1 on the light themes; the other meaningful lines keep 3:1
          const strongKey = ['runway', 'text', 'dim', 'blue', 'green', 'amber', 'red'].includes(key);
          expect(v, `${id} ${key} ${side}`).toBeGreaterThanOrEqual(strong && strongKey ? 4.5 : 3);
        }
        // rings are never stronger than the runways or the traffic
        expect(ratio(id, 'ring', side)).toBeLessThan(ratio(id, 'runway', side));
        expect(ratio(id, 'ring', side)).toBeLessThan(ratio(id, 'text', side));
      }
      for (const key of TEXT) {
        for (const side of sides) {
          const v = ratio(id, key, side);
          if (key === 'guideText') continue;
          expect(v, `${id} ${key} ${side}`).toBeGreaterThanOrEqual(hi ? 7 : 4.5);
        }
      }
      // text on the selected and conflict boxes
      const s = SCOPE[id].scope;
      for (const [fg, bg] of [
        ['blueBgText', 'blueBg'],
        ['blueText', 'blueBg'],
        ['amberBoxText', 'amberBg'],
        ['redBoxText', 'redBg'],
        ['red', 'redBg'],
        ['amber', 'amberBg'],
        ['text', 'blueBg'],
      ] as const) {
        expect(contrast(s[fg], s[bg]), `${id} ${fg} on ${bg}`).toBeGreaterThanOrEqual(hi ? 7 : 4.5);
      }
    }
  });

  test('High contrast text is at least 7:1 and the lines are strong white', () => {
    const s = SCOPE.contrast.scope;
    for (const key of ['text', 'sub', 'dim', 'ringText', 'fixText'] as const)
      expect(contrast(s[key], '#000000'), key).toBeGreaterThanOrEqual(7);
    expect(contrast(s.ring, '#000000')).toBeGreaterThan(contrast(SCOPE.midnight.scope.ring, '#0a0f1a'));
    expect(contrast(s.ringText, '#000000')).toBeGreaterThan(
      contrast(SCOPE.midnight.scope.ringText, '#0a0f1a'),
    );
  });
});

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}
const fixedColour = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\b(?:white|black)(?![\w-])/;

describe('no fixed colours on the Modern canvases', () => {
  const files = [
    'src/render/modern/scope.ts',
    'src/render/common.ts',
    'src/render/headings.ts',
    'src/render/fields.ts',
    'src/render/groundradar.ts',
    'src/ui/ScopeView.tsx',
  ];
  test('the Modern render code takes every colour from the palette', () => {
    for (const file of files)
      expect(fixedColour.test(stripComments(readFileSync(file, 'utf8'))), file).toBe(false);
  });

  test('the replay draws with the replay palette', () => {
    const src = readFileSync('src/ui/overlays.tsx', 'utf8');
    const start = src.indexOf('function Replay(');
    const end = src.indexOf('const jump = (m: number)');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(fixedColour.test(stripComments(src.slice(start, end))), 'replay').toBe(false);
  });

  test('no monospaced font outside the Realistic code', () => {
    for (const file of files) expect(readFileSync(file, 'utf8'), file).not.toMatch(/Atkinson|monospace/);
  });
});

describe('the Realistic scope is unchanged', () => {
  function recorder() {
    const events: unknown[] = [];
    let font = '';
    let fillStyle = '';
    const ctx: Record<string, unknown> = {
      get font() {
        return font;
      },
      set font(v: string) {
        font = v;
        events.push(['font', v]);
      },
      get fillStyle() {
        return fillStyle;
      },
      set fillStyle(v: string) {
        fillStyle = v;
        events.push(['fillStyle', v]);
      },
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      lineCap: '',
      lineJoin: '',
      textAlign: '',
      textBaseline: '',
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      fillRect() {},
      stroke() {},
      fill() {},
      setLineDash() {},
      measureText: (s: string) => ({ width: s.length * 7 }),
      fillText(text: string, x: number, y: number) {
        events.push(['fillText', text, Math.round(x * 100) / 100, Math.round(y * 100) / 100]);
      },
    };
    return { ctx: ctx as unknown as CanvasRenderingContext2D, events };
  }

  // Recorded from the code before the theme work.
  const BASELINE = String.raw`[["fillStyle","#000"],["fillStyle","#828282"],["font","10px 'Atkinson Hyperlegible Mono Variable', 'Atkinson Hyperlegible Mono', monospace"],["fillText","+ARTIP",670.18,250.99],["fillText","+RIVER",271.88,522.38],["fillText","+SUGOL",226.07,244.51],["fillText","+LEKKO",447.88,517.21],["fillText","+LOPIK",548.2,514.19],["fillText","+ARNEM",810.9,439.08],["fillText","+VALKO",190.71,450.47],["fillStyle","#9A9A9A"],["font","10px 'Atkinson Hyperlegible Mono Variable', 'Atkinson Hyperlegible Mono', monospace"],["fillStyle","#9A9A9A"],["fillText","360",438.84,86.07],["fillStyle","#9A9A9A"],["fillText","030",523.84,108.85],["fillStyle","#9A9A9A"],["fillText","060",586.06,171.07],["fillStyle","#9A9A9A"],["fillText","090",608.84,256.07],["fillStyle","#9A9A9A"],["fillText","120",586.06,341.07],["fillStyle","#9A9A9A"],["fillText","150",523.84,403.3],["fillStyle","#9A9A9A"],["fillText","180",438.84,426.07],["fillStyle","#9A9A9A"],["fillText","210",353.84,403.3],["fillStyle","#9A9A9A"],["fillText","240",291.61,341.07],["fillStyle","#9A9A9A"],["fillText","270",268.84,256.07],["fillStyle","#9A9A9A"],["fillText","300",291.61,171.07],["fillStyle","#9A9A9A"],["fillText","330",353.84,108.85],["fillStyle","#FFFF60"],["font","700 12px 'Atkinson Hyperlegible Mono Variable', 'Atkinson Hyperlegible Mono', monospace"],["fillText","180",438.84,444.07],["fillStyle","#2F5FD0"],["fillStyle","#FFFF60"],["font","700 12px 'Atkinson Hyperlegible Mono Variable', 'Atkinson Hyperlegible Mono', monospace"],["fillText","A",435.24,260.27],["font","12px 'Atkinson Hyperlegible Mono Variable', 'Atkinson Hyperlegible Mono', monospace"],["fillText","KLM5452",440.84,218.07],["fillText","030 25 H180",440.84,232.07],["fillStyle","#2F5FD0"],["fillStyle","#FFFF60"],["font","700 12px 'Atkinson Hyperlegible Mono Variable', 'Atkinson Hyperlegible Mono', monospace"],["fillText","A",425.18,237],["font","12px 'Atkinson Hyperlegible Mono Variable', 'Atkinson Hyperlegible Mono', monospace"],["fillText","DLH142",430.78,194.8],["fillText","040 25 H190",430.78,208.8],["fillStyle","#2F5FD0"],["fillStyle","#FFFFFF"],["font","700 12px 'Atkinson Hyperlegible Mono Variable', 'Atkinson Hyperlegible Mono', monospace"],["fillText","A",444.68,226.74],["font","12px 'Atkinson Hyperlegible Mono Variable', 'Atkinson Hyperlegible Mono', monospace"],["fillText","EZY2274*",450.28,184.54],["fillText","050 25 H170",450.28,198.54]]`;

  test('fillText, fillStyle and font are the same as before', () => {
    const sim = quietSim();
    const rwy = EHAM.runways.find((r) => r.id === '18R')!;
    const at = (d: number, side: number) => {
      const back = headingVec(rwy.heading + 180, d);
      const right = headingVec(rwy.heading + 90, side);
      return { x: rwy.pos.x + back.x + right.x, y: rwy.pos.y + back.y + right.y };
    };
    const acs = [
      sim.spawn({
        kind: 'arrival',
        callsign: 'KLM5452',
        type: 'B738',
        pos: at(8, 0),
        hdg: 180,
        alt: 3000,
        onFrequency: true,
      }),
      sim.spawn({
        kind: 'arrival',
        callsign: 'DLH142',
        type: 'A320',
        pos: at(11, 1.5),
        hdg: 190,
        alt: 4000,
        onFrequency: true,
      }),
      sim.spawn({
        kind: 'arrival',
        callsign: 'EZY2274',
        type: 'A320',
        pos: at(12.5, -1),
        hdg: 170,
        alt: 5000,
        onFrequency: true,
      }),
      sim.spawn({
        kind: 'departure',
        callsign: 'BAW9532',
        type: 'B738',
        pos: { x: 1.5, y: -1 },
        hdg: 90,
        alt: 0,
        onFrequency: true,
      }),
    ];
    const scene: Scene = {
      sim,
      selectedId: acs[0]!.id,
      heardId: acs[1]!.id,
      tickFraction: 0.5,
      showTrails: true,
      showIntent: true,
      showConflicts: true,
      showHeadings: true,
      isNew: (cs) => cs === 'EZY2274',
      halos: new Set([acs[2]!.id]),
    };
    const view: View = { cx: 0, cy: 2, scale: Math.min(900, 650) / (40 * 2.15), w: 900, h: 650 };
    const opts: RealisticOptions = { rr: 10, maps: true, leaderDir: 0, charSize: 12, brite: 1 };
    const { ctx, events } = recorder();
    drawRealistic(ctx, view, scene, EHAM, opts);
    expect(JSON.stringify(events)).toBe(BASELINE.trim());
  });
});

// Keep drawModern imported here: the theme tests also draw it through the shared context.
test('drawModern accepts the active palette', () => {
  const sim = quietSim();
  const at = { x: 3, y: 3 };
  sim.spawn({
    kind: 'arrival',
    callsign: 'KLM1',
    type: 'B738',
    pos: at,
    alt: 5000,
    hdg: 90,
    onFrequency: true,
  });
  const scene: Scene = {
    sim,
    selectedId: null,
    heardId: null,
    tickFraction: 0,
    showTrails: false,
    showIntent: false,
    showConflicts: false,
    showHeadings: false,
    isNew: () => false,
  };
  const view: View = { cx: 0, cy: 0, scale: 8, w: 300, h: 200 };
  const texts: string[] = [];
  const ctx = {
    font: '',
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
    fillText: (text: string) => void texts.push(text),
  } as unknown as CanvasRenderingContext2D;
  const hit = drawModern(ctx, view, scene, EHAM, SCOPE.daylight.scope);
  expect(hit.labels).toHaveLength(1);
  expect(texts).toContain('KLM1');
});
