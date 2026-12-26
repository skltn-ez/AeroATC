/// <reference lib="webworker" />
// Piper (VITS) text-to-speech: espeak-ng phonemizer (WASM) + ONNX Runtime Web.
import createPiperPhonemize from '@diffusionstudio/piper-wasm/build/piper_phonemize.js';
import * as ort from 'onnxruntime-web/webgpu';
import { keepGpu, wasmThreads } from './ttsDevice';

export type TtsRequest =
  | { type: 'load'; vendor: string; model: string; gpu: boolean }
  | { type: 'synth'; id: number; text: string; speaker: number; speed: number };
export type TtsResponse =
  | { type: 'progress'; progress: number }
  | { type: 'ready' }
  | { type: 'audio'; id: number; pcm: Float32Array; sampleRate: number }
  | { type: 'error'; id?: number; message: string };

interface PiperConfig {
  audio: { sample_rate: number };
  espeak: { voice: string };
  inference: { noise_scale: number; length_scale: number; noise_w: number };
  num_speakers: number;
  phoneme_id_map: Record<string, number[]>;
}

interface GpuLike {
  requestAdapter(): Promise<{
    info?: { isFallbackAdapter?: boolean };
    isFallbackAdapter?: boolean;
  } | null>;
}

let session: ort.InferenceSession;
/** Set only while the session runs on the GPU, so a failure can fall back to wasm once. */
let gpu: ort.InferenceSession | undefined;
let modelUrl: string;
let config: PiperConfig;
let phonemizeWasm: ArrayBuffer;
let phonemizeData: ArrayBuffer;
const post = (m: TtsResponse, transfer: Transferable[] = []) =>
  (self as DedicatedWorkerGlobalScope).postMessage(m, transfer);

