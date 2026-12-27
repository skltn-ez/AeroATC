/** Ground control score: one formula shared by the session and the debrief. */
import type { GroundStats } from './groundSessionApi';

export type GroundMode = 'beginner' | 'pro';

export interface GroundScoreParts {
  arrivals: number;
  departures: number;
  headOns: number;
  towBacks: number;
  goArounds: number;
  readbacks: number;
  waiting: number;
  phraseology: number;
}

/** Each part of the score, before rounding. */
export function groundScoreParts(stats: Readonly<GroundStats>, mode: GroundMode): GroundScoreParts {
  const avg = stats.phraseCount ? stats.phraseSum / stats.phraseCount : 100;
  return {
    arrivals: stats.arrivals * 100,
    departures: stats.departures * 100,
    headOns: -stats.headOns * 150,
    towBacks: -stats.towBacks * 100,
    goArounds: -stats.goArounds * 200,
    readbacks: -stats.readbackMissed * 50,
    waiting: -stats.waitedS * (mode === 'pro' ? 0.5 : 0.2),
    phraseology: (avg - 80) * stats.phraseCount * 0.2,
  };
}

/** Total ground score. */
export function groundScore(stats: Readonly<GroundStats>, mode: GroundMode): number {
  const p = groundScoreParts(stats, mode);
  return Math.round(
    p.arrivals +
      p.departures +
      p.headOns +
      p.towBacks +
      p.goArounds +
      p.readbacks +
      p.waiting +
      p.phraseology,
  );
}
