/**
 * The Modern scope's colours, for the radar screen, the tower ground radar and the debrief replay. Renderers take
 * these as an argument; the components pick the one for the active theme.
 */
import { UI_FONT } from './font';
import type { ThemeId } from './themeId';

export interface ScopeColors {
  ring: string;
  ringText: string;
  tma: string;
  final: string;
  runway: string;
  fix: string;
  fixText: string;
  text: string;
  sub: string;
  dim: string;
  blue: string;
  blueText: string;
  blueBg: string;
  blueBgText: string;
  green: string;
  amber: string;
  amberText: string;
  amberBg: string;
  amberBoxText: string;
  red: string;
  redBg: string;
  redBoxText: string;
  guide: string;
  guideText: string;
  roseRing: string;
  heard: string;
  leader: string;
  selectFill: string;
  intentSelected: string;
  intent: string;
  conflictHotFill: string;
  conflictCoolFill: string;
}

export interface RadarColors {
  target: Record<'plain' | 'cleared' | 'selected' | 'pending', string>;
  bg: string;
  apron: string;
  taxiArea: string;
  taxiway: string;
  runway: [string, string];
  text: [string, string];
  coneFill: string;
  coneLine: string;
  /** The Radar font: Inter on the Modern desk, the monospaced one on the Realistic desk. */
  font: string;
}

export interface ReplayColors {
  bg: string;
  runway: string;
  trail: string;
  hot: string;
  dep: string;
  arr: string;
  text: string;
}

export interface ScopePalette {
  scope: ScopeColors;
  radar: RadarColors;
  replay: ReplayColors;
}

const MONO = '"Atkinson Hyperlegible Mono Variable", ui-monospace, monospace';

