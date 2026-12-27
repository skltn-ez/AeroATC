/**
 * Fixed-width fields for canvas text. Canvas digits are not tabular, so every changing field is drawn at the
 * same x: digits are measured as '8' and the field keeps the width of its widest value.
 */

/** One field of a data line: the widest value it can hold, and the space before it. */
export interface FieldSpec {
  /** Widest value: digits are measured as '8', other characters as themselves. */
  widest: string;
  /** Space before this field, px. */
  before?: number;
}

export interface FieldBox {
  /** Left edge, px from the start of the line. */
  x: number;
  /** Width of the widest value, px. */
  w: number;
}

/** Lays fields out left to right. Every digit is measured as '8', so the width never changes with the value. */
export function fieldLayout(measure: (text: string) => number, fields: readonly FieldSpec[]): FieldBox[] {
  const width = (text: string): number => {
    let w = 0;
    for (const ch of text) w += measure(ch >= '0' && ch <= '9' ? '8' : ch);
    return w;
  };
  const out: FieldBox[] = [];
  let x = 0;
  for (const f of fields) {
    x += f.before ?? 0;
    const w = width(f.widest);
    out.push({ x, w });
    x += w;
  }
  return out;
}

export type FieldAlign = 'left' | 'right' | 'center';

/** The x at which to draw a string of `width` px in a field. */
export function fieldTextX(box: FieldBox, width: number, align: FieldAlign): number {
  if (align === 'left') return box.x;
  if (align === 'right') return box.x + box.w - width;
  return box.x + (box.w - width) / 2;
}

let caches = new WeakMap<CanvasRenderingContext2D, Map<string, number>>();

/** Forget the widths: call it when a font has loaded, they may be those of the stand-in font. */
export function forgetWidths(): void {
  caches = new WeakMap();
}

/** Text width in the context's current font, cached per context and font. */
export function measureIn(ctx: CanvasRenderingContext2D, text: string): number {
  let cache = caches.get(ctx);
  if (!cache) {
    cache = new Map();
    caches.set(ctx, cache);
  }
  const key = `${ctx.font}\u0000${text}`;
  let w = cache.get(key);
  if (w === undefined) {
    w = ctx.measureText(text).width;
    cache.set(key, w);
  }
  return w;
}
