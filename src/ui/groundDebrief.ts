/** Pure debrief summary and empty-session helpers for Ground control (no DOM). */
import { groundScoreParts, type GroundMode } from '../game/groundScore';
import type {
  GroundLogEntry,
  GroundLogSystem,
  GroundSessionApi,
  GroundStats,
} from '../game/groundSessionApi';

export interface GroundScoreRow {
  label: string;
  count: string | number;
  points: number;
}

export interface GroundMoment {
  time: number;
  tone: 'warn' | 'bad';
  text: string;
  /** How often it happened; `time` is the first. */
  count: number;
}

export interface GroundPhraseNote {
  rule: string;
  count: number;
  said: string;
  expected: string;
}

/** Phraseology score as a rounded percentage string, or an em-dash if nothing was transmitted. */
export function groundPhrasePct(stats: Readonly<GroundStats>): string {
  return stats.phraseCount > 0 ? `${Math.round(stats.phraseSum / stats.phraseCount)}%` : '—';
}

/** Total aircraft wait time formatted in minutes. */
export function groundMinutesWaited(waitedS: number): string {
  return `${(waitedS / 60).toFixed(1)} min`;
}

/** Score breakdown rows whose points add up exactly to the session score. */
export function groundScoreRows(
  stats: Readonly<GroundStats>,
  mode: GroundMode,
  score: number,
): GroundScoreRow[] {
  const p = groundScoreParts(stats, mode);
  const rows: GroundScoreRow[] = [
    { label: 'Landings parked', count: stats.arrivals, points: Math.round(p.arrivals) },
    { label: 'Departures sent', count: stats.departures, points: Math.round(p.departures) },
    { label: 'Head-ons', count: stats.headOns, points: Math.round(p.headOns) },
    { label: 'Tow-backs', count: stats.towBacks, points: Math.round(p.towBacks) },
    { label: 'Go-arounds', count: stats.goArounds, points: Math.round(p.goArounds) },
    ...(stats.readbackErrors
      ? [
          {
            label: 'Readback errors missed',
            count: `${stats.readbackMissed} of ${stats.readbackErrors}`,
            points: p.readbacks,
          },
        ]
      : []),
    { label: 'Waiting time', count: groundMinutesWaited(stats.waitedS), points: Math.round(p.waiting) },
    { label: 'Phraseology', count: groundPhrasePct(stats), points: Math.round(p.phraseology) },
  ];
  const total = rows.reduce((sum, row) => sum + row.points, 0);
  // Absorb the rounding difference in the waiting row so the table adds up.
  rows.find((row) => row.label === 'Waiting time')!.points += score - total;
  return rows;
}

/** What went wrong, in order of time, at most 12: warnings, faults and readback errors not caught. Repeats count up. */
export function groundMoments(
  log: readonly GroundLogEntry[],
  misses: GroundSessionApi['readbackMisses'] = [],
): GroundMoment[] {
  const lines = log
    .filter(
      (e): e is GroundLogSystem & { tone: 'warn' | 'bad' } =>
        e.kind === 'system' && (e.tone === 'warn' || e.tone === 'bad'),
    )
    .map((e) => ({ time: e.time, tone: e.tone, text: e.text }));
  const missed = misses.map((m) => ({
    time: m.time,
    tone: 'bad' as const,
    text: `Readback error missed: ${m.callsign}, ${m.detail}.`,
  }));
  const out = new Map<string, GroundMoment>();
  for (const m of [...lines, ...missed].sort((a, b) => a.time - b.time)) {
    const seen = out.get(m.text);
    if (seen) seen.count++;
    else out.set(m.text, { ...m, count: 1 });
  }
  return [...out.values()].slice(0, 12);
}

/** Non-standard phrases the player used, grouped by rule, most frequent first. */
export function groundPhraseNotes(log: readonly GroundLogEntry[]): GroundPhraseNote[] {
  const byRule = new Map<string, GroundPhraseNote & { order: number }>();
  let order = 0;
  for (const e of log) {
    if (e.kind !== 'you') continue;
    for (const issue of e.issues) {
      const seen = byRule.get(issue.rule);
      if (seen) {
        seen.count++;
      } else {
        byRule.set(issue.rule, {
          rule: issue.rule,
          count: 1,
          said: issue.said,
          expected: issue.expected,
          order: order++,
        });
      }
    }
  }
  return [...byRule.values()]
    .sort((a, b) => b.count - a.count || a.order - b.order)
    .slice(0, 5)
    .map(({ rule, count, said, expected }) => ({ rule, count, said, expected }));
}

/** One piece of advice from the costliest mistake, or a compliment when nothing cost much. */
export function groundTip(stats: Readonly<GroundStats>, mode: GroundMode): string {
  const p = groundScoreParts(stats, mode);
  const costs: { cost: number; tip: string }[] = [
    {
      cost: Math.max(0, -p.waiting),
      tip: 'Pilots waited too long: answer calls sooner and clear aircraft to move.',
    },
    {
      cost: Math.max(0, -p.headOns),
      tip: 'Route traffic earlier so two aircraft never meet nose to nose.',
    },
    {
      cost: Math.max(0, -p.goArounds),
      tip: 'Taxi a landed aircraft in first: its tail blocks the runway until it moves, and the next landing goes around.',
    },
    {
      cost: Math.max(0, -p.towBacks),
      tip: 'Keep one lane clear so fewer aircraft need a tow-back.',
    },
    {
      cost: Math.max(0, -p.readbacks),
      tip: 'Listen to every readback. If it is wrong, say "negative" and give the instruction again.',
    },
    {
      cost: Math.max(0, -p.phraseology),
      tip: 'Use the standard ICAO phrases shown in the log to improve your phraseology.',
    },
  ];
  let worst = costs[0]!;
  for (const c of costs) if (c.cost > worst.cost) worst = c;
  return worst.cost >= 20
    ? worst.tip
    : 'Clean session, hardly a point lost. Try busier traffic, or Professional.';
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
