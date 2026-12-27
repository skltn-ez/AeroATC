/// <reference lib="webworker" />
// Whisper speech recognition via transformers.js. Audio never leaves this worker.
import {
  env,
  pipeline,
  Tensor,
  InterruptableStoppingCriteria,
  type AutomaticSpeechRecognitionPipeline,
} from '@huggingface/transformers';
import { checkDraft } from './draft';
import { patchEncoder, windowSeconds } from './encoderWindow';
import { WHISPER } from './models';
import { isPromptEcho } from './prompt';
import { wasmThreads } from './ttsDevice';

export type AsrRequest =
  | { type: 'load'; vendor: string; model: keyof typeof WHISPER }
  | {
      type: 'transcribe';
      id: number;
      rec: number;
      audio: Float32Array;
      final: boolean;
      prompt: string;
    };
export type AsrResponse =
  | { type: 'progress'; progress: number }
  | { type: 'ready'; model: keyof typeof WHISPER; ms: number }
  | { type: 'result'; id: number; text: string; final: boolean }
  | { type: 'error'; id?: number; message: string; fatal: boolean };

const post = (m: AsrResponse) => (self as DedicatedWorkerGlobalScope).postMessage(m);
let asr: AutomaticSpeechRecognitionPipeline | null = null;
let busy = false;
let encoderPatched = false;
let finalWaiting = false;
let prefix: { prompt: string; ids: number[] } | null = null;
let draft: { rec: number; audioLength: number; prompt: string; tokens: number[] } | null = null;
let progress: ((p: { status: string; file?: string; loaded?: number; total?: number }) => void) | null = null;
const partialCriteria = new InterruptableStoppingCriteria();

type CacheApi = {
  match(key: string): Promise<Response | undefined>;
  put(key: string, response: Response): Promise<void>;
};

const fileName = (url: string) => {
  const at = url.lastIndexOf('/onnx/');
  return at >= 0 ? url.slice(at + 1) : url.slice(url.lastIndexOf('/') + 1);
};

/** Downloads a model file the way transformers.js would, with the same progress events. */
async function download(url: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const total = Number(res.headers.get('content-length') ?? 0);
    if (!res.body) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      progress?.({
        status: 'progress',
        file: fileName(url),
        loaded: bytes.length,
        total: total || bytes.length,
      });
      return bytes;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      progress?.({ status: 'progress', file: fileName(url), loaded, total });
    }
    const bytes = new Uint8Array(loaded);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    return bytes;
  } catch {
    return null;
  }
}

/**
 * Wraps the browser cache. The original file is always stored; the encoder is patched on the way out.
 * A miss for the encoder is downloaded here so the first visit is patched too.
 */
function useCache(cache: CacheApi) {
  const patched = new Map<string, Response>();
  const store = async (key: string, bytes: Uint8Array) => {
    try {
      const response = new Response(new Uint8Array(bytes), {
        headers: { 'content-length': String(bytes.byteLength) },
      });
      await cache.put(key, response);
    } catch {
      // A full or broken cache must not stop the model from loading.
    }
  };
  env.useCustomCache = true;
  env.customCache = {
    match: async (key: string): Promise<Response | undefined> => {
      try {
        if (!key.includes('/encoder_model')) return await cache.match(key);
        const memo = patched.get(key);
        if (memo) return memo.clone();
        let original: Uint8Array;
        const hit = await cache.match(key);
        if (hit) original = new Uint8Array(await hit.arrayBuffer());
        else {
          if (!/^https?:/.test(key)) return undefined;
          const bytes = await download(key);
          if (!bytes) return undefined;
          original = bytes;
          await store(key, bytes);
        }
        const bytes = patchEncoder(original);
        if (!bytes) {
          return new Response(new Uint8Array(original), {
            headers: { 'content-length': String(original.byteLength) },
          });
        }
        encoderPatched = true;
        const response = new Response(new Uint8Array(bytes), {
          headers: { 'content-length': String(bytes.byteLength) },
        });
        patched.set(key, response);
        return response.clone();
      } catch {
        return undefined;
      }
    },
    put: (key: string, response: Response) => cache.put(key, response),
  };
}

async function openCache(): Promise<CacheApi | null> {
  if (typeof caches === 'undefined') return null;
  try {
    return await caches.open(env.cacheKey);
  } catch {
    return null;
  }
}

function promptPrefix(p: AutomaticSpeechRecognitionPipeline, text: string): number[] {
  if (prefix?.prompt !== text) {
    const tok = (t: string) => p.tokenizer.encode(t, { add_special_tokens: false });
    const prev = text ? [...tok('<|startofprev|>'), ...tok(' ' + text)] : [];
    prefix = {
      prompt: text,
      ids: [...prev, ...tok('<|startoftranscript|>'), ...tok('<|notimestamps|>')],
    };
  }
  return prefix.ids;
}

