import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '../src/game/settings';
import { asrFor } from '../src/speech/models';

const settings = (asr: Settings['asr'], asrChosen?: boolean) =>
  ({ ...DEFAULT_SETTINGS, asr, ...(asrChosen === undefined ? {} : { asrChosen }) }) satisfies Settings;

describe('speech model on phones', () => {
  it('uses Whisper tiny on a phone by default', () => {
    expect(asrFor({ asr: 'whisper-base' }, true)).toBe('whisper-tiny');
    expect(asrFor(settings('whisper-base'), true)).toBe('whisper-tiny');
  });

  it('keeps an explicit phone choice', () => {
    expect(asrFor(settings('whisper-base', true), true)).toBe('whisper-base');
    expect(asrFor(settings('whisper-tiny', true), true)).toBe('whisper-tiny');
    expect(asrFor(settings('webspeech', true), true)).toBe('webspeech');
  });

  it('never changes a computer choice', () => {
    expect(asrFor(settings('whisper-base'), false)).toBe('whisper-base');
    expect(asrFor(settings('whisper-base', true), false)).toBe('whisper-base');
    expect(asrFor(settings('whisper-tiny'), false)).toBe('whisper-tiny');
    expect(asrFor(settings('webspeech'), false)).toBe('webspeech');
  });

  it('handles older saved settings without asrChosen', () => {
    const old = { asr: 'whisper-base' as const };
    expect(asrFor(old, true)).toBe('whisper-tiny');
    expect(asrFor(old, false)).toBe('whisper-base');
    expect(asrFor({ asr: 'whisper-base', asrChosen: false }, true)).toBe('whisper-tiny');
  });
});
