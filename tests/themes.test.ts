import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { DEFAULT_SETTINGS, load } from '../src/game/settings';
import {
  PALETTES,
  THEMES,
  nextTheme,
  resolveTheme,
  themeCss,
  themeName,
  type CssKey,
  type ThemeId,
} from '../src/ui/themes';

type Rgb = [number, number, number, number];
const IDS: ThemeId[] = ['midnight', 'graphite', 'daylight', 'sand', 'contrast'];
const KEYS = [
  'bg',
  'panel',
  'card',
  'raised',
  'line',
  'edge',
  'text',
  'text2',
  'dim',
  'blue',
  'blue-bg',
  'blue-line',
  'blue-text',
  'on-accent',
  'green',
  'green-bg',
  'green-line',
  'amber',
  'amber-bg',
  'amber-line',
  'amber-text',
  'red',
  'red-bg',
  'red-line',
  'violet',
  'heard',
  'glass',
  'scrim',
  'glow',
  'scope-in',
  'scope-out',
];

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

const over = (c: string, under: string): string => {
  const [r, g, b, a] = parse(c);
  const [ur, ug, ub] = parse(under);
  const mix = (x: number, y: number) => Math.round(x * a + y * (1 - a));
  return `rgb(${mix(r, ur)}, ${mix(g, ug)}, ${mix(b, ub)})`;
};

const TEXT_PAIRS: [CssKey, CssKey[]][] = [
  ['text', ['bg', 'panel', 'card']],
  ['text2', ['bg', 'panel', 'card']],
  ['dim', ['bg', 'panel', 'card']],
  ['blue', ['bg', 'panel', 'card']],
  ['blue-text', ['bg', 'panel', 'card']],
  ['green', ['bg', 'panel', 'card']],
  ['amber', ['bg', 'panel', 'card']],
  ['amber-text', ['bg', 'panel', 'card']],
  ['red', ['bg', 'panel', 'card']],
  ['violet', ['bg', 'panel', 'card']],
  ['heard', ['bg', 'panel', 'card']],
  ['text', ['raised', 'blue-bg', 'green-bg', 'amber-bg', 'red-bg']],
  ['text2', ['raised', 'blue-bg', 'green-bg', 'amber-bg', 'red-bg']],
  ['dim', ['raised', 'blue-bg', 'green-bg', 'amber-bg', 'red-bg']],
  ['amber', ['blue-bg', 'amber-bg', 'red-bg', 'green-bg']],
  ['red', ['blue-bg', 'red-bg']],
  ['on-accent', ['blue', 'amber', 'red', 'green']],
];