/** Mel features for a window of the audio; the encoder is cut to that many seconds when patched. */
async function features(p: AutomaticSpeechRecognitionPipeline, audio: Float32Array) {
  const extractor = p.processor.feature_extractor as unknown as { config: { n_samples: number } };
  const old = extractor.config.n_samples;
  extractor.config.n_samples = (encoderPatched ? windowSeconds(audio.length) : 30) * 16000;
  try {
    return (await p.processor(audio)) as { input_features: Tensor };
  } finally {
    extractor.config.n_samples = old;
  }
}

const config = (p: AutomaticSpeechRecognitionPipeline) =>
  p.model.config as unknown as { eos_token_id?: number | number[]; vocab_size?: number };

const eosToken = (p: AutomaticSpeechRecognitionPipeline): number => {
  const raw = p.model.generation_config?.eos_token_id ?? config(p).eos_token_id;
  return Number(Array.isArray(raw) ? raw[0] : raw);
};

const vocabSize = (p: AutomaticSpeechRecognitionPipeline): number => Number(config(p).vocab_size);

async function logitsData(tensor: Tensor): Promise<Float32Array> {
  try {
    const data = tensor.data;
    return data instanceof Float32Array ? data : Float32Array.from(data as ArrayLike<number>);
  } catch {
    const ort = (tensor as unknown as { ort_tensor: { getData(): Promise<ArrayLike<number>> } }).ort_tensor;
    return Float32Array.from(await ort.getData());
  }
}

interface RunOptions {
  draft?: number[];
  criteria?: InterruptableStoppingCriteria;
  maxNewTokens?: number;
}

interface RunResult {
  text: string;
  tokens: number[];
}

/** One draft pass over prefix + draft; returns the greedy tokens known so far. */
async function checkWithDraft(
  p: AutomaticSpeechRecognitionPipeline,
  input_features: Tensor,
  ids: number[],
  tokens: number[],
): Promise<{ tokens: number[]; done: boolean }> {
  const seq = [...ids, ...tokens];
  const decoder_input_ids = new Tensor('int64', BigInt64Array.from(seq.map(BigInt)), [1, seq.length]);
  try {
    const out = (await p.model.forward({ input_features, decoder_input_ids })) as Record<string, unknown>;
    try {
      const logits = out.logits as Tensor;
      const data = await logitsData(logits);
      return checkDraft(data, logits.dims[2] ?? vocabSize(p), ids.length, tokens, eosToken(p));
    } finally {
      for (const value of Object.values(out)) {
        if (value && typeof (value as Tensor).dispose === 'function') (value as Tensor).dispose();
      }
    }
  } finally {
    decoder_input_ids.dispose();
  }
}

async function generate(
  p: AutomaticSpeechRecognitionPipeline,
  input_features: Tensor,
  ids: number[],
  opts: RunOptions,
): Promise<number[]> {
  const seq = (await p.model.generate({
    inputs: input_features,
    decoder_input_ids: ids,
    max_new_tokens: opts.maxNewTokens,
    ...(opts.criteria ? { stopping_criteria: opts.criteria } : {}),
  })) as Tensor;
  return seq.tolist()[0]!.map(Number);
}

function decode(p: AutomaticSpeechRecognitionPipeline, tokens: number[], prompt: string): string {
  const text = p.tokenizer.decode(tokens, { skip_special_tokens: true });
  return isPromptEcho(text, prompt) ? '' : text;
}

/** Transcribe with the prompt as previous speech; the prompt prefix is encoded once per prompt. */
async function transcribe(audio: Float32Array, prompt: string, opts: RunOptions = {}): Promise<RunResult> {
  const p = asr!;
  const ids = promptPrefix(p, prompt);
  const { input_features } = await features(p, audio);
  // Speech gives about 4 tokens a second: a limit by length cuts Whisper's endless repeats short.
  const maxNewTokens = opts.maxNewTokens ?? Math.min(96, 16 + Math.ceil(audio.length / 2000));
  try {
    let tokens: number[] = [];
    if (opts.draft && opts.draft.length >= 3) {
      try {
        const checked = await checkWithDraft(p, input_features, ids, opts.draft);
        tokens = checked.tokens;
        if (checked.done) return { text: decode(p, tokens, prompt), tokens };
      } catch {
        tokens = [];
      }
    }
    const out = await generate(p, input_features, [...ids, ...tokens], { ...opts, maxNewTokens });
    tokens = out.slice(ids.length);
    return { text: decode(p, tokens, prompt), tokens };
  } finally {
    input_features.dispose();
  }
}

interface Session {
  outputNames: readonly string[];
  run(feeds: unknown, fetches?: readonly string[]): Promise<unknown>;
}

/**
 * These ONNX files also output every attention table, and transformers.js fetches all outputs: megabytes copied off
 * the graphics card at each step that nobody reads. Asking for the others only took a transcription from 1.7 to 0.4 s.
 */
function skipAttentions(p: AutomaticSpeechRecognitionPipeline) {
  for (const session of Object.values(p.model.sessions as unknown as Record<string, Session>)) {
    const wanted = session.outputNames.filter((name) => !name.includes('attentions'));
    const run = session.run.bind(session);
    session.run = (feeds) => run(feeds, wanted);
  }
}

