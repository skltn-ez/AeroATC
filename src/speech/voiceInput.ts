import { isPhoneDevice } from '../ui/phone';
import type { Settings } from '../game/settings';
import type { AsrRequest, AsrResponse } from './asr.worker';
import { asrFor, vendorBase, WHISPER_NAME, type WhisperModel } from './models';
import { SILENT_RMS, VOICE_OFF, type VoiceState } from './voice';

const RATE = 16000;
/** Whisper invents words for near-silent or very short audio, so those are dropped. */
const MIN_SECONDS = 0.35;
/**
 * Live transcript only if one transcription takes less than this. It costs the final transcript little (the running
 * partial is interrupted) and saves it a lot (its words are only checked, not worked out again), so the graphics
 * card gets a generous limit. On the processor it would take time from the game.
 */
const LIVE_MAX_MS = { gpu: 2500, cpu: 1200 };
/**
 * Partial scheduling: the first after `first` s of speech (on a graphics card about when the airline name is out,
 * for the early highlight), then when the previous result is in, `gapMs` after it was sent, with `fresh` s of new audio.
 */
const PARTIAL = {
  gpu: { first: 0.45, fresh: 0.2, gapMs: 220 },
  cpu: { first: 0.8, fresh: 0.3, gapMs: 400 },
};
const PARTIAL_LOST_MS = 5000;

/** AudioWorklet that forwards microphone samples to the main thread. */
const CAPTURE = `registerProcessor('capture', class extends AudioWorkletProcessor {
  process(inputs) { const c = inputs[0][0]; if (c) this.port.postMessage(c.slice(0)); return true; }
});`;

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

/** Push-to-talk voice input: microphone → Whisper in a worker (or the Web Speech API, opt-in). */
export class VoiceInput {
  state: VoiceState = VOICE_OFF;
  /** Words Whisper should expect (asrPrompt), set before each transmission. */
  prompt = '';
  onChange: () => void = () => {};
  private worker: Worker | null = null;
  private ctx: AudioContext | null = null;
  private chunks: Float32Array[] = [];
  private samples = 0;
  private recording = false;
  private partialTimer: ReturnType<typeof setTimeout> | null = null;
  private partialAt = 0;
  private partialInFlight = false;
  private lastPartialAt = 0;
  private lastPartialSamples = 0;
  private rec = 0;
  private nextId = 1;
  private finalId = 0;
  private resolveFinal: ((text: string) => void) | null = null;
  private web: SpeechRecognitionLike | null = null;
  private webText = '';
  private backend: 'whisper' | 'webspeech' | null = null;
  /** Live partials only when a transcription is fast: otherwise they queue up and delay the final transcript. */
  private livePartials = false;
  private pace = PARTIAL.cpu;

  private set(patch: Partial<VoiceState>) {
    this.state = { ...this.state, ...patch };
    this.onChange();
  }

  /** Ask for the microphone and load the recogniser. Must be called from a user gesture. */
  async enable(settings: Settings) {
    if (this.state.status === 'loading' || this.state.status === 'ready') return;
    this.set({ status: 'loading', progress: 0, message: 'requesting microphone…', partial: '' });
    try {
      const asr = asrFor(settings, isPhoneDevice());
      if (asr === 'webspeech') {
        this.initWebSpeech();
        return;
      }
      await this.initMic();
      const model = await expectedModel(asr);
      this.loadWhisper(model, asr === 'whisper-base' && model !== 'base' ? 'no-webgpu' : undefined);
    } catch (err) {
      const name = (err as Error)?.name;
      this.set({
        status: 'error',
        message:
          name === 'NotAllowedError'
            ? 'Microphone permission denied. Typing still works.'
            : `Voice unavailable: ${(err as Error)?.message ?? err}`,
      });
    }
  }

  disable() {
    this.worker?.terminate();
    this.worker = null;
    void this.ctx?.close();
    this.ctx = null;
    this.web = null;
    this.backend = null;
    this.clearPartialTimer();
    this.set({ ...VOICE_OFF });
  }

