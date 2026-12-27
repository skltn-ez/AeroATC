import { describe, expect, it } from 'vitest';
import { phoneShape } from '../src/ui/phone';

const at = (w: number, h: number, visualH = h, visualTop = 0, zoom = 1) =>
  phoneShape({ w, h, visualH, visualTop, zoom });

describe('phone shape', () => {
  it('knows upright from sideways', () => {
    expect(at(412, 839).wide).toBe(false);
    expect(at(863, 360).wide).toBe(true);
    expect(at(650, 900).wide).toBe(false);
  });
  it('the keyboard makes the page shorter but does not turn the layout', () => {
    expect(at(412, 839, 500)).toEqual({ wide: false, kb: true, height: 500, top: 0 });
    expect(at(412, 380, 380).wide).toBe(false);
  });
  it('follows the browser when it scrolls the page up for the keyboard', () => {
    expect(at(390, 844, 480, 40)).toMatchObject({ kb: true, height: 480, top: 40 });
  });
  it('an address bar or a zoomed page is not a keyboard', () => {
    expect(at(412, 839, 783)).toMatchObject({ kb: false, height: 839, top: 0 });
    expect(at(412, 839, 420, 100, 2)).toMatchObject({ kb: false, height: 839, top: 0 });
  });
});
