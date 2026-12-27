import { Rng, TICK } from '../core';
import type { Airport } from '../core';
import type { P2 } from '../core/ground/graph';
import type { GroundMap } from '../core/ground/map';
import { holdRefusal } from '../core/ground/groundWorld';
import { pointAt, taxiRoute } from '../core/ground/taxiRoute';
import type {
  GroundAircraft,
  GroundCommand,
  GroundEvent,
  GroundResult,
  GroundSimApi,
} from '../core/ground/types';
import { EarlyCall, spokenCallsign } from '../phraseology/callsign';
import { onceOnly, words } from '../phraseology/normalize';
import {
  groundCall,
  groundChip,
  groundPhrase,
  groundReadback,
  parseGround,
  type GroundParseContext,
} from '../phraseology/ground';
import { corruptGroundReadback, type GroundReadbackChoices } from '../phraseology/groundReadbackError';
import type { Phrase } from '../phraseology/phrases';
import { Frequency, type Transmission } from '../radio/frequency';
import { adviceWait as adviceWaitReason, nextCommand } from './groundAdvice';
import { GroundMotion } from './groundMotion';
import { groundScore } from './groundScore';
import type {
  GroundLogEntry,
  GroundLogSystem,
  GroundLogYou,
  GroundSessionApi,
  GroundStats,
} from './groundSessionApi';
import { phraseScore } from './scoring';

const BOTH = (text: string, speech = text): Phrase => ({ text, speech });

interface CallState {
  what: 'vacated' | 'clearance' | 'startup' | 'pushback' | 'taxi' | 'holding';
  nextAt: number;
  hold?: string;
}

interface WaitTrack {
  since: number;
  reason: NonNullable<GroundAircraft['waiting']>;
  countedS: number;
}

/** East of the runway: no traffic there, so nobody mishears these. */
const NOT_IN_PLAY = new Set(['Q', 'R', 'J']);

interface PendingGroundError {
  callsign: string;
  correct: GroundCommand[];
  deadline: number;
  detail: string;
}

/** Real ms the radio has to be free before a pilot repeats a call: room for the player to talk. */
const REPEAT_QUIET_MS = 6000;

function d2(a: P2, b: P2): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/** Whether `c` says the instruction `given` again; the taxiways may be left out. */
function repeats(c: GroundCommand, given: GroundCommand): boolean {
  // "Hold short of Papa" alone corrects that part of a taxi clearance.
  if (c.type === 'holdShort' && given.type === 'taxi') return c.of === given.holdShort;
  if (c.type === 'taxi' && given.type === 'taxi')
    return (
      c.to.kind === given.to.kind &&
      c.to.id === given.to.id &&
      (!c.via.length || c.via.join() === given.via.join()) &&
      (!c.holdShort || c.holdShort === given.holdShort)
    );
  return JSON.stringify(c) === JSON.stringify(given);
}

function polyLen(pts: readonly P2[]): number {
  let sum = 0;
  for (let i = 1; i < pts.length; i++) sum += d2(pts[i - 1]!, pts[i]!);
  return sum;
}

function tangentAt(pts: readonly P2[], s: number): P2 | null {
  let left = Math.max(0, s);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d = d2(a, b);
    if (d < 0.01) continue;
    if (left <= d || i === pts.length - 1) return { x: (b.x - a.x) / d, z: (b.z - a.z) / d };
    left -= d;
  }
  for (let i = pts.length - 1; i > 0; i--) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d = d2(a, b);
    if (d >= 0.01) return { x: (b.x - a.x) / d, z: (b.z - a.z) / d };
  }
  return null;
}

function nearestOnPolyline(pts: readonly P2[], p: P2): { d: number; s: number } {
  let best = { d: Infinity, s: 0 };
  let cum = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const l2 = abx * abx + abz * abz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.z - a.z) * abz) / l2)) : 0;
    const q = { x: a.x + abx * t, z: a.z + abz * t };
    const d = d2(p, q);
    if (d < best.d) best = { d, s: cum + t * Math.sqrt(l2) };
    cum += Math.sqrt(l2);
  }
  return best;
}

function oppositeDot(a: P2 | null, b: P2 | null): number {
  if (!a || !b) return 1;
  return a.x * b.x + a.z * b.z;
}