describe('palettes', () => {
  test('every theme has every key and a valid colour', () => {
    for (const id of IDS) {
      expect(Object.keys(PALETTES[id].css).sort()).toEqual([...KEYS].sort());
      for (const value of Object.values(PALETTES[id].css))
        expect(value).toMatch(/^(#[0-9a-f]{6}|rgba\(\d+, \d+, \d+, [\d.]+\))$/);
    }
  });

  test('text and symbols keep enough contrast on every background', () => {
    for (const id of IDS) {
      const min = id === 'contrast' ? 7 : 4.5;
      for (const [fg, bgs] of TEXT_PAIRS)
        for (const bg of bgs)
          expect(
            contrast(PALETTES[id].css[fg]!, PALETTES[id].css[bg]!),
            `${id} ${fg} on ${bg}`,
          ).toBeGreaterThanOrEqual(min);
    }
  });

  test('edge lines and borders keep 3:1 on every surface', () => {
    for (const id of IDS)
      for (const bg of ['bg', 'panel', 'card', 'raised'] as CssKey[])
        expect(
          contrast(PALETTES[id].css.edge, PALETTES[id].css[bg]!),
          `${id} edge on ${bg}`,
        ).toBeGreaterThanOrEqual(3);
  });

  test('glass and the menu read over a black or white picture', () => {
    for (const id of IDS) {
      const min = id === 'contrast' ? 7 : 4.5;
      const p = PALETTES[id].css;
      const menu = `rgba(${parse(p.panel).slice(0, 3).join(', ')}, 0.94)`;
      for (const under of ['#000000', '#ffffff']) {
        for (const backing of [p.glass, menu]) {
          const blended = over(backing, under);
          for (const fg of ['text', 'text2', 'dim'] as CssKey[])
            expect(contrast(p[fg]!, blended), `${id} ${fg} on glass over ${under}`).toBeGreaterThanOrEqual(
              min,
            );
        }
      }
    }
  });
});

describe('theme choice', () => {
  test('the list is in the agreed order', () => {
    expect(THEMES.map((t) => t.name)).toEqual([
      'Midnight',
      'Graphite',
      'Daylight',
      'Sand',
      'High contrast',
      'Match my device',
    ]);
    expect(THEMES.map((t) => t.id)).toEqual(['midnight', 'graphite', 'daylight', 'sand', 'contrast', 'auto']);
    expect(themeName('sand')).toBe('Sand');
    expect(nextTheme('contrast')).toBe('auto');
    expect(nextTheme('auto')).toBe('midnight');
  });

  test('resolveTheme follows the device for auto and falls back to midnight', () => {
    expect(resolveTheme('auto', true)).toBe('midnight');
    expect(resolveTheme('auto', false)).toBe('daylight');
    for (const id of IDS) expect(resolveTheme(id, false)).toBe(id);
    expect(resolveTheme('sepia', false)).toBe('midnight');
    expect(resolveTheme(undefined, true)).toBe('midnight');
    expect(resolveTheme(null, false)).toBe('midnight');
    expect(resolveTheme(42, false)).toBe('midnight');
  });

  test('themeCss has one rule per theme and keeps midnight in the realistic view and on-view boxes', () => {
    const css = themeCss();
    for (const id of IDS) expect(css.split(`data-theme='${id}'`).length - 1).toBe(1);
    expect(css).toContain('.app.realistic, .on-view');
    const onView = css.slice(css.indexOf('.app.realistic, .on-view'));
    expect(onView).toContain('--bg: #0a0f1a;');
    expect(onView).toContain('color-scheme: dark;');
    // else its text would inherit the dark text of a light page
    expect(onView).toContain('  color: var(--text);');
  });
});

test('old saved settings without theme load as midnight', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map<string, string>();
  const stub = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: stub,
    configurable: true,
    writable: true,
  });
  try {
    const old = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
    delete old.theme;
    stub.setItem('vectors.settings', JSON.stringify(old));
    expect(load('settings', DEFAULT_SETTINGS).theme).toBe('midnight');
    expect(DEFAULT_SETTINGS.theme).toBe('midnight');
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete (globalThis as unknown as Record<string, unknown>).localStorage;
  }
});

test('the first-paint script in index.html uses the palette background colours', () => {
  const html = readFileSync('index.html', 'utf8');
  const m = /var colors = \{([\s\S]*?)\};/.exec(html);
  expect(m).not.toBeNull();
  const found: Record<string, string> = {};
  for (const kv of m![1]!.matchAll(/(\w+):\s*'([^']+)'/g)) found[kv[1]!] = kv[2]!;
  expect(Object.keys(found).sort()).toEqual([...IDS].sort());
  for (const id of IDS) expect(found[id]).toBe(PALETTES[id].css.bg);
});

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '');
}

interface CssRule {
  selector: string;
  body: string;
}

function cssRules(src: string): CssRule[] {
  const text = stripComments(src);
  const out: CssRule[] = [];
  const stack: { selector: string; bodyStart: number }[] = [];
  let selectorStart = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') {
      stack.push({ selector: text.slice(selectorStart, i).trim(), bodyStart: i + 1 });
      selectorStart = i + 1;
    } else if (ch === '}' && stack.length > 0) {
      const top = stack.pop()!;
      if (!top.selector.startsWith('@'))
        out.push({ selector: top.selector, body: text.slice(top.bodyStart, i) });
      selectorStart = i + 1;
    }
  }
  return out;
}

