/**
 * Ground map view movement: a one-off smooth move to a frame, stopped by the player,
 * and the measurement of what covers the map.
 */
import { useEffect, useRef } from 'preact/hooks';
import type { MapFrame } from '../render/groundmap';
import type { Insets } from '../render/groundview';

export interface MapFrameMover {
  /** Move to the target over 250 ms (at once with reduced motion). */
  moveTo: (target: MapFrame) => void;
  /** Is a move in progress? */
  moving: () => boolean;
  /** Stop a move in progress, leaving the frame where it is. */
  stop: () => void;
}

export function useMapFrame(frameRef: { current: MapFrame | null }, onChange: () => void): MapFrameMover {
  const rafRef = useRef(0);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;

  const stop = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
  };

  useEffect(() => stop, []);

  const moveTo = (target: MapFrame) => {
    stop();
    const from = frameRef.current;
    if (!from) return;
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || from.w !== target.w || from.h !== target.h) {
      frameRef.current = target;
      changeRef.current();
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 250);
      if (t >= 1) {
        frameRef.current = target;
        rafRef.current = 0;
        changeRef.current();
        return;
      }
      const e = t * t * (3 - 2 * t);
      frameRef.current = {
        ...target,
        scale: from.scale + (target.scale - from.scale) * e,
        cx: from.cx + (target.cx - from.cx) * e,
        cy: from.cy + (target.cy - from.cy) * e,
      };
      changeRef.current();
      rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
  };

  return { moveTo, moving: () => rafRef.current !== 0, stop };
}

/** Pixels of the canvas covered by buttons, panels and labels that lie over it. */
export function measureInsets(canvas: HTMLCanvasElement): Insets {
  const box = canvas.getBoundingClientRect();
  const root = canvas.closest('.gp-app') ?? canvas.parentElement;
  let top = 0;
  let right = 0;
  let bottom = 0;
  let left = 0;
  if (root) {
    const over = root.querySelectorAll(
      '.gp-paused-banner, .gp-attribution, .phone-map-tools, .gp-lesson-card, .gp-left, .gp-right, .phone-tabs, .phone-call, .phone-bar',
    );
    for (const el of over) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (r.right <= box.left || r.left >= box.right || r.bottom <= box.top || r.top >= box.bottom) continue;
      const horizontal = r.width >= box.width * 0.5;
      const vertical = r.height >= box.height * 0.5;
      if (horizontal) {
        if (r.top <= box.top + 1) top = Math.max(top, r.bottom - box.top);
        else if (r.bottom >= box.bottom - 1) bottom = Math.max(bottom, box.bottom - r.top);
      } else if (vertical) {
        if (r.left <= box.left + 1) left = Math.max(left, r.right - box.left);
        else if (r.right >= box.right - 1) right = Math.max(right, box.right - r.left);
      } else if (r.top <= box.top + 1) {
        top = Math.max(top, r.bottom - box.top);
      } else if (r.bottom >= box.bottom - 1) {
        bottom = Math.max(bottom, box.bottom - r.top);
      } else if (r.left <= box.left + 1) {
        left = Math.max(left, r.right - box.left);
      } else if (r.right >= box.right - 1) {
        right = Math.max(right, box.right - r.left);
      }
    }
  }
  return {
    top: Math.round(top),
    right: Math.round(right),
    bottom: Math.round(bottom),
    left: Math.round(left),
  };
}