export class GroundSession implements GroundSessionApi {
  readonly sim: GroundSimApi;
  readonly mode: 'beginner' | 'pro';
  readonly radio = new Frequency();
  log: GroundLogEntry[] = [];
  stats: GroundStats = {
    arrivals: 0,
    departures: 0,
    headOns: 0,
    towBacks: 0,
    goArounds: 0,
    waitedS: 0,
    phraseSum: 0,
    phraseCount: 0,
    readbackErrors: 0,
    readbackCaught: 0,
    readbackMissed: 0,
  };
  readbackMisses: { time: number; callsign: string; detail: string }[] = [];
  paused = false;
  speed = 1;
  finished = false;
  selected: string | null = null;
  heard: string | null = null;
  private early = new EarlyCall();
  version = 0;

  private readonly map: GroundMap;
  private readonly airport: Airport;
  private readonly durationS: number | null;
  private readonly startLocal: number;
  private readonly departureHold: string;
  private readonly motion = new GroundMotion();
  private readonly readbackErrorRate: number;
  private readonly rng: Rng;
  private acc = 0;
  private lastFrame: number | null = null;
  private nextEntry = 1;
  private lastSaid = new Map<string, Phrase>();
  private listeners = new Set<() => void>();
  private eventListeners = new Set<(e: GroundEvent) => void>();
  private pendingCalls = new Map<string, CallState>();
  /** Real time the radio has been free, in ms. */
  private quietMs = 0;
  private answered = new Set<string>();
  private waits = new Map<string, WaitTrack>();
  private headOnSeen = new Map<string, number>();
  private pendingErrors: PendingGroundError[] = [];
  private pendingDestinationConfirm = new Set<string>();

