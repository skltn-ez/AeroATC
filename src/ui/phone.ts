/**
 * The phone layout is decided here once. Screens ask `usePhone()`; phone.css goes by the classes that
 * `watchPhone()` keeps on <html>: `phone`, `phone-wide` (sideways), `touch` and `kb` (on-screen keyboard open).
 */
import { useEffect, useState } from 'preact/hooks';

/** Narrow windows, and short ones on a touch screen (a phone held sideways). */
export const PHONE_QUERY = '(max-width: 699.98px), (max-height: 499.98px) and (pointer: coarse)';
const TOUCH_QUERY = '(pointer: coarse)';

const matches = (query: string) => typeof matchMedia === 'function' && matchMedia(query).matches;

/** Fingers are the main way to point: larger targets, and "tap" instead of "click". */
export const isTouch = () => matches(TOUCH_QUERY);
export const isPhoneLayout = () => matches(PHONE_QUERY);
/** A phone whatever the size of the window; decides the speech model. */
export const isPhoneDevice = () => isTouch() && Math.min(screen.width, screen.height) < 600;

/** What the page's size says. The keyboard shrinks only the visual viewport, so it never turns the layout. */
export function phoneShape(v: { w: number; h: number; visualH: number; visualTop: number; zoom: number }) {
  // zoomed in by the browser: the visual viewport says nothing about the keyboard
  const zoomed = Math.abs(v.zoom - 1) > 0.01;
  const kb = !zoomed && v.visualH < v.h - 120;
  return {
    wide: v.w >= 560 && v.w > v.h,
    kb,
    height: kb ? v.visualH : v.h,
    top: kb ? v.visualTop : 0,
  };
}

/** Keep the classes and the --app-h / --app-top sizes on <html> up to date. Returns the way to stop. */
export function watchPhone(): () => void {
  const root = document.documentElement;
  const vv = window.visualViewport;
  const update = () => {
    const s = phoneShape({
      w: innerWidth,
      h: innerHeight,
      visualH: vv?.height ?? innerHeight,
      visualTop: vv?.offsetTop ?? 0,
      zoom: vv?.scale ?? 1,
    });
    const phone = isPhoneLayout();
    root.classList.toggle('phone', phone);
    root.classList.toggle('phone-wide', phone && s.wide);
    root.classList.toggle('touch', isTouch());
    root.classList.toggle('kb', phone && s.kb);
    root.style.setProperty('--app-h', `${s.height}px`);
    root.style.setProperty('--app-top', `${s.top}px`);
  };
  update();
  addEventListener('resize', update);
  vv?.addEventListener('resize', update);
  vv?.addEventListener('scroll', update);
  return () => {
    removeEventListener('resize', update);
    vv?.removeEventListener('resize', update);
    vv?.removeEventListener('scroll', update);
  };
}

/** True while the phone layout applies; follows the window. */
export function usePhone(): boolean {
  const [phone, setPhone] = useState(isPhoneLayout);
  useEffect(() => {
    const query = matchMedia(PHONE_QUERY);
    const update = () => setPhone(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return phone;
}
