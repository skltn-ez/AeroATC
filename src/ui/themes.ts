/**
 * Page theme palettes: the CSS variables for the interface, and the colours the canvases will read.
 * The canvases have their own: src/render/scopePalette.ts and groundPalette.ts.
 */
import type { ThemeId } from '../render/themeId';

export type { ThemeId };
export type ThemeChoice = ThemeId | 'auto';

type BaseKey =
  | 'bg'
  | 'panel'
  | 'card'
  | 'raised'
  | 'line'
  | 'edge'
  | 'text'
  | 'text2'
  | 'dim'
  | 'blue'
  | 'blue-bg'
  | 'blue-line'
  | 'blue-text'
  | 'on-accent'
  | 'green'
  | 'green-bg'
  | 'green-line'
  | 'amber'
  | 'amber-bg'
  | 'amber-line'
  | 'amber-text'
  | 'red'
  | 'red-bg'
  | 'red-line'
  | 'violet'
  | 'heard';

export type CssKey = BaseKey | 'glass' | 'scrim' | 'glow' | 'scope-in' | 'scope-out';

export interface ThemePalette {
  scheme: 'dark' | 'light';
  css: Record<CssKey, string>;
}

export const THEMES: { id: ThemeChoice; name: string; hint: string }[] = [
  { id: 'midnight', name: 'Midnight', hint: 'Dark blue, the original' },
  { id: 'graphite', name: 'Graphite', hint: 'Neutral dark grey' },
  { id: 'daylight', name: 'Daylight', hint: 'Light and cool' },
  { id: 'sand', name: 'Sand', hint: 'Warm paper light' },
  { id: 'contrast', name: 'High contrast', hint: 'Black and white' },
  { id: 'auto', name: 'Match my device', hint: 'Midnight or Daylight' },
];

const hexToRgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const alpha = (hex: string, a: number) => `rgba(${hexToRgb(hex).join(', ')}, ${a})`;

const BASE: Record<ThemeId, Record<BaseKey, string>> = {
  midnight: {
    bg: '#0a0f1a',
    panel: '#0d1422',
    card: '#111a2b',
    raised: '#1a2538',
    line: '#1f2a3d',
    edge: '#6b7a93',
    text: '#e6ebf2',
    text2: '#c7d0de',
    dim: '#8b97ab',
    blue: '#5cc8ff',
    'blue-bg': '#0e2337',
    'blue-line': '#1e4466',
    'blue-text': '#9adcff',
    'on-accent': '#06131f',
    green: '#7ad7a8',
    'green-bg': '#0f2420',
    'green-line': '#25503f',
    amber: '#f5b04c',
    'amber-bg': '#241b0d',
    'amber-line': '#5c4419',
    'amber-text': '#f5d59a',
    red: '#ff6b6b',
    'red-bg': '#2a1216',
    'red-line': '#6b2a2f',
    violet: '#ad8cff',
    heard: '#ffd54a',
  },
  graphite: {
    bg: '#141414',
    panel: '#1a1a1a',
    card: '#232323',
    raised: '#2e2e2e',
    line: '#383838',
    edge: '#858585',
    text: '#ececec',
    text2: '#cfcfcf',
    dim: '#a6a6a6',
    blue: '#6cc8ff',
    'blue-bg': '#17303f',
    'blue-line': '#2f5f7d',
    'blue-text': '#a9deff',
    'on-accent': '#101010',
    green: '#7ed9ab',
    'green-bg': '#182b21',
    'green-line': '#2f5a45',
    amber: '#f5b550',
    'amber-bg': '#2e2412',
    'amber-line': '#6b5426',
    'amber-text': '#f7d9a0',
    red: '#ff8080',
    'red-bg': '#351a1a',
    'red-line': '#7d3838',
    violet: '#b79bff',
    heard: '#ffd54a',
  },
  daylight: {
    bg: '#e9eef4',
    panel: '#fafcfe',
    card: '#ffffff',
    raised: '#dfe7f0',
    line: '#c3cedb',
    edge: '#6b7c90',
    text: '#14202e',
    text2: '#33455a',
    dim: '#4d5f74',
    blue: '#0b5fa5',
    'blue-bg': '#d8eafa',
    'blue-line': '#86b7de',
    'blue-text': '#0a4c84',
    'on-accent': '#ffffff',
    green: '#146340',
    'green-bg': '#daf1e5',
    'green-line': '#86c4a5',
    amber: '#855000',
    'amber-bg': '#fdeed2',
    'amber-line': '#d6ae62',
    'amber-text': '#6a3f00',
    red: '#b01e28',
    'red-bg': '#fde3e3',
    'red-line': '#de9494',
    violet: '#6238bd',
    heard: '#7d5f00',
  },
  sand: {
    bg: '#ebe3d3',
    panel: '#f8f2e6',
    card: '#fdf9f0',
    raised: '#e3d9c5',
    line: '#cdbfa5',
    edge: '#807258',
    text: '#2a2319',
    text2: '#4a3f30',
    dim: '#5f5342',
    blue: '#0f568f',
    'blue-bg': '#d9e6ec',
    'blue-line': '#8fb3c9',
    'blue-text': '#0c4674',
    'on-accent': '#ffffff',
    green: '#1b5f3a',
    'green-bg': '#dcead3',
    'green-line': '#93bb8f',
    amber: '#7f4600',
    'amber-bg': '#f8e2b9',
    'amber-line': '#cfa458',
    'amber-text': '#653700',
    red: '#a31f27',
    'red-bg': '#f8dbd3',
    'red-line': '#d98f86',
    violet: '#5c35b0',
    heard: '#745600',
  },
  contrast: {
    bg: '#000000',
    panel: '#000000',
    card: '#0a0a0a',
    raised: '#262626',
    line: '#b8b8b8',
    edge: '#ffffff',
    text: '#ffffff',
    text2: '#f2f2f2',
    dim: '#d2d2d2',
    blue: '#7fd6ff',
    'blue-bg': '#00283f',
    'blue-line': '#7fd6ff',
    'blue-text': '#c4ecff',
    'on-accent': '#000000',
    green: '#8df0bd',
    'green-bg': '#00260f',
    'green-line': '#8df0bd',
    amber: '#ffc861',
    'amber-bg': '#2b1c00',
    'amber-line': '#ffc861',
    'amber-text': '#ffe3ae',
    red: '#ff9d9d',
    'red-bg': '#330005',
    'red-line': '#ff9d9d',
    violet: '#cdb8ff',
    heard: '#ffe066',
  },
};

