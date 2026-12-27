/**
 * The menu's decisions, with no DOM and no stored state: where you can play, what to continue and what to tell
 * you about voice.
 */
import { GROUND_MAPS, type Airport } from '../core';
import { hasTower } from '../game/airport';
import { GROUND_LESSON_LIST } from '../game/groundLessonList';
import type { Scenario } from '../game/scenarios';
import type { Settings } from '../game/settings';
import type { VoiceState } from '../speech/voice';

export type Position = 'radar' | 'tower' | 'ground';

/** What the menu was started with for Kathmandu Ground. */
export type GroundStart = { mode: 'beginner' | 'pro' } | { lesson: string };

export interface Progress {
  /** Completed tutorial lesson ids. */
  lessons: string[];
  /** Best score per scenario id. */
  best: Record<string, number>;
}

export interface PositionCard {
  id: Position;
  here: boolean;
  at?: Airport;
}

export interface WaysToPlay {
  lessons: Scenario[];
  free: Scenario | null;
  pro: Scenario[];
  drill: Scenario | null;
}

export type ContinueTarget =
  | { kind: 'scenario'; scenario: Scenario; first: boolean }
  | { kind: 'groundLesson'; id: string; title: string; first: boolean }
  | { kind: 'ground'; mode: 'beginner' };

export interface VoiceBox {
  text: string;
  button?: string;
  progress?: number;
}

/** The positions playable at an airport: radar always, then tower and ground where they exist. */
export function positionsAt(ap: Airport): Position[] {
  const out: Position[] = ['radar'];
  if (hasTower(ap)) out.push('tower');
  if (GROUND_MAPS[ap.icao]) out.push('ground');
  return out;
}

/** The three position cards, with where a missing one can be played. */
export function positionCards(ap: Airport, airports: readonly Airport[]): PositionCard[] {
  const playable = positionsAt(ap);
  return (['radar', 'tower', 'ground'] as const).map((id) => {
    if (playable.includes(id)) return { id, here: true };
    const at = airports.find((a) => positionsAt(a).includes(id));
    return at ? { id, here: false, at } : { id, here: false };
  });
}

/** What an airport offers, in a few words. */
export function airportOffer(ap: Airport): string {
  const tower = hasTower(ap);
  const ground = !!GROUND_MAPS[ap.icao];
  if (tower && ground) return 'Radar, 3D tower and ground';
  if (tower) return 'Radar and 3D tower';
  if (ground) return 'Radar and ground';
  return 'Radar';
}

/** The saved position when it can be played at this airport, else radar. */
export function startPosition(ap: Airport, saved: unknown): Position {
  const playable = positionsAt(ap);
  if (typeof saved === 'string' && playable.some((p) => p === saved)) return saved as Position;
  return 'radar';
}

/** The scenario lists for a position; ground has its own fixed ways instead of scenarios. */
export function waysToPlay(_ap: Airport, position: Position, list: Scenario[]): WaysToPlay {
  if (position === 'ground') return { lessons: [], free: null, pro: [], drill: null };
  const inView = (s: Scenario) => (position === 'tower' ? s.view === 'tower' : !s.view);
  const inPosition = list.filter(inView);
  return {
    lessons: inPosition.filter((s) => s.lesson),
    free: inPosition.find((s) => !s.lesson && !s.drill && s.mode === 'beginner') ?? null,
    pro: inPosition.filter((s) => !s.lesson && s.mode === 'pro'),
    drill: position === 'radar' ? (inPosition.find((s) => s.drill) ?? null) : null,
  };
}

/** The next unfinished lesson, else free play; ground falls back to Beginner. */
export function continueTarget(
  ap: Airport,
  position: Position,
  list: Scenario[],
  lessonsDone: readonly string[],
  groundDone: readonly string[],
): ContinueTarget {
  if (position === 'ground') {
    const anyDone = GROUND_LESSON_LIST.some((l) => groundDone.includes(l.id));
    const next = GROUND_LESSON_LIST.find((l) => !groundDone.includes(l.id));
    if (next) return { kind: 'groundLesson', id: next.id, title: next.title, first: !anyDone };
    return { kind: 'ground', mode: 'beginner' };
  }
  const ways = waysToPlay(ap, position, list);
  const anyDone = ways.lessons.some((s) => s.lesson && lessonsDone.includes(s.lesson));
  const next = ways.lessons.find((s) => s.lesson && !lessonsDone.includes(s.lesson));
  if (next) return { kind: 'scenario', scenario: next, first: !anyDone };
  const free = ways.free ?? ways.pro[0] ?? ways.lessons[0] ?? list[0];
  if (free) return { kind: 'scenario', scenario: free, first: !anyDone };
  throw new Error(`No scenario to continue at ${ap.icao}`);
}

/** The Continue button's label. */
export function continueLabel(target: ContinueTarget): string {
  if (target.kind === 'groundLesson') {
    return `${target.first ? 'Start the lessons' : 'Continue'}: ${target.title}`;
  }
  if (target.kind === 'ground') return 'Play: Ground, Beginner';
  const { scenario, first } = target;
  if (scenario.lesson) {
    const name = scenario.name.replace(/^\d+ · /, '');
    const prefix = first ? 'Start the tutorial' : 'Continue';
    return scenario.minutes === undefined
      ? `${prefix}: ${name}`
      : `${prefix}: ${name}, about ${scenario.minutes} min`;
  }
  return scenario.view === 'tower' ? 'Play: Tower free play' : 'Play: Radar free play';
}

/** Who the player is at this position, on the radio: "Kathmandu Ground". */
export const stationAt = (ap: Airport, position: Position): string =>
  ap.frequencies[position === 'radar' ? 'approach' : position].name;

/** The speech model's download in words; `mb` is null until it is known which model this browser gets. */
export const modelSize = (mb: number | null): string => (mb === null ? 'up to 206 MB' : `about ${mb} MB`);

/** What the Voice box says and which button it offers. `size` is the download on this device (modelSize). */
export function voiceBox(
  state: VoiceState,
  settings: { voice: boolean; asr: Settings['asr'] },
  size = modelSize(null),
): VoiceBox {
  if (state.status === 'off') {
    if (settings.voice) return { text: 'Voice is on. It loads when the game starts.', button: 'Load it now' };
    if (settings.asr === 'webspeech')
      return {
        text: 'Talk to pilots with your own voice. This uses your browser’s speech service, which may send audio to a cloud service.',
        button: 'Set up voice',
      };
    return {
      text: `Talk to pilots with your own voice. The speech model is ${size}, downloaded once. Your voice never leaves this device.`,
      button: 'Set up voice',
    };
  }
  if (state.status === 'loading' && state.message?.startsWith('requesting microphone'))
    return { text: 'Your browser asks for the microphone: choose Allow.' };
  if (state.status === 'loading')
    return { text: 'Getting the speech model ready…', progress: state.progress };
  if (state.status === 'error') return { text: state.message || 'Voice did not start.', button: 'Try again' };
  return { text: 'Voice is ready. Hold Space to talk.' };
}

/** How to send a lesson phrase with or without voice. */
export function howToSend(status: VoiceState['status']): string {
  return status === 'ready' || status === 'recording' || status === 'transcribing'
    ? 'Hold Space and say it, or press Enter and type it. Then watch the aircraft.'
    : 'Press Enter and type it, then Enter again to send. Then watch the aircraft.';
}
