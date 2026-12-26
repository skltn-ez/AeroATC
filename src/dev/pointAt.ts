/**
 * Development only: point at something on the page, say what is wrong, and copy a note that names the exact spot.
 * Loaded by main.tsx when the dev server runs; it is not in the built game.
 */

/** A canvas can say what it shows at a spot (CSS pixels from its corner). */
export type Describe = (x: number, y: number) => string;
const describers = new WeakMap<Element, Describe>();
export const describeCanvas = (el: Element, f: Describe) => describers.set(el, f);

/** A short way to find an element again: its nearest id or classes, at most four levels. */
export function pathOf(el: Element): string {
  const parts: string[] = [];
  for (let e: Element | null = el; e && e !== document.body && parts.length < 4; e = e.parentElement) {
    const cls = [...e.classList].filter((c) => !c.startsWith('pt-')).slice(0, 2);
    parts.unshift(e.tagName.toLowerCase() + (e.id ? `#${e.id}` : '') + cls.map((c) => `.${c}`).join(''));
    if (e.id) break;
  }
  return parts.join(' > ');
}

export function noteFor(el: Element, x: number, y: number, comment: string): string {
  const box = el.getBoundingClientRect();
  const own = describers.get(el)?.(x - box.left, y - box.top);
  const text = (el.getAttribute('aria-label') ?? el.textContent ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 60);
  return [
    `Comment: ${comment || '(none)'}`,
    `Spot: ${own ?? (text ? `"${text}"` : 'no text')}`,
    `Element: ${pathOf(el)}`,
    `Window: ${innerWidth}x${innerHeight}, at ${Math.round(x)},${Math.round(y)}`,
  ].join('\n');
}

export function startPointAt(): void {
  const css = document.createElement('style');
  css.textContent = `
.pt-btn{position:fixed;left:12px;bottom:44px;z-index:9999;padding:6px 12px;border:1px solid #55647a;border-radius:6px;background:#0d1626;color:#d5deea;font:600 13px system-ui;cursor:pointer}
.pt-btn[aria-pressed=true]{background:#5cc8ff;color:#07101c}
.pt-frame{position:fixed;z-index:9997;border:2px solid #5cc8ff;border-radius:4px;pointer-events:none}
.pt-box{position:fixed;z-index:9999;width:300px;padding:10px;border:1px solid #5cc8ff;border-radius:8px;background:#0d1626;color:#d5deea;font:13px system-ui}
.pt-box p{margin:0 0 8px;white-space:pre-line}
.pt-box input{width:100%;box-sizing:border-box;padding:6px;border:1px solid #55647a;border-radius:4px;background:#07101c;color:#fff;font:inherit}
.pt-box textarea{width:100%;height:90px;box-sizing:border-box;margin-top:8px;background:#07101c;color:#fff;font:11px monospace}
body.pt-on,body.pt-on *{cursor:crosshair!important}`;
  const btn = document.createElement('button');
  btn.className = 'pt-btn';
  btn.type = 'button';
  btn.textContent = 'Point';
  btn.title = 'Click, then click what you mean on the page';
  const frame = document.createElement('div');
  frame.className = 'pt-frame';
  frame.hidden = true;
  let box: HTMLElement | null = null;
  let on = false;
  const mine = (t: EventTarget | null) => t instanceof Element && !!t.closest('.pt-btn,.pt-box');
  const set = (v: boolean) => {
    on = v;
    btn.setAttribute('aria-pressed', String(v));
    document.body.classList.toggle('pt-on', v);
    if (!v) frame.hidden = true;
  };
  const close = () => {
    box?.remove();
    box = null;
    frame.hidden = true;
  };
  const around = (el: Element, x: number, y: number) => {
    // on a canvas the spot itself, elsewhere the whole element
    const r = describers.has(el) ? new DOMRect(x - 14, y - 14, 28, 28) : el.getBoundingClientRect();
    Object.assign(frame.style, {
      left: `${r.x}px`,
      top: `${r.y}px`,
      width: `${r.width}px`,
      height: `${r.height}px`,
      borderRadius: describers.has(el) ? '50%' : '4px',
    });
    frame.hidden = false;
  };
  const ask = (el: Element, x: number, y: number) => {
    close();
    around(el, x, y);
    const b = document.createElement('div');
    b.className = 'pt-box';
    b.style.left = `${Math.max(8, Math.min(x + 20, innerWidth - 320))}px`;
    b.style.top = `${Math.max(8, Math.min(y + 20, innerHeight - 230))}px`;
    const what = document.createElement('p');
    what.textContent = noteFor(el, x, y, '').split('\n')[1]!.replace('Spot: ', '');
    const input = document.createElement('input');
    input.placeholder = "What's wrong here? Enter copies it";
    input.setAttribute('aria-label', 'Your comment');
    b.append(what, input);
    b.addEventListener('keydown', (e) => {
      e.stopPropagation(); // the game must not hear Space or Escape
      if (e.key === 'Escape') close();
      if (e.key !== 'Enter') return;
      const note = noteFor(el, x, y, input.value.trim());
      const copied = () => {
        what.textContent = 'Copied. Paste it in the chat.';
        input.remove();
        setTimeout(() => box === b && close(), 2500);
      };
      const byHand = () => {
        what.textContent = 'Copy this into the chat:';
        const t = document.createElement('textarea');
        t.value = note;
        input.replaceWith(t);
        t.select();
      };
      if (navigator.clipboard) navigator.clipboard.writeText(note).then(copied, byHand);
      else byHand();
    });
    document.body.append(b);
    box = b;
    input.focus();
  };
  btn.addEventListener('click', () => {
    close();
    set(!on);
  });
  // before the page: while pointing, a click must not press what is under it
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click'] as const)
    window.addEventListener(
      type,
      (e) => {
        if (!on || mine(e.target)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (type !== 'click' || !(e.target instanceof Element)) return;
        const { clientX, clientY, target } = e as MouseEvent & { target: Element };
        set(false);
        ask(target, clientX, clientY);
      },
      true,
    );
  window.addEventListener('mousemove', (e) => {
    if (on && e.target instanceof Element && !mine(e.target)) around(e.target, e.clientX, e.clientY);
  });
  window.addEventListener(
    'keydown',
    (e) => {
      if (!on || e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      set(false);
    },
    true,
  );
  document.head.append(css);
  document.body.append(btn, frame);
}
