import { describe, expect, test } from 'vitest';
import { EHAM, EGLL, VNKT } from '../src/core';
import { bestKey } from '../src/game/airport';
import { GROUND_LESSONS } from '../src/game/groundLessons';
import { GROUND_LESSON_LIST } from '../src/game/groundLessonList';
import { scenariosFor } from '../src/game/scenarios';
import type { VoiceState } from '../src/speech/voice';
import {
  airportOffer,
  continueLabel,
  continueTarget,
  howToSend,
  modelSize,
  positionCards,
  positionsAt,
  startPosition,
  stationAt,
  voiceBox,
  waysToPlay,
} from '../src/ui/menuModel';

const airports = [EHAM, EGLL, VNKT];
const voice = (status: VoiceState['status'], progress = 0, message?: string): VoiceState => ({
  status,
  progress,
  partial: '',
  message,
});

describe('positions', () => {
  test('positionCards says where a missing position can be played', () => {
    expect(positionCards(EHAM, airports)).toEqual([
      { id: 'radar', here: true },
      { id: 'tower', here: true },
      { id: 'ground', here: false, at: VNKT },
    ]);
    expect(positionCards(EGLL, airports)).toEqual([
      { id: 'radar', here: true },
      { id: 'tower', here: false, at: EHAM },
      { id: 'ground', here: false, at: VNKT },
    ]);
    expect(positionCards(VNKT, airports)).toEqual([
      { id: 'radar', here: true },
      { id: 'tower', here: false, at: EHAM },
      { id: 'ground', here: true },
    ]);
  });

  test('positionsAt lists playable positions in order', () => {
    expect(positionsAt(EHAM)).toEqual(['radar', 'tower']);
    expect(positionsAt(EGLL)).toEqual(['radar']);
    expect(positionsAt(VNKT)).toEqual(['radar', 'ground']);
    expect(positionsAt({ ...EHAM, icao: 'VNKT' })).toEqual(['radar', 'tower', 'ground']);
  });

  test('airportOffer names what an airport offers', () => {
    expect(airportOffer(EHAM)).toBe('Radar and 3D tower');
    expect(airportOffer(EGLL)).toBe('Radar');
    expect(airportOffer(VNKT)).toBe('Radar and ground');
    expect(airportOffer({ ...EHAM, icao: 'VNKT' })).toBe('Radar, 3D tower and ground');
  });

  test('startPosition keeps a playable saved position and ignores anything else', () => {
    expect(startPosition(EHAM, 'tower')).toBe('tower');
    expect(startPosition(VNKT, 'ground')).toBe('ground');
    expect(startPosition(EHAM, 'constructor')).toBe('radar');
    expect(startPosition(EHAM, 5)).toBe('radar');
    expect(startPosition(EHAM, null)).toBe('radar');
    expect(startPosition(EGLL, 'tower')).toBe('radar');
    expect(startPosition(EGLL, 'ground')).toBe('radar');
  });
});

describe('station', () => {
  test('the name under the title follows the position', () => {
    expect(stationAt(EHAM, 'radar')).toBe('Schiphol Approach');
    expect(stationAt(EHAM, 'tower')).toBe('Schiphol Tower');
    expect(stationAt(VNKT, 'ground')).toBe('Kathmandu Ground');
  });
});

