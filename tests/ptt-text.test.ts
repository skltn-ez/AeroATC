import { expect, test } from 'vitest';
import { howToSend } from '../src/ui/menuModel';
import { keyName, pttText } from '../src/ui/pttText';

test('a key is named as on the keyboard', () => {
  expect(['Space', 'KeyB', 'Digit1', 'ControlLeft', 'ShiftRight', 'ArrowLeft', 'F8'].map(keyName)).toEqual([
    'Space',
    'B',
    '1',
    'Left Ctrl',
    'Right Shift',
    'Arrow Left',
    'F8',
  ]);
});

test('hints name the push-to-talk key the player chose', () => {
  expect(pttText('Voice is ready. Hold Space to talk.', 'KeyB')).toBe('Voice is ready. Hold B to talk.');
  expect(pttText('hold Space to talk · press Enter to type', 'ControlLeft')).toBe(
    'hold Left Ctrl to talk · press Enter to type',
  );
  expect(pttText(howToSend('ready'), 'KeyV')).toContain('Hold V and say it');
  expect(pttText(howToSend('ready'), 'Space')).toBe(howToSend('ready'));
});
