import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/game/settings';
import { drawRose, hdg3, roseLayout } from '../src/render/headings';
import type { View } from '../src/render/common';

function makeCtx() {
  const calls: { name: string; args: unknown[] }[] = [];
  const texts: { text: string; x: number; y: number; font: string; fillStyle: string }[] = [];
  let saves = 0;
  let restores = 0;
  const ctx = {
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 0,
    font: '',
    textAlign: '',
    textBaseline: '',
    globalAlpha: 1,
    save() {
      saves++;
      calls.push({ name: 'save', args: [] });
    },
    restore() {
      restores++;
      calls.push({ name: 'restore', args: [] });
    },
    beginPath() {
      calls.push({ name: 'beginPath', args: [] });
    },
    arc(...args: unknown[]) {
      calls.push({ name: 'arc', args });
    },
    stroke() {
      calls.push({ name: 'stroke', args: [] });
    },
    moveTo(...args: unknown[]) {
      calls.push({ name: 'moveTo', args });
    },
    lineTo(...args: unknown[]) {
      calls.push({ name: 'lineTo', args });
    },
    fillText(text: string, x: number, y: number) {
      texts.push({ text, x, y, font: ctx.font, fillStyle: ctx.fillStyle });
      calls.push({ name: 'fillText', args: [text, x, y] });
    },
    setLineDash(...args: unknown[]) {
      calls.push({ name: 'setLineDash', args });
    },
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    calls,
    texts,
    get saves() {
      return saves;
    },
    get restores() {
      return restores;
    },
  };
}

const view = (w: number, h: number): View => ({ cx: 0, cy: 0, scale: 1, w, h });

describe('hdg3', () => {
  it('formats headings as 001-360 with north as 360', () => {
    expect(hdg3(0)).toBe('360');
    expect(hdg3(0.4)).toBe('360');
    expect(hdg3(5)).toBe('005');
    expect(hdg3(90)).toBe('090');
    expect(hdg3(359.4)).toBe('359');
    expect(hdg3(359.6)).toBe('360');
    expect(hdg3(360)).toBe('360');
    expect(hdg3(450)).toBe('090');
    expect(hdg3(-90)).toBe('270');
  });
});

describe('roseLayout', () => {
  it('centres on the airport when nothing is selected', () => {
    const small = roseLayout(view(400, 300), { x: 200, y: 150 }, null);
    expect(small).toEqual({ x: 200, y: 150, r: 300 * 0.36 });

    const normal = roseLayout(view(1000, 700), { x: 500, y: 350 }, null);
    expect(normal).toEqual({ x: 500, y: 350, r: 700 * 0.36 });

    const large = roseLayout(view(2000, 1500), { x: 1000, y: 750 }, null);
    expect(large).toEqual({ x: 1000, y: 750, r: 1500 * 0.36 });
  });

  it('centres on the selected aircraft and clamps radius', () => {
    const small = roseLayout(view(400, 300), { x: 200, y: 150 }, { x: 50, y: 60 });
    expect(small.x).toBe(50);
    expect(small.y).toBe(60);
    expect(small.r).toBe(90); // 300*0.24 = 72, clamped to 90

    const normal = roseLayout(view(1000, 700), { x: 500, y: 350 }, { x: 111, y: 222 });
    expect(normal).toEqual({ x: 111, y: 222, r: 168 }); // 700*0.24

    const large = roseLayout(view(2000, 1500), { x: 1000, y: 750 }, { x: 333, y: 444 });
    expect(large).toEqual({ x: 333, y: 444, r: 170 }); // 1500*0.24 = 360, clamped to 170
  });
});

describe('drawRose', () => {
  const colors = { ring: '#333', text: '#888', heading: '#ff0' };
  const rose = { x: 400, y: 300, r: 100 };

  it('draws the 12 compass labels once, positioned correctly, with balanced save/restore', () => {
    const rec = makeCtx();
    const { texts } = rec;
    drawRose(rec.ctx, rose, null, colors, 'Mono');

    expect(rec.saves).toBe(1);
    expect(rec.restores).toBe(1);

    const labels = ['030', '060', '090', '120', '150', '180', '210', '240', '270', '300', '330', '360'];
    for (const label of labels) {
      expect(texts.filter((t) => t.text === label)).toHaveLength(1);
    }
    expect(texts).toHaveLength(12);

    const north = texts.find((t) => t.text === '360')!;
    expect(north.x).toBeCloseTo(400, 5);
    expect(north.y).toBeCloseTo(300 - (100 + 14), 5); // above centre

    const east = texts.find((t) => t.text === '090')!;
    expect(east.x).toBeCloseTo(400 + (100 + 14), 5); // right of centre
    expect(east.y).toBeCloseTo(300, 5);

    // no heading-specific text style leaked as an extra label; all 12 are the ring labels
    for (const t of texts) {
      expect(t.font).toBe('10px Mono');
      expect(t.fillStyle).toBe('#888');
    }
  });

  it('draws no heading line or 13th text when hdg is null', () => {
    const { ctx, texts, calls } = makeCtx();
    drawRose(ctx, rose, null, colors, 'Mono');
    expect(texts).toHaveLength(12);
    // No moveTo/lineTo should originate near the centre for a heading line (16px offset).
    // The ticks go from r to r-len; a heading line would go from 16 to r along a direction.
    const headingMoves = calls.filter((c) => {
      if (c.name !== 'moveTo') return false;
      const x = c.args[0] as number;
      const y = c.args[1] as number;
      const dist = Math.hypot(x - 400, y - 300);
      return Math.abs(dist - 16) < 0.1;
    });
    expect(headingMoves).toHaveLength(0);
  });

  it('draws the selected heading line and label when hdg is provided', () => {
    const { ctx, texts } = makeCtx();
    drawRose(ctx, rose, 270, colors, 'Mono');

    expect(texts).toHaveLength(13);
    const last = texts[texts.length - 1]!;
    expect(last.text).toBe('270');
    // hdg 270 is west: left of centre
    expect(last.x).toBeCloseTo(400 - (100 + 32), 5);
    expect(last.y).toBeCloseTo(300, 5);
    expect(last.font).toBe('700 12px Mono');
    expect(last.fillStyle).toBe('#ff0');
  });

  it('does not set globalAlpha', () => {
    const rec = makeCtx();
    (rec.ctx as unknown as { globalAlpha: number }).globalAlpha = 0.4;
    drawRose(rec.ctx, rose, 90, colors, 'Mono');
    expect((rec.ctx as unknown as { globalAlpha: number }).globalAlpha).toBe(0.4);
  });
});

describe('DEFAULT_SETTINGS.showHeadings', () => {
  it('defaults to false', () => {
    expect(DEFAULT_SETTINGS.showHeadings).toBe(false);
  });
});
