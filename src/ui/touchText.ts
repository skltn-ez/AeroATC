/**
 * Wording for touch screens: replaces mouse and keyboard phrases with tap words.
 * On a computer the text is returned unchanged, letter for letter.
 */
import { isTouch } from './phone';

const REPLACEMENTS: [from: string, to: string][] = [
  // whole instructions first
  [
    'Click an aircraft to select it, drag to pan, scroll or use plus and minus to zoom, arrow keys to pan.',
    'Tap an aircraft to select it, drag to pan, pinch or use plus and minus to zoom, arrow keys to pan.',
  ],
  [
    'Hold Space and say it, or press Enter and type it.',
    'Hold the microphone button and say it, or tap the box and type it.',
  ],
  ['Press Enter and type it, then Enter again to send.', 'Tap the box and type it, then tap Send.'],
  ['Hold Space to talk', 'Hold the microphone button to talk'],
  ['Drag to reorder, or focus a strip and press Alt+Up / Alt+Down', 'Drag to reorder.'],
  ['Click, then press the key you want.', 'Tap, then choose the key you want.'],
  [
    'Click an aircraft or a strip to see example phrases.',
    'Tap an aircraft or a strip to see example phrases.',
  ],
  [
    'Click an aircraft or a strip to give it an instruction.',
    'Tap an aircraft or a strip to give it an instruction.',
  ],
  ['Click an aircraft on the map to give way to', 'Tap an aircraft on the map to give way to'],
  ['Click stand, taxiways or hold on the map', 'Tap stand, taxiways or hold on the map'],
  ['Click taxiways, then a stand or a holding point.', 'Tap taxiways, then a stand or a holding point.'],
  ['press Send, or Enter', 'tap Send'],
  ['click a holding point', 'tap a holding point'],
  ['click stand', 'tap stand'],
  ['click a stand', 'tap a stand'],
  ['Click a letter to hear it.', 'Tap a letter to hear it.'],
  ['Click the mic to enable voice', 'Tap the mic to enable voice'],
  ['click the mic to enable voice', 'tap the mic to enable voice'],
  ['by voice or clicks', 'by voice or taps'],
  ['Click to change.', 'Tap to change.'],
  ['Send it (Enter)', 'Tap Send'],
  ['press Enter to send', 'tap Send'],
  ['press Enter to type', 'tap the box to type'],
  ['press Enter and type', 'tap the box and type'],
  ['hold Space to talk', 'hold the microphone button to talk'],
  ['hold Space', 'hold the microphone button'],
  ['Press 2 for the Centre cab', 'Tap 2 for the Centre cab'],
  ['Select HIM505 and press Tow back', 'Select HIM505 and tap Tow back'],
  ['(hold B for the binoculars)', '(use the Binoculars button)'],
  ['scroll or use plus and minus to zoom', 'pinch or use plus and minus to zoom'],
  ['scroll to zoom', 'pinch to zoom'],
  ['wheel to zoom', 'pinch to zoom'],
  ['double-click', 'double-tap'],
  ['Double-click', 'Double-tap'],
  [' (key C)', ''],
  [' (key H)', ''],
];

/** Touch wording for a player-visible string; unchanged when `touch` is false. */
export function touchText(text: string, touch = isTouch()): string {
  if (!touch) return text;
  let out = text;
  for (const [from, to] of REPLACEMENTS) out = out.split(from).join(to);
  return out;
}