  private async initMic() {
    if (this.ctx) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    const ctx = new AudioContext({ sampleRate: RATE });
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([CAPTURE], { type: 'text/javascript' })));
    const node = new AudioWorkletNode(ctx, 'capture');
    node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      if (!this.recording) return;
      this.chunks.push(e.data);
      this.samples += e.data.length;
      this.tryPartial();
    };
    ctx.createMediaStreamSource(stream).connect(node);
    this.ctx = ctx;
  }

  private loadWhisper(model: WhisperModel, fellBack?: 'no-webgpu' | 'base-failed') {
    this.backend = 'whisper';
    this.set({
      status: 'loading',
      progress: 0,
      message: `downloading ${WHISPER_NAME[model]}${fellBack === 'no-webgpu' ? ' (no WebGPU on this machine)' : ''}…`,
    });
    const w = new Worker(new URL('./asr.worker.ts', import.meta.url), { type: 'module' });
    this.worker = w;
    w.onmessage = (e: MessageEvent<AsrResponse>) => {
      const m = e.data;
      if (m.type === 'progress') this.set({ progress: m.progress });
      else if (m.type === 'ready') {
        this.pace = m.model === 'base' ? PARTIAL.gpu : PARTIAL.cpu;
        this.livePartials = m.ms < (m.model === 'base' ? LIVE_MAX_MS.gpu : LIVE_MAX_MS.cpu);
        this.set({
          status: 'ready',
          progress: 1,
          fellBack,
          model: m.model,
          message: `${WHISPER_NAME[m.model]}, on this machine${this.livePartials ? '' : ' (no live transcript: too slow here)'}`,
        });
      } else if (m.type === 'result') {
        if (m.final && m.id === this.finalId) this.finish(m.text);
        else if (!m.final && this.recording) {
          this.partialInFlight = false;
          this.set({ partial: m.text });
          this.tryPartial();
        }
      } else if (m.fatal) {
        w.terminate();
        this.worker = null;
        // base on WebGPU failed (driver, memory): try a CPU model before giving up.
        if (model === 'base') this.loadWhisper(withoutGpu(), 'base-failed');
        else if (model === 'baseCpu') this.loadWhisper('tiny', fellBack);
        else this.set({ status: 'error', message: `Speech model failed to load: ${m.message}` });
      } else if (m.id === this.finalId) this.finish('');
      else {
        // A partial that failed is lost; let the next one go out without waiting 5 s.
        this.partialInFlight = false;
        this.tryPartial();
      }
    };
    w.onerror = (e) => this.set({ status: 'error', message: e.message || 'Speech worker failed to start' });
    w.postMessage({ type: 'load', vendor: vendorBase(), model } satisfies AsrRequest);
  }

  private initWebSpeech() {
    const Ctor =
      (window as unknown as Record<string, new () => SpeechRecognitionLike>).SpeechRecognition ??
      (window as unknown as Record<string, new () => SpeechRecognitionLike>).webkitSpeechRecognition;
    if (!Ctor) throw new Error('this browser has no speech recognition API');
    this.backend = 'webspeech';
    this.set({
      status: 'ready',
      progress: 1,
      message: 'browser speech API: audio may be sent to a cloud service',
    });
    this.web = null;
    this.webCtor = Ctor;
  }
  private webCtor: (new () => SpeechRecognitionLike) | null = null;

  private audio(): Float32Array {
    const out = new Float32Array(this.samples);
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  }

  /** PTT pressed. */
  start() {
    if (this.state.status !== 'ready') return;
    this.rec++;
    this.set({ status: 'recording', partial: '' });
    if (this.backend === 'webspeech' && this.webCtor) {
      const r = new this.webCtor();
      r.lang = 'en-GB';
      r.continuous = true;
      r.interimResults = true;
      this.webText = '';
      r.onresult = (e) => {
        this.webText = Array.from(e.results, (res) => res[0]!.transcript).join(' ');
        this.set({ partial: this.webText });
      };
      r.onerror = (e) =>
        e.error !== 'aborted' && e.error !== 'no-speech' && this.set({ message: `speech API: ${e.error}` });
      r.onend = () => this.finish(this.webText);
      this.web = r;
      r.start();
      return;
    }
    void this.ctx?.resume();
    this.chunks = [];
    this.samples = 0;
    this.recording = true;
    this.partialInFlight = false;
    this.lastPartialAt = 0;
    this.lastPartialSamples = 0;
    this.clearPartialTimer();
  }

  private clearPartialTimer() {
    if (this.partialTimer) clearTimeout(this.partialTimer);
    this.partialTimer = null;
    this.partialAt = 0;
  }

  private schedulePartial(at: number) {
    if (this.partialAt === at) return;
    if (this.partialTimer) clearTimeout(this.partialTimer);
    this.partialAt = at;
    this.partialTimer = setTimeout(
      () => {
        this.partialTimer = null;
        this.partialAt = 0;
        this.tryPartial();
      },
      Math.max(0, at - performance.now()),
    );
  }

  /** Live transcript: one partial after the previous result, with fresh audio and a short gap. */
  private tryPartial() {
    if (!this.recording || !this.livePartials) return;
    const now = performance.now();
    if (this.lastPartialAt) {
      if (this.partialInFlight) {
        if (now - this.lastPartialAt < PARTIAL_LOST_MS) {
          this.schedulePartial(this.lastPartialAt + PARTIAL_LOST_MS);
          return;
        }
        this.partialInFlight = false;
      }
      const readyAt = this.lastPartialAt + this.pace.gapMs;
      if (now < readyAt) {
        this.schedulePartial(readyAt);
        return;
      }
      if (this.samples - this.lastPartialSamples < RATE * this.pace.fresh) return;
    } else if (this.samples < RATE * this.pace.first) {
      return;
    }
    this.partialInFlight = true;
    this.lastPartialAt = now;
    this.lastPartialSamples = this.samples;
    this.worker?.postMessage({
      type: 'transcribe',
      id: this.nextId++,
      rec: this.rec,
      audio: this.audio(),
      final: false,
      prompt: this.prompt,
    } satisfies AsrRequest);
  }

  /** PTT released. Resolves with the final transcript ('' if nothing usable was said). */
  stop(): Promise<string> {
    if (this.state.status !== 'recording') return Promise.resolve('');
    this.set({ status: 'transcribing' });
    return new Promise((resolve) => {
      this.resolveFinal = resolve;
      if (this.backend === 'webspeech') {
        this.web?.stop();
        // onend → finish(); guard against browsers that never fire it
        setTimeout(() => this.finish(this.webText), 1500);
        return;
      }
      this.recording = false;
      this.clearPartialTimer();
      const audio = this.audio();
      if (audio.length < RATE * MIN_SECONDS || rms(audio) < SILENT_RMS) return this.finish('');
      this.finalId = this.nextId++;
      this.worker?.postMessage({
        type: 'transcribe',
        id: this.finalId,
        rec: this.rec,
        audio,
        final: true,
        prompt: this.prompt,
      } satisfies AsrRequest);
    });
  }

  private finish(text: string) {
    const resolve = this.resolveFinal;
    if (!resolve) return;
    this.resolveFinal = null;
    this.set({ status: 'ready', partial: '' });
    resolve(text);
  }
}

const rms = (a: Float32Array) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);

/**
 * Without WebGPU: base on the CPU where it gets 4 threads and 2 cores stay free for the game and the voices
 * (threads need cross-origin isolation, public/coi.js), else tiny. Synthetic test with light noise: base 52/64
 * commands right, tiny 39/64; about 1.5 s against 1.0 s per command on 4 threads.
 */
const withoutGpu = (): WhisperModel =>
  self.crossOriginIsolated && navigator.hardwareConcurrency >= 6 ? 'baseCpu' : 'tiny';

/** The model this browser would load for a Whisper setting. */
export async function expectedModel(asr: 'whisper-base' | 'whisper-tiny'): Promise<WhisperModel> {
  if (asr === 'whisper-tiny') return 'tiny';
  return (await hasWebGpu()) ? 'base' : withoutGpu();
}

async function hasWebGpu(): Promise<boolean> {
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}
