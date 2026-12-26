import { describe, expect, it } from 'vitest';
import { GPU_MAX_MS, keepGpu, wasmThreads } from '../src/speech/ttsDevice';

/** A quiet pilot voice: peak around 0.2, like real Piper output. */
function voice(samples = 4800): Float32Array {
  const pcm = new Float32Array(samples);
  for (let i = 0; i < samples; i++) pcm[i] = 0.2 * Math.sin(i / 8);
  return pcm;
}

describe('wasmThreads', () => {
  it('is one thread without cross-origin isolation, whatever the core count', () => {
    expect(wasmThreads(false, 16)).toBe(1);
  });

  it('leaves the game two cores', () => {
    expect(wasmThreads(true, 12)).toBe(4);
    expect(wasmThreads(true, 4)).toBe(2);
  });

  it('never goes below one thread or above four', () => {
    expect(wasmThreads(true, 1)).toBe(1);
    expect(wasmThreads(true, 2)).toBe(1);
  });
});

describe('keepGpu', () => {
  it('keeps a fast run with audible output', () => {
    expect(keepGpu(150, voice())).toBe(true);
    expect(keepGpu(GPU_MAX_MS, voice())).toBe(true);
  });

  it('drops a run slower than the budget', () => {
    expect(keepGpu(GPU_MAX_MS + 1, voice())).toBe(false);
    expect(keepGpu(2500, voice())).toBe(false);
  });

  it('drops silence, empty output and NaN', () => {
    expect(keepGpu(100, new Float32Array(4800))).toBe(false);
    expect(keepGpu(100, new Float32Array(0))).toBe(false);
    const broken = voice();
    broken[100] = Number.NaN;
    expect(keepGpu(100, broken)).toBe(false);
  });
});
