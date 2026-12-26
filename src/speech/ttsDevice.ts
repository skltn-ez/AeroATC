/** Pure decisions for the TTS worker: how many wasm threads, and is the GPU fast enough. */

export const GPU_MAX_MS = 900;

/** Threads need cross-origin isolation; two cores stay free for the game and the voices. */
export function wasmThreads(isolated: boolean, cores: number): number {
  if (!isolated) return 1;
  return Math.min(4, Math.max(1, cores - 2));
}

/** A WebGPU readback is kept only if it finished quickly and produced audible, sane audio. */
export function keepGpu(ms: number, samples: Float32Array): boolean {
  if (ms > GPU_MAX_MS || samples.length === 0) return false;
  let peak = 0;
  for (const v of samples) {
    if (!Number.isFinite(v)) return false;
    peak = Math.max(peak, Math.abs(v));
  }
  return peak > 0.01;
}