const palette = (id: ThemeId): ThemePalette => {
  const base = BASE[id];
  return {
    scheme: id === 'daylight' || id === 'sand' ? 'light' : 'dark',
    css: {
      ...base,
      glass: alpha(base.panel, 0.9),
      scrim: 'rgba(5, 8, 14, 0.78)',
      glow: alpha(base.blue, 0.18),
      'scope-in': id === 'midnight' ? '#0f1828' : base.panel,
      'scope-out': base.bg,
    },
  };
};

export const PALETTES: Record<ThemeId, ThemePalette> = {
  midnight: palette('midnight'),
  graphite: palette('graphite'),
  daylight: palette('daylight'),
  sand: palette('sand'),
  contrast: palette('contrast'),
};

/** Auto follows the device; anything unknown falls back to Midnight. */
export function resolveTheme(choice: unknown, prefersDark: boolean): ThemeId {
  if (choice === 'auto') return prefersDark ? 'midnight' : 'daylight';
  if (choice === 'graphite' || choice === 'daylight' || choice === 'sand' || choice === 'contrast')
    return choice;
  return 'midnight';
}

/** The name of a choice, for buttons and labels. */
export function themeName(choice: ThemeChoice): string {
  return THEMES.find((t) => t.id === choice)?.name ?? 'Midnight';
}

/** The next choice in the list, wrapping round. */
export function nextTheme(choice: ThemeChoice): ThemeChoice {
  const i = THEMES.findIndex((t) => t.id === choice);
  return THEMES[(i + 1) % THEMES.length]!.id;
}

/**
 * One block per theme. Each sets the text colour too: a dark part inside a light page would otherwise inherit
 * the page's dark text.
 */
export function themeCss(): string {
  const block = (id: ThemeId, selector: string) => {
    const { scheme, css } = PALETTES[id];
    const vars = (Object.entries(css) as [CssKey, string][])
      .map(([key, value]) => `  --${key}: ${value};`)
      .join('\n');
    return `${selector} {\n  color-scheme: ${scheme};\n  color: var(--text);\n${vars}\n}`;
  };
  return [
    block('midnight', ":root, :root[data-theme='midnight']"),
    block('graphite', ":root[data-theme='graphite']"),
    block('daylight', ":root[data-theme='daylight']"),
    block('sand', ":root[data-theme='sand']"),
    block('contrast', ":root[data-theme='contrast']"),
    block('midnight', '.app.realistic, .on-view'),
  ].join('\n');
}

let active: ThemeId = 'midnight';
const listeners = new Set<() => void>();

/** The theme on screen now, for the canvases: read it in each frame. */
export const activeTheme = (): ThemeId => active;

/** For a canvas that is drawn once: called after each change. Returns the way to stop. */
export function onThemeChange(changed: () => void): () => void {
  listeners.add(changed);
  return () => listeners.delete(changed);
}

let media: MediaQueryList | null = null;
let listener: ((e: MediaQueryListEvent) => void) | null = null;

/** Writes the theme CSS once, sets data-theme and, for auto, follows the device live. */
export function applyTheme(choice: ThemeChoice): void {
  if (typeof document === 'undefined') return;
  if (!document.getElementById('theme-css')) {
    const style = document.createElement('style');
    style.id = 'theme-css';
    style.textContent = themeCss();
    document.head.appendChild(style);
  }
  // the first colour, set by the script in index.html, has done its work
  document.documentElement.style.backgroundColor = '';
  const set = (id: ThemeId) => {
    document.documentElement.setAttribute('data-theme', id);
    active = id;
    for (const changed of listeners) changed();
  };
  if (media && listener) {
    media.removeEventListener('change', listener);
    media = listener = null;
  }
  if (choice === 'auto') {
    media = window.matchMedia('(prefers-color-scheme: dark)');
    listener = (e) => set(e.matches ? 'midnight' : 'daylight');
    set(media.matches ? 'midnight' : 'daylight');
    media.addEventListener('change', listener);
  } else {
    set(resolveTheme(choice, true));
  }
}
