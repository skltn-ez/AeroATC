/** Pure debrief summary and empty-session helpers for Ground control (no DOM). */
import type { GroundSessionApi, GroundStats } from '../game/groundSessionApi';

export interface GroundDebriefRow {
  label: string;
  value: string | number;
}

/** Phraseology score as a rounded percentage string, or an em-dash if nothing was transmitted. */
export function groundPhrasePct(stats: Readonly<GroundStats>): string {
  return stats.phraseCount > 0 ? `${Math.round(stats.phraseSum / stats.phraseCount)}%` : '—';
}

/** Total aircraft wait time formatted in minutes. */
export function groundMinutesWaited(waitedS: number): string {
  return `${(waitedS / 60).toFixed(1)} min`;
}

/** Rows displayed in the ground control debrief table. */
export function groundDebriefRows(stats: Readonly<GroundStats>, score: number): GroundDebriefRow[] {
  return [
    { label: 'Score', value: score.toLocaleString('en') },
    { label: 'Landings parked', value: stats.arrivals },
    { label: 'Departures sent', value: stats.departures },
    { label: 'Minutes waited', value: groundMinutesWaited(stats.waitedS) },
    { label: 'Head-ons', value: stats.headOns },
    { label: 'Tow-backs', value: stats.towBacks },
    { label: 'Go-arounds', value: stats.goArounds },
    { label: 'Phraseology', value: groundPhrasePct(stats) },
  ];
}

/** True when nothing has happened in the session yet (used to skip debrief in Beginner). */
export function isGroundSessionEmpty(session: Pick<GroundSessionApi, 'stats' | 'log'>): boolean {
  const s = session.stats;
  return (
    s.arrivals === 0 &&
    s.departures === 0 &&
    s.headOns === 0 &&
    s.towBacks === 0 &&
    s.goArounds === 0 &&
    s.phraseCount === 0 &&
    !session.log.some((e) => e.kind === 'you')
  );
}