export const SCOPE: Record<ThemeId, ScopePalette> = {
  midnight: {
    scope: {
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
    },
    radar: {
      target: { plain: '#e6ebf2', cleared: '#7ad7a8', selected: '#5cc8ff', pending: '#8b97ab' },
      bg: '#0a0f1a',
      apron: '#182131',
      taxiArea: '#222c3d',
      taxiway: '#2a3548',
      runway: ['#5a6a84', '#3a4659'],
      text: ['#c7d0de', '#8b97ab'],
      coneFill: 'rgba(92, 200, 255, 0.08)',
      coneLine: 'rgba(92, 200, 255, 0.35)',
      font: UI_FONT,
    },
    replay: {
      bg: '#0a0f1a',
      runway: '#5a6a84',
      trail: '#8b97ab',
      hot: '#ff6b6b',
      dep: '#9adcff',
      arr: '#e6ebf2',
      text: '#e6ebf2',
    },
  },
  graphite: {
    scope: {
      ring: '#3a3a3a',
      ringText: '#b0b0b0',
      tma: '#444444',
      final: '#5c6b80',
      runway: '#d8d8d8',
      fix: '#727272',
      fixText: '#c2c2c2',
      text: '#ececec',
      sub: '#cfcfcf',
      dim: '#a6a6a6',
      blue: '#6cc8ff',
      blueText: '#a9deff',
      blueBg: '#17303f',
      blueBgText: '#e6f4ff',
      green: '#7ed9ab',
      amber: '#f5b550',
      amberText: '#f7d9a0',
      amberBg: '#2e2412',
      amberBoxText: '#f7d9a0',
      red: '#ff8080',
      redBg: '#351a1a',
      redBoxText: '#ffc2c2',
      guide: 'rgba(183, 155, 255, 0.55)',
      guideText: '#cdbcff',
      roseRing: '#7a7a7a',
      heard: '#ffd54a',
      leader: '#7a7a7a',
      selectFill: 'rgba(108, 200, 255, 0.12)',
      intentSelected: 'rgba(108, 200, 255, 0.7)',
      intent: 'rgba(166, 166, 166, 0.65)',
      conflictHotFill: 'rgba(255, 128, 128, 0.07)',
      conflictCoolFill: 'rgba(245, 181, 80, 0.06)',
    },
    radar: {
      target: { plain: '#ececec', cleared: '#7ed9ab', selected: '#6cc8ff', pending: '#a6a6a6' },
      bg: '#141414',
      apron: '#202020',
      taxiArea: '#282828',
      taxiway: '#343434',
      runway: ['#7a7a7a', '#525252'],
      text: ['#d8d8d8', '#a6a6a6'],
      coneFill: 'rgba(108, 200, 255, 0.08)',
      coneLine: 'rgba(108, 200, 255, 0.35)',
      font: UI_FONT,
    },
    replay: {
      bg: '#141414',
      runway: '#8a8a8a',
      trail: '#a6a6a6',
      hot: '#ff8080',
      dep: '#a9deff',
      arr: '#ececec',
      text: '#ececec',
    },
  },
  daylight: {
    scope: {
      ring: '#c5ced9',
      ringText: '#3d4e63',
      tma: '#b3bfcd',
      final: '#5c6b7d',
      runway: '#4c5563',
      fix: '#8795a6',
      fixText: '#48586b',
      text: '#14202e',
      sub: '#33455a',
      dim: '#42536a',
      blue: '#0b5fa5',
      blueText: '#0a4c84',
      blueBg: '#d8eafa',
      blueBgText: '#0a3d6b',
      green: '#146340',
      amber: '#855000',
      amberText: '#6a3f00',
      amberBg: '#fdeed2',
      amberBoxText: '#5b3600',
      red: '#b01e28',
      redBg: '#fde3e3',
      redBoxText: '#8a121b',
      guide: 'rgba(98, 56, 189, 0.55)',
      guideText: '#4a2a9a',
      roseRing: '#8b98a9',
      heard: '#7d5f00',
      leader: '#7b899a',
      selectFill: 'rgba(11, 95, 165, 0.12)',
      intentSelected: 'rgba(11, 95, 165, 0.7)',
      intent: 'rgba(66, 83, 106, 0.75)',
      conflictHotFill: 'rgba(176, 30, 40, 0.07)',
      conflictCoolFill: 'rgba(133, 80, 0, 0.06)',
    },
    radar: {
      target: { plain: '#14202e', cleared: '#146340', selected: '#0b5fa5', pending: '#4d5f74' },
      bg: '#e9eef4',
      apron: '#d5dbe2',
      taxiArea: '#cbd2da',
      taxiway: '#9aa4b0',
      runway: ['#4c5563', '#7c8794'],
      text: ['#1c2a3a', '#44546a'],
      coneFill: 'rgba(11, 95, 165, 0.08)',
      coneLine: 'rgba(11, 95, 165, 0.35)',
      font: UI_FONT,
    },
    replay: {
      bg: '#e9eef4',
      runway: '#4c5563',
      trail: '#5c6c80',
      hot: '#b01e28',
      dep: '#0a4c84',
      arr: '#14202e',
      text: '#14202e',
    },
  },
  sand: {
    scope: {
      ring: '#cbbfa9',
      ringText: '#4a3d2c',
      tma: '#bdae94',
      final: '#6b5d48',
      runway: '#4f4639',
      fix: '#94856e',
      fixText: '#554838',
      text: '#2a2319',
      sub: '#4a3f30',
      dim: '#4f4434',
      blue: '#0f568f',
      blueText: '#0c4674',
      blueBg: '#d9e6ec',
      blueBgText: '#0a3a60',
      green: '#1b5f3a',
      amber: '#7f4600',
      amberText: '#653700',
      amberBg: '#f8e2b9',
      amberBoxText: '#563000',
      red: '#a31f27',
      redBg: '#f8dbd3',
      redBoxText: '#7f1319',
      guide: 'rgba(92, 53, 176, 0.55)',
      guideText: '#47278f',
      roseRing: '#998a72',
      heard: '#745600',
      leader: '#8a7b64',
      selectFill: 'rgba(15, 86, 143, 0.12)',
      intentSelected: 'rgba(15, 86, 143, 0.7)',
      intent: 'rgba(79, 68, 52, 0.75)',
      conflictHotFill: 'rgba(163, 31, 39, 0.07)',
      conflictCoolFill: 'rgba(127, 70, 0, 0.06)',
    },
    radar: {
      target: { plain: '#2a2319', cleared: '#1b5f3a', selected: '#0f568f', pending: '#5f5342' },
      bg: '#ebe3d3',
      apron: '#ddd2be',
      taxiArea: '#d4c9b3',
      taxiway: '#a39680',
      runway: ['#4f4639', '#7a705e'],
      text: ['#2a2319', '#5f5342'],
      coneFill: 'rgba(15, 86, 143, 0.08)',
      coneLine: 'rgba(15, 86, 143, 0.35)',
      font: UI_FONT,
    },
    replay: {
      bg: '#ebe3d3',
      runway: '#4f4639',
      trail: '#66594a',
      hot: '#a31f27',
      dep: '#0c4674',
      arr: '#2a2319',
      text: '#2a2319',
    },
  },
  contrast: {
    scope: {
      ring: '#6e6e6e',
      ringText: '#e6e6e6',
      tma: '#666666',
      final: '#c8c8c8',
      runway: '#ffffff',
      fix: '#8c8c8c',
      fixText: '#e0e0e0',
      text: '#ffffff',
      sub: '#f2f2f2',
      dim: '#d2d2d2',
      blue: '#7fd6ff',
      blueText: '#c4ecff',
      blueBg: '#00283f',
      blueBgText: '#ffffff',
      green: '#8df0bd',
      amber: '#ffc861',
      amberText: '#ffe3ae',
      amberBg: '#2b1c00',
      amberBoxText: '#ffe3ae',
      red: '#ff9d9d',
      redBg: '#330005',
      redBoxText: '#ffd0d0',
      guide: 'rgba(205, 184, 255, 0.7)',
      guideText: '#e6dcff',
      roseRing: '#a0a0a0',
      heard: '#ffe066',
      leader: '#9a9a9a',
      selectFill: 'rgba(127, 214, 255, 0.12)',
      intentSelected: 'rgba(127, 214, 255, 0.7)',
      intent: 'rgba(210, 210, 210, 0.6)',
      conflictHotFill: 'rgba(255, 157, 157, 0.07)',
      conflictCoolFill: 'rgba(255, 200, 97, 0.06)',
    },
    radar: {
      target: { plain: '#ffffff', cleared: '#8df0bd', selected: '#7fd6ff', pending: '#d2d2d2' },
      bg: '#000000',
      apron: '#1c1c1c',
      taxiArea: '#262626',
      taxiway: '#3a3a3a',
      runway: ['#d0d0d0', '#888888'],
      text: ['#ffffff', '#d2d2d2'],
      coneFill: 'rgba(255, 255, 255, 0.08)',
      coneLine: 'rgba(255, 255, 255, 0.4)',
      font: UI_FONT,
    },
    replay: {
      bg: '#000000',
      runway: '#d0d0d0',
      trail: '#c8c8c8',
      hot: '#ff9d9d',
      dep: '#7fd6ff',
      arr: '#ffffff',
      text: '#ffffff',
    },
  },
};

/** The Realistic ground radar's colours, which never follow the page theme. */
export const REALISTIC_RADAR: RadarColors = {
  target: { plain: '#3fd13f', cleared: '#3fd13f', selected: '#ffffff', pending: '#6a6a6a' },
  bg: '#000000',
  apron: '#141414',
  taxiway: '#202020',
  taxiArea: '#1c1c1c',
  runway: ['#4a4a4a', '#2e2e2e'],
  text: ['#a0a0a0', '#6a6a6a'],
  coneFill: 'rgba(63, 209, 63, 0.06)',
  coneLine: 'rgba(63, 209, 63, 0.3)',
  font: MONO,
};