function withoutNextTask(src: string): string {
  const lines = src.split('\n');
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (line.includes('end next task')) {
      skipping = false;
      continue;
    }
    if (line.includes('next task')) {
      skipping = true;
      continue;
    }
    if (!skipping) kept.push(line);
  }
  return kept.join('\n');
}

const cssFiles = ['styles.css', 'groundplay.css', 'groundmappage.css', 'phone.css'];
const realisticRule = /\.app\.realistic|\.dcb\b|\.rt\b|\.tower-bracket/;
const fixedColour = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\b(?:white|black)(?![\w-])/;

describe('no fixed colours in the page', () => {
  test('CSS keeps its colours in the theme variables', () => {
    for (const file of cssFiles) {
      const src = readFileSync(join('src/ui', file), 'utf8');
      for (const rule of cssRules(src)) {
        if (realisticRule.test(rule.selector)) continue;
        expect(fixedColour.test(rule.body), `${file}: ${rule.selector}`).toBe(false);
      }
    }
  });

  test('component inline styles use the theme variables', () => {
    const files = readdirSync('src/ui').filter((f) => f.endsWith('.tsx') && f !== 'realistic.tsx');
    for (const file of files) {
      const src = withoutNextTask(readFileSync(join('src/ui', file), 'utf8'));
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(fixedColour.test(code), file).toBe(false);
    }
  });
});

describe('disabled buttons', () => {
  const rules = cssRules(readFileSync('src/ui/styles.css', 'utf8'));
  const disabled = rules.find((r) =>
    r.selector
      .split(',')
      .map((s) => s.trim())
      .includes('.btn:disabled'),
  );

  test('a disabled .btn is dim, flat and the same size in every variant', () => {
    expect(disabled).toBeDefined();
    const body = disabled!.body;
    expect(body).toContain('background: var(--raised)');
    expect(body).toContain('color: var(--dim)');
    expect(body).toContain('border: 1px solid var(--line)');
    expect(body).toContain('cursor: default');
    expect(body).not.toContain('opacity');
    // after the base, primary, warn and small rules, so it overrides them
    for (const selector of ['.btn.primary', '.btn.warn', '.btn.small', '.btn:hover']) {
      const base = rules.findIndex((r) =>
        r.selector
          .split(',')
          .map((s) => s.trim())
          .includes(selector),
      );
      expect(rules.indexOf(disabled!), selector).toBeGreaterThan(base);
    }
  });

  test('nothing makes a disabled .btn bright again', () => {
    for (const file of cssFiles) {
      const src = readFileSync(join('src/ui', file), 'utf8');
      for (const rule of cssRules(src)) {
        const selectors = rule.selector.split(',').map((s) => s.trim());
        if (!selectors.some((s) => /\.btn[^\s]*:disabled/.test(s))) continue;
        if (file === 'styles.css' && selectors.includes('.btn:disabled')) continue;
        expect(rule.body, `${file}: ${rule.selector}`).not.toMatch(/(background|color|opacity)\s*:/);
      }
    }
  });

  test('disabled button text has enough contrast in every theme', () => {
    for (const id of IDS)
      expect(
        contrast(PALETTES[id].css.dim, PALETTES[id].css.raised),
        `${id} dim on raised`,
      ).toBeGreaterThanOrEqual(id === 'contrast' ? 7 : 4.5);
  });
});

test('the page font is Inter except the Realistic display', () => {
  const styles = readFileSync('src/ui/styles.css', 'utf8');
  const fontName = /Inter|Atkinson/;
  for (const rule of cssRules(styles)) {
    const allowed =
      rule.selector === ':root' || rule.selector === 'body' || rule.selector === '.app.realistic';
    if (!allowed) expect(fontName.test(rule.body), rule.selector).toBe(false);
  }
  const root = cssRules(styles).find((r) => r.selector === ':root')!;
  expect(root.body).toContain("--mono: 'Inter Variable'");
  const realistic = cssRules(styles).find((r) => r.selector === '.app.realistic')!;
  expect(realistic.body).toContain('Atkinson Hyperlegible Mono');
  expect(readFileSync('src/main.tsx', 'utf8')).toContain("import '@fontsource-variable/inter'");
});