/** Fetch through the Cache API so the model is downloaded once. */
async function cached(url: string, onProgress?: (p: number) => void): Promise<ArrayBuffer> {
  const cache = await caches.open('vectors-models').catch(() => null);
  const hit = await cache?.match(url);
  if (hit) return hit.arrayBuffer();
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}): ${url}`);
  const total = +(res.headers.get('content-length') ?? 0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    if (total) onProgress?.(loaded / total);
  }
  const buf = new Uint8Array(loaded);
  let o = 0;
  for (const c of chunks) {
    buf.set(c, o);
    o += c.length;
  }
  await cache
    ?.put(url, new Response(buf, { headers: { 'content-type': 'application/octet-stream' } }))
    .catch(() => {});
  return buf.buffer;
}

/** A typical long readback; the third run is timed to decide whether the GPU is worth keeping. */
const WARM_UP =
  'Left heading two one zero, descend altitude two tousand, reduce speed one ait zero knots, K L M one two tree fower.';

/** A GPU is only used when the adapter is real hardware, never a software fallback. */
async function hasGpu(): Promise<boolean> {
  try {
    const gpuApi = (navigator as unknown as { gpu?: GpuLike }).gpu;
    const adapter = await gpuApi?.requestAdapter();
    if (!adapter) return false;
    return !(adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter);
  } catch {
    return false;
  }
}

async function wasmSession(onnx: ArrayBuffer): Promise<ort.InferenceSession> {
  return ort.InferenceSession.create(onnx, { executionProviders: ['wasm'] });
}

/** Build the GPU session and prove it is fast on a real sentence; null means stick to wasm. */
async function gpuSession(onnx: ArrayBuffer): Promise<ort.InferenceSession | undefined> {
  let s: ort.InferenceSession | undefined;
  try {
    s = await ort.InferenceSession.create(onnx, { executionProviders: ['webgpu', 'wasm'] });
    await runRaw(await feedsFor(WARM_UP, 0, 1), s);
    await runRaw(await feedsFor(WARM_UP, 0, 1), s);
    const start = performance.now();
    const raw = await runRaw(await feedsFor(WARM_UP, 0, 1), s);
    const ms = performance.now() - start;
    if (keepGpu(ms, raw)) return s;
  } catch {
    /* the GPU is missing or broken: use wasm */
  }
  try {
    await s?.release();
  } catch {
    /* already gone */
  }
  return undefined;
}

async function load(vendor: string, model: string, tryGpu: boolean) {
  ort.env.wasm.wasmPaths = {
    wasm: `${vendor}ort-wasm-simd-threaded.asyncify.wasm`,
    mjs: `${vendor}ort-wasm-simd-threaded.asyncify.mjs`,
  };
  const useGpu = tryGpu && (await hasGpu());
  // Threads need cross-origin isolation (public/coi.js); 4 take about 40 % of the time of one. On the GPU they
  // gain nothing, and in Electron (Chrome 156) this runtime never started with them.
  ort.env.wasm.numThreads = useGpu ? 1 : wasmThreads(self.crossOriginIsolated, navigator.hardwareConcurrency);
  const [cfg, wasm, data, onnx] = await Promise.all([
    cached(`${model}.json`),
    fetch(`${vendor}piper_phonemize.wasm`).then((r) => r.arrayBuffer()),
    fetch(`${vendor}piper_phonemize.data`).then((r) => r.arrayBuffer()),
    cached(model, (p) => post({ type: 'progress', progress: p })),
  ]);
  modelUrl = model;
  config = JSON.parse(new TextDecoder().decode(cfg)) as PiperConfig;
  phonemizeWasm = wasm;
  phonemizeData = data;
  gpu = useGpu ? await gpuSession(onnx) : undefined;
  session = gpu ?? (await wasmSession(onnx));
}

/** Text → Piper phoneme ids, by running the phonemizer's CLI main() once. */
function phonemize(text: string): Promise<number[]> {
  return new Promise((resolve, reject) => {
    createPiperPhonemize({
      print: (line) => {
        try {
          resolve((JSON.parse(line) as { phoneme_ids: number[] }).phoneme_ids);
        } catch {
          /* not the JSON line */
        }
      },
      printErr: () => {},
      wasmBinary: phonemizeWasm,
      getPreloadedPackage: () => phonemizeData,
    })
      .then((m) =>
        m.callMain([
          '-l',
          config.espeak.voice,
          '--input',
          JSON.stringify([{ text }]),
          '--espeak_data',
          '/espeak-ng-data',
        ]),
      )
      .catch(reject);
  });
}

/**
 * The VCTK voices swallow the aɪ and aʊ diphthongs: Whisper heard "right" as "rit" in 8 of 8 voices, "five" as
 * "fifth", "goodbye" as "could be". The vowel æ followed by the glide j or w was heard right in 8 of 8.
 * Ids come padded (a, 0, ɪ), so the glide sits two places on.
 */
function glides(ids: number[]): number[] {
  const id = (p: string) => config.phoneme_id_map[p]![0]!;
  const [a, ae, ah, i, j, u, w] = ['a', 'æ', 'ɑ', 'ɪ', 'j', 'ʊ', 'w'].map(id);
  const edge = new Set(['^', '$', ' ', ',', '.', '?', '!', ';', ':'].map(id));
  const stress = new Set(['ˈ', 'ˌ'].map(id));
  for (let k = 0; k + 2 < ids.length; k++) {
    if (ids[k] !== a || (ids[k + 2] !== i && ids[k + 2] !== u)) continue;
    const before = stress.has(ids[k - 2]!) ? ids[k - 4] : ids[k - 2];
    const alone = edge.has(before!) && (ids[k + 4] === undefined || edge.has(ids[k + 4]!));
    // æj on its own is the letter A: the letter I ("I L S") and the word "I" were heard as "A"; ɑɪ is heard as I
    if (alone && ids[k + 2] === i) {
      ids[k] = ah!;
      continue;
    }
    ids[k] = ae!;
    ids[k + 2] = ids[k + 2] === i ? j! : w!;
  }
  return ids;
}

/** Text → model inputs. */
async function feedsFor(text: string, speaker: number, speed: number): Promise<Record<string, ort.Tensor>> {
  // espeak says "kwi-BECK"; ICAO Annex 10 is "keh-BECK". "Tower" is phonemized right (taʊə), but the voice model
  // squeezes it into "tour" (Whisper heard "tour" in 6 of 8 pilot voices); "Tahwer" was heard as "tower" in 8 of 8.
  // espeak reads the ph in Schiphol as f ("Skiffle", 8 of 8); English-speaking pilots say "SKIP-hol".
  // "I L S" mid-sentence was heard as "ALS" in 7 of 8 voices; "Eye Ell Ess" as "ILS" in 8 of 8.
  const ids = glides(
    await phonemize(
      text
        .replace(/\bQuebec\b/gi, 'Kebeck')
        .replace(/\bTower\b/gi, 'Tahwer')
        .replace(/\bSchiphol\b/gi, 'Skip-hol')
        .replace(/\bI L S\b/g, 'Eye Ell Ess'),
    ),
  );
  const feeds: Record<string, ort.Tensor> = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)])),
    scales: new ort.Tensor(
      'float32',
      Float32Array.from([config.inference.noise_scale, speed, config.inference.noise_w]),
    ),
  };
  if (config.num_speakers > 1) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([BigInt(speaker)]));
  return feeds;
}

/** One model run, raw samples as they come (a GPU tensor has to be read back and then freed). */
async function runRaw(feeds: Record<string, ort.Tensor>, s = session): Promise<Float32Array> {
  const out = await s.run(feeds);
  const t = out.output!;
  try {
    const data = await t.getData();
    return data as Float32Array;
  } finally {
    t.dispose();
  }
}

/** Piper output peaks around 0.15–0.3 and varies by speaker: normalise so every pilot is equally loud. */
function normalise(pcm: Float32Array): Float32Array {
  let peak = 0;
  for (const v of pcm) peak = Math.max(peak, Math.abs(v));
  if (peak > 0.01) {
    const gain = 0.9 / peak;
    for (let i = 0; i < pcm.length; i++) pcm[i]! *= gain;
  }
  return pcm;
}

/** The GPU reset or died: drop it for good and build a wasm session for the retry. */
async function dropGpu() {
  const old = gpu;
  gpu = undefined;
  try {
    await old?.release();
  } catch {
    /* already gone */
  }
  session = await wasmSession(await cached(modelUrl));
}

async function synth(text: string, speaker: number, speed: number): Promise<Float32Array> {
  if (gpu) {
    try {
      return normalise(await runRaw(await feedsFor(text, speaker, speed)));
    } catch {
      await dropGpu();
    }
  }
  return normalise(await runRaw(await feedsFor(text, speaker, speed)));
}

// One request at a time, in order.
let chain: Promise<unknown> = Promise.resolve();
self.onmessage = (e: MessageEvent<TtsRequest>) => {
  const msg = e.data;
  chain = chain.then(async () => {
    try {
      if (msg.type === 'load') {
        await load(msg.vendor, msg.model, msg.gpu);
        post({ type: 'ready' });
      } else {
        const pcm = await synth(msg.text, msg.speaker, msg.speed);
        post({ type: 'audio', id: msg.id, pcm, sampleRate: config.audio.sample_rate }, [pcm.buffer]);
      }
    } catch (err) {
      post({
        type: 'error',
        id: msg.type === 'synth' ? msg.id : undefined,
        message: String((err as Error)?.message ?? err),
      });
    }
  });
};
