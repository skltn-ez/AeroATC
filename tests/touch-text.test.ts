import { describe, expect, it } from 'vitest';
import { PHRASE_TASKS } from '../src/game/drills';
import { GROUND_LESSONS } from '../src/game/groundLessons';
import { LESSONS } from '../src/game/tutorials';
import { SCENARIOS } from '../src/game/scenarios';
import { howToSend, voiceBox } from '../src/ui/menuModel';
import { touchText } from '../src/ui/touchText';

const hasKeyboardWords = (text: string) =>
  /\b(click|Click|press|Press|space|Space|enter|Enter)\b/.test(text) || text.includes('<kbd>');

describe('touch wording', () => {
  it('leaves computer text exactly unchanged', () => {
    const desktop = [
      'Click an aircraft to select it, drag to pan, scroll or use plus and minus to zoom, arrow keys to pan.',
      'Talk to pilots by voice (hold Space) or type.',
      'Hold Space and say it, or press Enter and type it. Then watch the aircraft.',
      'Press Enter and type it, then Enter again to send. Then watch the aircraft.',
      'Voice is ready. Hold Space to talk.',
      'Talk to pilots with your own voice. The speech model is up to 206 MB, downloaded once. Your voice never leaves this device.',
      'Drag to reorder, or focus a strip and press Alt+Up / Alt+Down',
      'Download the model on first use (41 to 206 MB, depending on the model and your browser), then works offline.',
      'Click, then press the key you want.',
      'Click an aircraft or a strip to see example phrases.',
      'Click an aircraft or a strip to give it an instruction.',
      'Click an aircraft on the map to give way to',
      'Click taxiways, then a stand or a holding point.',
      'Click a letter to hear it.',
      'Capitals mark the stressed syllable. Click a letter to hear it.',
      'click the mic to enable voice · press Enter to type',
      'hold Space to talk · press Enter to type',
      'hold Space to talk · type below',
      'by voice or clicks',
      'Simulation speed 2 times. Click to change.',
      'Hold to talk',
    ];
    for (const text of desktop) expect(touchText(text, false)).toBe(text);
  });

  it('uses tap words on touch screens', () => {
    expect(touchText('hold Space to talk', true)).toBe('hold the microphone button to talk');
    expect(touchText('press Enter to type', true)).toBe('tap the box to type');
    expect(touchText(howToSend('ready'), true)).toBe(
      'Hold the microphone button and say it, or tap the box and type it. Then watch the aircraft.',
    );
    expect(touchText(howToSend('off'), true)).toBe(
      'Tap the box and type it, then tap Send. Then watch the aircraft.',
    );
    expect(touchText('Voice is ready. Hold Space to talk.', true)).toBe(
      'Voice is ready. Hold the microphone button to talk.',
    );
    expect(
      touchText(
        voiceBox({ status: 'off', progress: 0, partial: '' }, { voice: false, asr: 'whisper-base' }).text,
        true,
      ),
    ).toBe(
      'Talk to pilots with your own voice. The speech model is up to 206 MB, downloaded once. Your voice never leaves this device.',
    );
    expect(touchText('Send it (Enter), then watch the aircraft.', true)).toBe(
      'Tap Send, then watch the aircraft.',
    );
    expect(touchText('Type a transmission and press Enter to send.', true)).toBe(
      'Type a transmission and tap Send.',
    );
    expect(touchText('Click a letter to hear it.', true)).toBe('Tap a letter to hear it.');
    expect(touchText('Ready: press Send, or Enter.', true)).toBe('Ready: tap Send.');
    expect(touchText('Next: click a holding point (red line). For runway 02, use L.', true)).toBe(
      'Next: tap a holding point (red line). For runway 02, use L.',
    );
    expect(touchText('Next: click stand D2.', true)).toBe('Next: tap stand D2.');
    expect(touchText('Next: click a stand.', true)).toBe('Next: tap a stand.');
    expect(touchText('Click an aircraft or a strip to give it an instruction.', true)).toBe(
      'Tap an aircraft or a strip to give it an instruction.',
    );
    expect(touchText('Click the mic to enable voice', true)).toBe('Tap the mic to enable voice');
    expect(touchText('click the mic to enable voice · press Enter to type', true)).toBe(
      'tap the mic to enable voice · tap the box to type',
    );
    expect(touchText('Drag to reorder, or focus a strip and press Alt+Up / Alt+Down', true)).toBe(
      'Drag to reorder.',
    );
    expect(touchText('... (key C)', true)).toBe('...');
    expect(touchText('... (key H)', true)).toBe('...');
    expect(touchText('scroll or use plus and minus to zoom', true)).toBe(
      'pinch or use plus and minus to zoom',
    );
    expect(touchText('wheel to zoom', true)).toBe('pinch to zoom');
    expect(touchText('by voice or clicks', true)).toBe('by voice or taps');
    expect(touchText('Press 2 for the Centre cab', true)).toBe('Tap 2 for the Centre cab');
    expect(touchText('Select HIM505 and press Tow back to make room.', true)).toBe(
      'Select HIM505 and tap Tow back to make room.',
    );
    expect(touchText('(hold B for the binoculars)', true)).toBe('(use the Binoculars button)');
    expect(
      touchText(
        'Click an aircraft to select it, drag to pan, scroll or use plus and minus to zoom, arrow keys to pan.',
        true,
      ),
    ).toBe(
      'Tap an aircraft to select it, drag to pan, pinch or use plus and minus to zoom, arrow keys to pan.',
    );
  });

  it('has no keyboard or click instructions in touch lesson texts', () => {
    // the tower is for computers
    const tower = new Set(SCENARIOS.filter((s) => s.view === 'tower').map((s) => s.lesson));
    for (const [id, lesson] of Object.entries(LESSONS)) {
      if (tower.has(id)) continue;
      for (const step of lesson.steps) {
        const text = touchText(step.text, true);
        expect(hasKeyboardWords(text), step.text).toBe(false);
      }
    }
    for (const lesson of GROUND_LESSONS) {
      for (const step of lesson.steps) {
        const text = touchText(step.text, true);
        expect(hasKeyboardWords(text), step.text).toBe(false);
      }
    }
  });

  it('keeps phrase practice tasks free of keyboard words on touch', () => {
    for (const task of PHRASE_TASKS) {
      const prompt = touchText(task.prompt, true);
      expect(hasKeyboardWords(prompt), task.prompt).toBe(false);
    }
  });
});