describe('continue', () => {
  test('nothing done starts the first lesson', () => {
    const target = continueTarget(EHAM, 'radar', scenariosFor(EHAM), [], []);
    expect(target.kind).toBe('scenario');
    if (target.kind !== 'scenario') return;
    expect(target.scenario.id).toBe('tut-heading');
    expect(target.first).toBe(true);
    expect(continueLabel(target)).toBe('Start the tutorial: Headings, about 2 min');
  });

  test('some done continues with the next lesson', () => {
    const target = continueTarget(EHAM, 'radar', scenariosFor(EHAM), ['heading'], []);
    expect(target.kind).toBe('scenario');
    if (target.kind !== 'scenario') return;
    expect(target.scenario.id).toBe('tut-altitude');
    expect(target.first).toBe(false);
    expect(continueLabel(target)).toBe('Continue: Levels, about 3 min');
  });

  test('a gap in the middle is filled before later lessons', () => {
    const target = continueTarget(EHAM, 'radar', scenariosFor(EHAM), ['heading', 'speed'], []);
    expect(target.kind).toBe('scenario');
    if (target.kind !== 'scenario') return;
    expect(target.scenario.id).toBe('tut-altitude');
    expect(target.first).toBe(false);
  });

  test('all radar lessons done falls back to free play', () => {
    const done = waysToPlay(EHAM, 'radar', scenariosFor(EHAM)).lessons.map((s) => s.lesson!);
    const target = continueTarget(EHAM, 'radar', scenariosFor(EHAM), done, []);
    expect(target.kind).toBe('scenario');
    if (target.kind !== 'scenario') return;
    expect(target.scenario.id).toBe('free');
    expect(target.first).toBe(false);
    expect(continueLabel(target)).toBe('Play: Radar free play');
  });

  test('an airport without lessons gives free play', () => {
    const bare = { ...EHAM, icao: 'TEST', towers: [] };
    const target = continueTarget(bare, 'radar', scenariosFor(bare), [], []);
    expect(target.kind).toBe('scenario');
    if (target.kind !== 'scenario') return;
    expect(target.scenario.id).toBe('free');
  });

  test('tower uses its own lessons, then tower free play', () => {
    const list = scenariosFor(EHAM);
    const first = continueTarget(EHAM, 'tower', list, [], []);
    expect(first.kind).toBe('scenario');
    if (first.kind !== 'scenario') return;
    expect(first.scenario.id).toBe('tw-land');
    expect(first.first).toBe(true);

    const next = continueTarget(EHAM, 'tower', list, ['twLand'], []);
    expect(next.kind).toBe('scenario');
    if (next.kind !== 'scenario') return;
    expect(next.scenario.id).toBe('tw-depart');
    expect(next.first).toBe(false);

    const done = waysToPlay(EHAM, 'tower', list).lessons.map((s) => s.lesson!);
    const free = continueTarget(EHAM, 'tower', list, done, []);
    expect(free.kind).toBe('scenario');
    if (free.kind !== 'scenario') return;
    expect(free.scenario.id).toBe('tower-free');
    expect(continueLabel(free)).toBe('Play: Tower free play');
  });

  test('ground walks its lessons, including gaps, then Beginner', () => {
    const first = continueTarget(VNKT, 'ground', scenariosFor(VNKT), [], []);
    expect(first).toEqual({
      kind: 'groundLesson',
      id: 'departure',
      title: 'A departure leaves its stand',
      first: true,
    });
    expect(continueLabel(first)).toBe('Start the lessons: A departure leaves its stand');

    const next = continueTarget(VNKT, 'ground', scenariosFor(VNKT), [], ['departure']);
    expect(next).toEqual({
      kind: 'groundLesson',
      id: 'taxi',
      title: 'Taxi to the runway',
      first: false,
    });
    expect(continueLabel(next)).toBe('Continue: Taxi to the runway');

    const gap = continueTarget(VNKT, 'ground', scenariosFor(VNKT), [], ['departure', 'arrival']);
    expect(gap.kind).toBe('groundLesson');
    if (gap.kind !== 'groundLesson') return;
    expect(gap.id).toBe('taxi');

    const all = continueTarget(
      VNKT,
      'ground',
      scenariosFor(VNKT),
      [],
      GROUND_LESSON_LIST.map((l) => l.id),
    );
    expect(all).toEqual({ kind: 'ground', mode: 'beginner' });
    expect(continueLabel(all)).toBe('Play: Ground, Beginner');
  });

  test('old saved progress still counts', () => {
    const saved: { lessons: string[]; best: Record<string, number> } = {
      lessons: ['heading'],
      best: { free: 100, 'EGLL:free': 50 },
    };
    const target = continueTarget(EHAM, 'radar', scenariosFor(EHAM), saved.lessons, []);
    expect(target.kind).toBe('scenario');
    if (target.kind !== 'scenario') return;
    expect(target.scenario.id).toBe('tut-altitude');
    expect(continueLabel(target)).toBe('Continue: Levels, about 3 min');
    expect(saved.best[bestKey(EHAM, 'free')]).toBe(100);
    expect(saved.best[bestKey(EGLL, 'free')]).toBe(50);
  });
});