const WARMUP_PROMPT =
  'Approach. KLM 1234, identified. Speedbird 432, turn left heading 210. Transavia 6KL, descend ' +
  'altitude 3000, QNH 1013. Easy 123, climb flight level 100. Lufthansa 456, reduce speed 220 knots. ' +
  'Ryanair 789, resume normal speed. Orange 101, proceed direct ALPHA. Delta 202, hold at ALPHA as ' +
  'published. Emirates 303, cleared ILS approach runway 27. Air France 404, contact Tower 119.100. ' +
  'KLM 555, go around. United 606, turn right heading 090. Scandinavian 707, descend altitude 4000, ' +
  'QNH 1013.';

async function warmup(): Promise<number> {
  const audio = new Float32Array(3 * 16000);
  await transcribe(audio, WARMUP_PROMPT);
  await transcribe(audio, WARMUP_PROMPT);
  const t0 = performance.now();
  await transcribe(audio, WARMUP_PROMPT, { maxNewTokens: 12 });
  return performance.now() - t0;
}

async function load(vendor: string, model: keyof typeof WHISPER) {
  env.allowLocalModels = false;
  const wasm = env.backends.onnx.wasm;
  if (wasm) {
    wasm.wasmPaths = {
      wasm: `${vendor}ort-wasm-simd-threaded.asyncify.wasm`,
      mjs: `${vendor}ort-wasm-simd-threaded.asyncify.mjs`,
    };
    // Threads need cross-origin isolation; on the GPU they gain nothing, and in Electron this runtime hung with them.
    wasm.numThreads =
      WHISPER[model].device === 'webgpu'
        ? 1
        : wasmThreads(self.crossOriginIsolated, navigator.hardwareConcurrency);
  }
  const spec = WHISPER[model];
  const files = new Map<string, [number, number]>();
  progress = (p) => {
    if (p.status !== 'progress' || !p.file || !p.total) return;
    files.set(p.file, [p.loaded ?? 0, p.total]);
    let loaded = 0;
    let total = 0;
    for (const [l, t] of files.values()) {
      loaded += l;
      total += t;
    }
    post({ type: 'progress', progress: total ? loaded / total : 0 });
  };

  const create = async (patch: boolean) => {
    encoderPatched = false;
    prefix = null;
    draft = null;
    env.useCustomCache = false;
    env.customCache = null;
    if (patch) {
      const cache = await openCache();
      if (cache) useCache(cache);
    }
    if (asr) await asr.dispose();
    asr = (await pipeline('automatic-speech-recognition', spec.repo, {
      device: spec.device,
      dtype: spec.dtype,
      progress_callback: progress,
    } as Parameters<typeof pipeline>[2])) as AutomaticSpeechRecognitionPipeline;
    skipAttentions(asr);
  };

  await create(true);
  try {
    return await warmup();
  } catch (err) {
    if (!encoderPatched) throw err;
    await create(false);
    return await warmup();
  }
}

self.onmessage = async (e: MessageEvent<AsrRequest>) => {
  const msg = e.data;
  if (msg.type === 'load') {
    try {
      const ms = await load(msg.vendor, msg.model);
      post({ type: 'ready', model: msg.model, ms });
    } catch (err) {
      post({ type: 'error', message: String((err as Error)?.message ?? err), fatal: true });
    }
    return;
  }
  // Live partials are best-effort: skip them while a transcription is running.
  if (!msg.final) {
    if (busy || finalWaiting) return;
    busy = true;
    partialCriteria.reset();
    try {
      const r = await transcribe(msg.audio, msg.prompt, { criteria: partialCriteria });
      const eos = eosToken(asr!);
      const tokens = r.tokens.filter((t) => t !== eos);
      // an interrupted partial may know fewer words than the one before it
      if (draft?.rec !== msg.rec || draft.prompt !== msg.prompt || tokens.length >= draft.tokens.length)
        draft = { rec: msg.rec, audioLength: msg.audio.length, prompt: msg.prompt, tokens };
      post({ type: 'result', id: msg.id, text: r.text.trim(), final: false });
    } catch (err) {
      post({ type: 'error', id: msg.id, message: String((err as Error)?.message ?? err), fatal: false });
    } finally {
      busy = false;
    }
    return;
  }
  if (busy) {
    finalWaiting = true;
    partialCriteria.interrupt();
    while (busy) await new Promise((r) => setTimeout(r, 10));
    finalWaiting = false;
  }
  busy = true;
  try {
    const usable =
      draft && draft.rec === msg.rec && draft.prompt === msg.prompt && draft.audioLength <= msg.audio.length
        ? draft
        : null;
    const r = await transcribe(msg.audio, msg.prompt, { draft: usable?.tokens });
    draft = null;
    post({ type: 'result', id: msg.id, text: r.text.trim(), final: true });
  } catch (err) {
    post({ type: 'error', id: msg.id, message: String((err as Error)?.message ?? err), fatal: false });
  } finally {
    busy = false;
  }
};