  constructor(opts: {
    mode: 'beginner' | 'pro';
    world: GroundSimApi;
    map: GroundMap;
    airport: Airport;
    durationMin?: number;
    startLocal?: number;
    departureHold?: string;
    readbackErrorRate?: number;
    seed?: number;
  }) {
    this.mode = opts.mode;
    this.sim = opts.world;
    this.map = opts.map;
    this.airport = opts.airport;
    this.durationS = opts.durationMin !== undefined ? opts.durationMin * 60 : null;
    this.startLocal = opts.startLocal ?? 7 * 3600;
    this.departureHold = opts.departureHold ?? 'L';
    this.readbackErrorRate = opts.readbackErrorRate ?? 0;
    this.rng = new Rng(opts.seed ?? 1);
    this.radio.blocking = opts.mode === 'pro';
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  listen(fn: (e: GroundEvent) => void): () => void {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  private changed() {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  get clock(): string {
    return this.clockAt(this.sim.time);
  }

  clockAt(simTime: number): string {
    const t = Math.floor(this.startLocal + simTime);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(Math.floor(t / 3600) % 24)}:${p(Math.floor(t / 60) % 60)}:${p(t % 60)}`;
  }

  get station() {
    const f = this.airport.frequencies.ground ?? this.airport.frequencies.tower;
    return { name: f.name, mhz: f.mhz };
  }

  get score(): number {
    return groundScore(this.stats, this.mode);
  }

  select(callsign: string | null) {
    this.selected = callsign;
    this.changed();
  }

  setPaused(p: boolean) {
    this.paused = p;
    this.changed();
  }

  setSpeed(s: number) {
    this.speed = s;
    this.changed();
  }

  finish() {
    if (this.finished) return;
    this.finished = true;
    // Still open at the end: there was no time to catch it.
    this.stats.readbackErrors -= this.pendingErrors.length;
    this.pendingErrors = [];
    this.radio.reset();
    this.changed();
  }

  frame(now: number) {
    const dt = this.lastFrame === null ? 0 : now - this.lastFrame;
    this.lastFrame = now;
    if (dt > 0) this.update(dt);
  }

  update(realMs: number) {
    this.radio.update();
    if (this.paused || this.finished) return;
    const free = !this.radio.current && !this.radio.playerKeyed && !this.radio.waiting;
    this.quietMs = free ? this.quietMs + Math.min(realMs, 250) : 0;
    this.acc += (Math.min(realMs, 250) / 1000) * this.speed;
    let steps = 0;
    while (this.acc >= TICK && steps++ < 64) {
      this.acc -= TICK;
      this.tick();
    }
    if (steps) this.changed();
  }

  private tick() {
    this.motion.remember(this.sim.aircraft);
    for (const e of this.sim.step()) {
      this.onEvent(e);
      for (const l of this.eventListeners) l(e);
    }
    this.housekeeping();
    if (this.durationS !== null && this.sim.time >= this.durationS) this.finish();
  }

  shownAircraft(): Readonly<GroundAircraft>[] {
    return this.motion.at(this.sim.aircraft, this.acc / TICK);
  }

  private onFreq(): GroundAircraft[] {
    return this.sim.aircraft.filter((a) => a.comms === 'ground' && a.type !== 'none') as GroundAircraft[];
  }

  private parseContext(): GroundParseContext {
    const f = this.airport.frequencies.tower;
    return {
      map: this.map,
      airlines: this.airport.airlines,
      aircraft: this.onFreq().map((a) => ({
        callsign: a.callsign,
        type: a.type,
        kind: a.kind,
        stand: a.stand,
        destination: a.destination,
      })),
      towerName: f.name,
      towerMhz: f.mhz,
      defaultCallsign: this.selected ?? undefined,
      pro: this.mode === 'pro',
    };
  }

  private add(entry: GroundLogEntry) {
    this.log.push(entry);
    // Long enough for a whole session: the debrief reads all of it, the screen shows the last lines only.
    if (this.log.length > 5000) this.log.shift();
  }

  private system(text: string, tone: GroundLogSystem['tone'] = 'info') {
    this.add({ kind: 'system', id: this.nextEntry++, time: this.sim.time, text, tone });
  }

  private pilotSays(
    callsign: string,
    p: Phrase,
    delayMs: number,
    valid?: () => boolean,
    onEnd?: (blocked: boolean) => void,
  ) {
    const t: Transmission = {
      from: callsign,
      text: p.text,
      speech: p.speech,
      ...(valid ? { valid } : {}),
      onStart: () => {
        this.lastSaid.set(callsign, p);
        this.add({
          kind: 'pilot',
          id: this.nextEntry++,
          time: this.sim.time,
          callsign,
          text: p.text,
          speech: p.speech,
        });
        this.changed();
      },
      onEnd: (blocked) => {
        onEnd?.(blocked);
        this.changed();
      },
    };
    this.radio.enqueue(t, delayMs);
  }

  partial(text: string | null) {
    if (!text) {
      this.early.reset();
      if (this.heard !== null) {
        this.heard = null;
        this.changed();
      }
      return;
    }
    const t = onceOnly(text);
    const onFreq = this.onFreq().map((a) => a.callsign);
    const cs = this.early.hear(words(t), onFreq, this.airport.airlines);
    if (cs !== this.heard) {
      this.heard = cs;
      this.changed();
    }
  }

  phraseFor(callsign: string, commands: readonly GroundCommand[]): string {
    return groundPhrase(callsign, commands, this.parseContext()).text;
  }

  keyDown() {
    this.radio.keyDown();
    this.changed();
  }

  keyUp(): boolean {
    const blocked = this.radio.keyUp();
    this.changed();
    return blocked;
  }

  transmit(text: string, source: 'typed' | 'voice', blocked = false): void {
    if (this.finished || !text.trim()) return;
    text = onceOnly(text);
    if (source === 'typed') {
      this.radio.keyDown();
      blocked = this.radio.keyUp();
    }
    const ctx = this.parseContext();
    const r = parseGround(text, ctx);
    this.heard = null;
    this.early.reset();

    const affirm = !r.negative && /\b(affirm|affirmative|correct|confirmed)\b/i.test(text);
    const pendingConfirm = !!r.callsign && this.pendingDestinationConfirm.has(r.callsign);
    let confirmAsk = r.confirmDestination === true;
    let commands = r.commands;
    if (pendingConfirm && r.callsign && !blocked) {
      const hasProperClearance = r.commands.some((c) => c.type === 'clearance') && !r.confirmDestination;
      if (affirm || hasProperClearance) {
        this.pendingDestinationConfirm.delete(r.callsign);
        confirmAsk = false;
        if (affirm && !hasProperClearance) {
          commands = [{ type: 'clearance' }, ...r.commands.filter((c) => c.type !== 'clearance')];
        } else {
          commands = r.commands;
        }
      } else if (confirmAsk) {
        commands = [];
      } else {
        this.pendingDestinationConfirm.delete(r.callsign);
      }
    }

    if (blocked) {
      const entry: GroundLogYou = {
        kind: 'you',
        id: this.nextEntry++,
        time: this.sim.time,
        text,
        callsign: r.callsign,
        chips: [],
        issues: [],
        understood: false,
      };
      this.add(entry);
      this.system('Blocked: you transmitted while a pilot was talking. Say again.', 'warn');
      this.changed();
      return;
    }

    const hasWarnOrError = r.issues.some((i) => i.severity === 'warn' || i.severity === 'error');
    const understood = !!r.callsign && (commands.length > 0 || r.negative || confirmAsk);
    const expected =
      hasWarnOrError && r.callsign && commands.length > 0
        ? groundPhrase(r.callsign, commands, ctx).text
        : undefined;

    // towBack: no radio, system line only
    if (r.callsign && commands.length === 1 && commands[0]!.type === 'towBack') {
      this.stats.phraseSum += phraseScore(r.issues);
      this.stats.phraseCount += 1;
      this.selected = r.callsign;
      this.answered.add(r.callsign);
      this.pendingCalls.delete(r.callsign);
      const res = this.sim.command(r.callsign, commands[0]!);
      if (res.ok) {
        this.stats.towBacks++;
        this.system(`A tug pulls ${r.callsign} back.`);
      } else {
        this.system(`${r.callsign}: ${res.text}`, 'warn');
        this.answered.delete(r.callsign);
      }
      this.changed();
      return;
    }

    const entry: GroundLogYou = {
      kind: 'you',
      id: this.nextEntry++,
      time: this.sim.time,
      text,
      callsign: r.callsign,
      chips: commands.map((c) => groundChip(c)),
      issues: r.issues,
      understood,
      ...(expected ? { expected } : {}),
    };
    this.add(entry);

    // phraseology score for voice and typed only, when the callsign was recognised.
    if (r.callsign) {
      this.stats.phraseSum += phraseScore(r.issues);
      this.stats.phraseCount += 1;
    }

    if (!r.callsign) {
      if (r.ambiguous) {
        const anyone = this.onFreq()[0];
        if (anyone) {
          this.pilotSays(
            anyone.callsign,
            BOTH(
              `Station calling ${this.station.name}, say again?`,
              `Station calling ${this.station.name}, say again`,
            ),
            700,
          );
        }
      } else {
        this.system('Callsign not recognised.');
      }
      this.changed();
      return;
    }

    const cs = r.callsign;
    this.selected = cs;

    if (confirmAsk) {
      const ac = this.sim.aircraft.find((a) => a.callsign === cs);
      const dest = ac?.destination ?? 'destination';
      this.pendingDestinationConfirm.add(cs);
      this.pilotSays(
        cs,
        BOTH(
          `Confirm clearance to ${dest}, ${cs}?`,
          `Confirm clearance to ${dest}, ${spokenCallsign(cs, this.airport.airlines)}`,
        ),
        700,
      );
      this.system('The destination was not clear. Say "affirm", or give the clearance again.');
      this.changed();
      return;
    }

    const cmds = this.catchReadback(cs, commands, r.negative, ctx);
    if (!cmds) {
      this.changed();
      return;
    }

    if (!commands.length) {
      // Nothing to do. Ask to say again and keep the unanswered call pending so its reminder still comes.
      this.pilotSays(
        cs,
        BOTH(`Say again, ${cs}`, `Say again, ${spokenCallsign(cs, this.airport.airlines)}`),
        700,
      );
      this.changed();
      return;
    }

    const ok = this.applyCommands(cs, cmds, ctx);
    if (ok) {
      this.answered.add(cs);
      this.pendingCalls.delete(cs);
    }
    this.changed();
  }

  send(callsign: string, commands: readonly GroundCommand[]): void {
    if (this.finished) return;
    const ctx = this.parseContext();

    if (commands.length === 1 && commands[0]!.type === 'towBack') {
      this.selected = callsign;
      const res = this.sim.command(callsign, commands[0]!);
      if (res.ok) {
        this.stats.towBacks++;
        this.answered.add(callsign);
        this.pendingCalls.delete(callsign);
        this.system(`A tug pulls ${callsign} back.`);
      } else {
        this.system(`${callsign}: ${res.text}`, 'warn');
      }
      this.changed();
      return;
    }

    const text = groundPhrase(callsign, commands, ctx).text;
    const entry: GroundLogYou = {
      kind: 'you',
      id: this.nextEntry++,
      time: this.sim.time,
      text,
      callsign,
      chips: commands.map((c) => groundChip(c)),
      issues: [],
      understood: true,
    };
    this.add(entry);
    this.selected = callsign;
    const rest = this.catchReadback(callsign, commands, false, ctx);
    if (!rest) {
      this.changed();
      return;
    }
    const ok = this.applyCommands(callsign, rest, ctx);
    if (ok) {
      this.answered.add(callsign);
      this.pendingCalls.delete(callsign);
    }
    this.changed();
  }

  /**
   * "Negative", or the right instruction again, catches an open readback error. Returns the commands that are left
   * to carry out, or null when the pilot only has to read back again.
   */
  private catchReadback(
    callsign: string,
    commands: readonly GroundCommand[],
    negative: boolean,
    ctx: GroundParseContext,
  ): readonly GroundCommand[] | null {
    const open = this.pendingErrors.find((p) => p.callsign === callsign);
    if (!open || this.sim.time > open.deadline) return commands;
    const rest = commands.filter((c) => !open.correct.some((o) => repeats(c, o)));
    if (!negative && rest.length === commands.length) return commands;
    this.pendingErrors = this.pendingErrors.filter((p) => p !== open);
    this.stats.readbackCaught++;
    this.system('Readback error caught.', 'good');
    // "Negative, hold position": the new instruction gets the readback.
    if (rest.length) return rest;
    this.answered.add(callsign);
    this.pendingCalls.delete(callsign);
    this.pilotSays(callsign, groundReadback(callsign, open.correct, ctx), 500);
    return null;
  }

  private applyCommands(
    callsign: string,
    commands: readonly GroundCommand[],
    ctx: GroundParseContext,
  ): boolean {
    const ac = this.sim.aircraft.find((a) => a.callsign === callsign);
    // handle sayAgain commands anywhere: repeat last said and do not execute as world command
    const toRun: GroundCommand[] = [];
    for (const cmd of commands) {
      if (cmd.type === 'sayAgain') {
        const last = this.lastSaid.get(callsign);
        if (last)
          this.pilotSays(callsign, BOTH(`I say again: ${last.text}`, `I say again, ${last.speech}`), 700);
        continue;
      }
      toRun.push(cmd);
    }
    // Say again only: repeat, but keep the unanswered call so the reminder still comes.
    if (toRun.length === 0) return false;

    // Hold short given with a taxi in one transmission belongs to that taxi.
    const taxi = toRun.find((c): c is Extract<GroundCommand, { type: 'taxi' }> => c.type === 'taxi');
    let merged = toRun;
    if (taxi) {
      const holdShorts = toRun.filter(
        (c): c is Extract<GroundCommand, { type: 'holdShort' }> => c.type === 'holdShort',
      );
      if (holdShorts.length > 0) {
        const hs = holdShorts[holdShorts.length - 1]!.of;
        const next: GroundCommand[] = [];
        let taxiPatched = false;
        for (const cmd of toRun) {
          if (cmd.type === 'holdShort') continue;
          if (cmd.type === 'taxi' && !taxiPatched) {
            taxiPatched = true;
            next.push(cmd.holdShort ? cmd : { ...cmd, holdShort: hs });
          } else {
            next.push(cmd);
          }
        }
        merged = next;
      }
    }

    const accepted: GroundCommand[] = [];
    for (const cmd of merged) {
      if (cmd.type === 'taxi' && this.mode === 'beginner') {
        this.warnHeadOn(ac, cmd);
      }
      const res: GroundResult = this.sim.command(callsign, cmd);
      if (!res.ok) {
        if (accepted.length > 0) {
          // Read back what was carried out, then the refusal, once.
          const ok = groundReadback(callsign, accepted, ctx);
          const csText = callsign;
          const csSpeech = spokenCallsign(callsign, this.airport.airlines);
          const text = ok.text.endsWith(`, ${csText}`)
            ? `${ok.text.slice(0, -(csText.length + 2))}, ${res.text}, ${csText}`
            : `${ok.text}, ${res.text}, ${csText}`;
          const speech = ok.speech.endsWith(`, ${csSpeech}`)
            ? `${ok.speech.slice(0, -(csSpeech.length + 2))}, ${res.text}, ${csSpeech}`
            : `${ok.speech}, ${res.text}, ${csSpeech}`;
          this.pilotSays(callsign, { text, speech }, 500);
        } else {
          this.pilotSays(
            callsign,
            BOTH(
              `${res.text}, ${callsign}`,
              `${res.text}, ${spokenCallsign(callsign, this.airport.airlines)}`,
            ),
            500,
          );
        }
        return false;
      }
      if (cmd.type === 'towBack') this.stats.towBacks++;
      accepted.push(cmd);
    }

    if (accepted.length === 1 && accepted[0]!.type === 'towBack') {
      this.system(`A tug pulls ${callsign} back.`);
      return true;
    }

    // A new clearance replaces the one that was read back wrong: that error no longer counts.
    const before = this.pendingErrors.length;
    this.pendingErrors = this.pendingErrors.filter(
      (p) => p.callsign !== callsign || !accepted.some((c) => c.type === 'taxi'),
    );
    this.stats.readbackErrors -= before - this.pendingErrors.length;

    const hasStandby = accepted.some((c) => c.type === 'standby');
    const onlyStandby = hasStandby && accepted.every((c) => c.type === 'standby');
    // "Standby, hold position" is still a promise to answer later.
    const stillOpen =
      hasStandby &&
      accepted.every((c) => ['standby', 'holdPosition', 'holdShort', 'giveWay'].includes(c.type));

    const error =
      !onlyStandby &&
      this.mode === 'pro' &&
      this.readbackErrorRate > 0 &&
      !this.pendingErrors.some((p) => p.callsign === callsign) &&
      this.rng.next() < this.readbackErrorRate
        ? corruptGroundReadback(accepted, this.readbackChoices(callsign), () => this.rng.next())
        : null;
    if (error) {
      this.stats.readbackErrors++;
      const pending: PendingGroundError = {
        callsign,
        correct: accepted.slice(),
        deadline: Infinity,
        detail: error.detail,
      };
      this.pendingErrors.push(pending);
      const phrase = groundReadback(callsign, error.commands, ctx);
      this.pilotSays(callsign, phrase, 500, undefined, (blocked) => {
        if (!blocked && this.pendingErrors.includes(pending)) pending.deadline = this.sim.time + 25;
      });
      return true;
    }
    const phrase = groundReadback(callsign, accepted, ctx);
    this.pilotSays(callsign, phrase, 500);
    if (stillOpen) {
      const call = this.pendingCalls.get(callsign);
      if (call) call.nextAt = this.sim.time + 180;
      return false;
    }
    return true;
  }

  private adviceOpts() {
    return {
      departureHold: this.departureHold,
      facing: 'south' as const,
      others: this.sim.aircraft as readonly Readonly<GroundAircraft>[],
      runways: this.airport.runways,
      final: this.sim.final?.map((f) => ({ callsign: f.callsign, eta: f.eta - this.sim.time })),
      wayNames: (cs: string, to: { kind: 'hold' | 'stand'; id: string }) => this.sim.wayNames?.(cs, to) ?? [],
    };
  }

  advice(callsign: string): GroundCommand | null {
    if (this.mode === 'pro') return null;
    const ac = this.sim.aircraft.find((a) => a.callsign === callsign);
    if (!ac) return null;
    return nextCommand(this.map, ac, this.adviceOpts());
  }

  adviceWait(callsign: string): string | null {
    if (this.mode === 'pro') return null;
    const ac = this.sim.aircraft.find((a) => a.callsign === callsign);
    if (!ac) return null;
    return adviceWaitReason(this.map, ac, this.adviceOpts());
  }

  holdRefusal(callsign: string, holdId: string): string | null {
    const ac = this.sim.aircraft.find((a) => a.callsign === callsign);
    if (!ac || ac.kind !== 'departure') return null;
    const rwy = this.airport.runways.find((r) => r.id === '02') ?? this.airport.runways[0];
    if (!rwy) return null;
    return holdRefusal(this.map, rwy, rwy.lengthFt * 0.3048, holdId);
  }

  advisedHold(): string | null {
    return this.mode === 'pro' ? null : this.departureHold;
  }

  private onEvent(e: GroundEvent) {
    switch (e.type) {
      case 'call': {
        const hold =
          e.what === 'holding'
            ? e.ac.goal?.kind === 'hold'
              ? e.ac.goal.id
              : (e.ac.stand ?? undefined)
            : undefined;
        // new call means not answered anymore
        this.answered.delete(e.ac.callsign);
        this.pendingCalls.set(e.ac.callsign, { what: e.what, nextAt: this.sim.time + 60, hold });
        this.emitCall(e.ac, e.what, hold);
        break;
      }
      case 'headOn': {
        const key = [e.a.callsign, e.b.callsign].sort().join('|');
        const last = this.headOnSeen.get(key);
        this.headOnSeen.set(key, this.sim.time);
        if (last === undefined || this.sim.time - last >= 180) {
          this.stats.headOns++;
        }
        this.system(
          `${e.a.callsign} and ${e.b.callsign} are nose to nose. Tow one of them back or give one another way.`,
          'bad',
        );
        break;
      }
      case 'goAround':
        this.stats.goArounds++;
        this.system(`${e.callsign} goes around: ${e.because} was still on the runway.`, 'warn');
        break;
      case 'parked':
        this.stats.arrivals++;
        this.system(`${e.ac.callsign} parked.`, 'good');
        break;
      case 'takeoff':
        this.stats.departures++;
        this.system(`${e.ac.callsign} departed.`, 'good');
        break;
      case 'runwayVacated':
      case 'pushed':
      case 'removed':
        // no system line required
        break;
    }
  }

  private emitCall(ac: Readonly<GroundAircraft>, what: CallState['what'], hold?: string) {
    const ctx = this.parseContext();
    let phrase = groundCall(what, { ...ac, hold }, ctx);
    if (
      what === 'holding' &&
      hold &&
      this.map.holds.some((h) => h.id === hold && h.kind === 'intermediate')
    ) {
      // Intermediate hold: "holding short of ..." not "holding point ...".
      phrase = {
        text: phrase.text.replace(/holding point /i, 'holding short of '),
        speech: phrase.speech.replace(/holding point /i, 'holding short of '),
      };
    }
    this.pilotSays(ac.callsign, phrase, 0, () => {
      if (this.answered.has(ac.callsign)) return false;
      const call = this.pendingCalls.get(ac.callsign);
      if (!call || call.what !== what) return false;
      const cur = this.sim.aircraft.find((a) => a.callsign === ac.callsign);
      return !!cur && cur.comms === 'ground';
    });
  }

  private readbackChoices(exclude: string): GroundReadbackChoices {
    const inPlay = (name: string) => !NOT_IN_PLAY.has(name);
    const holds = this.map.holds.map((h) => h.id).filter(inPlay);
    const stands = this.map.stands.filter((s) => !s.unused).map((s) => s.id);
    const taxiways = new Set<string>();
    for (const t of this.map.json.taxiways) {
      if (t.ref && t.status === 'open' && inPlay(t.ref)) taxiways.add(t.ref.toUpperCase());
    }
    const callsigns = this.onFreq()
      .filter((a) => a.callsign !== exclude)
      .map((a) => a.callsign);
    return { holds, stands, taxiways: [...taxiways], callsigns };
  }

  private resolveReadbackErrors() {
    if (this.pendingErrors.length === 0) return;
    const kept: PendingGroundError[] = [];
    for (const p of this.pendingErrors) {
      const ac = this.sim.aircraft.find((a) => a.callsign === p.callsign);
      const gone = !ac || ac.comms !== 'ground';
      const timedOut = this.sim.time > p.deadline;
      if (gone || timedOut) {
        this.stats.readbackMissed++;
        this.readbackMisses.push({ time: this.sim.time, callsign: p.callsign, detail: p.detail });
        continue;
      }
      kept.push(p);
    }
    this.pendingErrors = kept;
  }

  private housekeeping() {
    this.resolveReadbackErrors();
    // repeat unanswered calls
    let due: { ac: Readonly<GroundAircraft>; call: CallState } | null = null;
    for (const [cs, call] of this.pendingCalls) {
      if (this.answered.has(cs)) {
        this.pendingCalls.delete(cs);
        continue;
      }
      const ac = this.sim.aircraft.find((a) => a.callsign === cs);
      if (!ac || ac.comms !== 'ground') {
        this.pendingCalls.delete(cs);
        continue;
      }
      if (this.sim.time >= call.nextAt && (!due || call.nextAt < due.call.nextAt)) due = { ac, call };
    }
    // One at a time, longest waiting first, and only on a quiet radio: else a few pilots fill it for good.
    if (due && this.quietMs >= REPEAT_QUIET_MS) {
      this.quietMs = 0;
      due.call.nextAt = this.sim.time + 60;
      this.emitCall(due.ac, due.call.what, due.call.hold);
    }

    // waiting time: beyond first 20 s of each wait, 0.5 s per tick
    const seen = new Set<string>();
    for (const ac of this.sim.aircraft) {
      const waiting =
        ac.comms === 'ground' && (ac.waiting === 'clearance' || ac.waiting === 'runwayHold')
          ? ac.waiting
          : null;
      if (!waiting) {
        this.waits.delete(ac.callsign);
        continue;
      }
      seen.add(ac.callsign);
      let t = this.waits.get(ac.callsign);
      if (!t || t.reason !== waiting) {
        t = { since: this.sim.time, reason: waiting, countedS: 0 };
        this.waits.set(ac.callsign, t);
      }
      const waited = this.sim.time - t.since;
      if (waited > 20) {
        // count this tick's 0.5s once per tick while over 20s
        this.stats.waitedS += TICK;
        t.countedS += TICK;
      }
    }
    for (const cs of [...this.waits.keys()]) {
      if (!seen.has(cs)) this.waits.delete(cs);
    }
  }

  private warnHeadOn(ac: Readonly<GroundAircraft> | undefined, cmd: GroundCommand) {
    if (!ac || cmd.type !== 'taxi') return;
    const r = taxiRoute(
      this.map,
      { pos: ac.pos, headingDeg: ac.headingDeg },
      { to: cmd.to, via: cmd.via, ...(cmd.holdShort ? { holdShort: cmd.holdShort } : {}) },
      this.airport.runways,
    );
    if (!r.ok) return;
    const planned = r.points;
    const total = polyLen(planned);
    for (const other of this.sim.aircraft) {
      if (other.callsign === ac.callsign) continue;
      if (!other.ahead || other.ahead.length < 2) continue;
      let overlap = 0;
      const nameCounts = new Map<string, number>();
      for (let s = 0; s <= total; s += 10) {
        const p = pointAt(planned, s);
        const tDir = tangentAt(planned, s);
        const near = nearestOnPolyline(other.ahead, p);
        if (near.d > 5) continue;
        const oDir = tangentAt(other.ahead, near.s);
        // opposite direction: more than 135 degrees
        if (oppositeDot(tDir, oDir) > -Math.SQRT1_2) continue;
        overlap += 10;
        const name = this.nameAtPoint(p, r.names);
        if (name) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
      }
      if (overlap >= 60) {
        let name = 'the same taxiway';
        let best = -1;
        for (const [n, c] of nameCounts) {
          if (c > best) {
            best = c;
            name = n;
          }
        }
        this.system(`Careful: ${other.callsign} is coming the other way on ${name}.`, 'warn');
        return;
      }
    }
  }

  private nameAtPoint(p: P2, routeNames: readonly string[]): string | null {
    let bestD = Infinity;
    let best: string | null = null;
    for (let i = 0; i < this.map.graph.nodes.length; i++) {
      for (const e of this.map.graph.adj[i]!) {
        if (!e.ref || e.to <= i) continue;
        const a = this.map.graph.nodes[i]!;
        const b = this.map.graph.nodes[e.to]!;
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const l2 = abx * abx + abz * abz;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.z - a.z) * abz) / l2)) : 0;
        const d = d2(p, { x: a.x + abx * t, z: a.z + abz * t });
        if (d < bestD) {
          bestD = d;
          best = e.ref;
        }
      }
    }
    if (best && routeNames.includes(best)) return best;
    // If the nearest name isn't in route names, still prefer any route name near the point.
    let bestRouteD = Infinity;
    let bestRoute: string | null = null;
    for (let i = 0; i < this.map.graph.nodes.length; i++) {
      for (const e of this.map.graph.adj[i]!) {
        if (!e.ref || !routeNames.includes(e.ref) || e.to <= i) continue;
        const a = this.map.graph.nodes[i]!;
        const b = this.map.graph.nodes[e.to]!;
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const l2 = abx * abx + abz * abz;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.z - a.z) * abz) / l2)) : 0;
        const d = d2(p, { x: a.x + abx * t, z: a.z + abz * t });
        if (d < bestRouteD) {
          bestRouteD = d;
          bestRoute = e.ref;
        }
      }
    }
    if (bestRoute && bestRouteD <= 20) return bestRoute;
    return best && bestD <= 10 ? best : null;
  }
}