describe('voice', () => {
  const off = { voice: false, asr: 'whisper-base' as const };

  test('off offers to set voice up, saying the download size', () => {
    expect(voiceBox(voice('off'), off)).toEqual({
      text: 'Talk to pilots with your own voice. The speech model is up to 206 MB, downloaded once. Your voice never leaves this device.',
      button: 'Set up voice',
    });
    expect(voiceBox(voice('off'), off, modelSize(41)).text).toBe(
      'Talk to pilots with your own voice. The speech model is about 41 MB, downloaded once. Your voice never leaves this device.',
    );
  });

  test('off with browser speech says audio may leave the computer', () => {
    expect(voiceBox(voice('off'), { voice: false, asr: 'webspeech' })).toEqual({
      text: 'Talk to pilots with your own voice. This uses your browser’s speech service, which may send audio to a cloud service.',
      button: 'Set up voice',
    });
  });

  test('off but turned on in settings offers to load it now', () => {
    expect(voiceBox(voice('off'), { ...off, voice: true })).toEqual({
      text: 'Voice is on. It loads when the game starts.',
      button: 'Load it now',
    });
  });

  test('loading shows progress', () => {
    expect(voiceBox(voice('loading', 0.4), off)).toEqual({
      text: 'Getting the speech model ready…',
      progress: 0.4,
    });
  });

  test('loading first asks for the microphone, without a progress bar', () => {
    expect(voiceBox(voice('loading', 0, 'requesting microphone…'), off)).toEqual({
      text: 'Your browser asks for the microphone: choose Allow.',
    });
  });

  test('ready, recording and transcribing all say voice is ready', () => {
    for (const status of ['ready', 'recording', 'transcribing'] as const) {
      expect(voiceBox(voice(status), off)).toEqual({ text: 'Voice is ready. Hold Space to talk.' });
    }
  });

  test('error shows its message, or a fallback, and offers to try again', () => {
    expect(voiceBox(voice('error', 0, 'No microphone.'), off)).toEqual({
      text: 'No microphone.',
      button: 'Try again',
    });
    expect(voiceBox(voice('error'), off)).toEqual({
      text: 'Voice did not start.',
      button: 'Try again',
    });
  });
});

describe('how to send', () => {
  test('voice states say hold Space, others say type and send', () => {
    for (const status of ['ready', 'recording', 'transcribing'] as const) {
      expect(howToSend(status)).toBe(
        'Hold Space and say it, or press Enter and type it. Then watch the aircraft.',
      );
    }
    for (const status of ['off', 'loading', 'error'] as const) {
      expect(howToSend(status)).toBe(
        'Press Enter and type it, then Enter again to send. Then watch the aircraft.',
      );
    }
  });
});

describe('ground lesson list', () => {
  test('GROUND_LESSON_LIST is the ids, titles and texts of GROUND_LESSONS, in order', () => {
    expect(GROUND_LESSON_LIST.map(({ id, title, about }) => ({ id, title, about }))).toEqual(
      GROUND_LESSONS.map(({ id, title, about }) => ({ id, title, about })),
    );
    expect(GROUND_LESSON_LIST.map((l) => l.id)).toEqual(['departure', 'taxi', 'arrival', 'lane', 'nose']);
    expect(GROUND_LESSON_LIST).toHaveLength(5);
  });
});
