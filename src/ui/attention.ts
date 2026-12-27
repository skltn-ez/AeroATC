/** Who needs an answer, on the strips and the banner: the parts without a screen. */
import type { Priority } from '../core';
import type { VoiceState } from '../speech/voice';

/** The badge on a strip: the wait is added once it is over half a minute. */
export function answerBadge(since: number | null, now: number): string | null {
  if (since === null) return null;
  const wait = Math.max(0, now - since);
  if (wait <= 30) return 'ANSWER';
  const m = Math.floor(wait / 60);
  const s = Math.floor(wait % 60);
  return `ANSWER ${m}:${String(s).padStart(2, '0')}`;
}

/** An arrival strip. `pinned`: a priority aircraft waiting for its first answer, since this sim time. */
export interface ArrivalItem {
  id: number;
  eta: number;
  pinned: number | null;
}

/** The arrival strips: dragged ones in their order, then by ETA (`normal`), and with the pinned ones first (`shown`). */
export function arrivalOrder(ids: ArrivalItem[], order: number[]): { normal: number[]; shown: number[] } {
  const byId = new Map(ids.map((it) => [it.id, it]));
  const rank = (id: number) => {
    const i = order.indexOf(id);
    if (i >= 0) return i;
    const it = byId.get(id);
    return 1000 + (it ? it.eta : 0);
  };
  const normal = [...ids].sort((a, b) => rank(a.id) - rank(b.id)).map((it) => it.id);
  const pinned = ids
    .filter((it) => it.pinned !== null)
    .sort(
      (a, b) => (a.pinned as number) - (b.pinned as number) || normal.indexOf(a.id) - normal.indexOf(b.id),
    )
    .map((it) => it.id);
  const pinnedSet = new Set(pinned);
  const shown = [...pinned, ...normal.filter((id) => !pinnedSet.has(id))];
  return { normal, shown };
}

/** The new dragged order when a strip is dropped at `toIndex` of what is shown. Pinned ones do not move. */
export function moveStrip(
  normal: number[],
  shown: number[],
  id: number,
  toIndex: number,
  pinned: ReadonlySet<number>,
): number[] {
  if (pinned.has(id)) return normal;
  const withoutId = shown.filter((x) => x !== id);
  const clamped = Math.max(0, Math.min(withoutId.length, toIndex));
  const base = normal.filter((x) => x !== id);
  const target = withoutId[clamped];
  if (target === undefined) {
    base.push(id);
    return base;
  }
  if (pinned.has(target)) {
    base.unshift(id);
    return base;
  }
  const at = base.indexOf(target);
  if (at < 0) {
    base.push(id);
    return base;
  }
  base.splice(at, 0, id);
  return base;
}

export interface BannerItem {
  id: number;
  callsign: string;
  priority?: Priority;
  since: number | null;
}

export interface BannerInfo {
  id: number;
  callsign: string;
  tag: string;
  text: string;
  more: number;
}

/** The priority aircraft that has waited longest, for the banner. */
export function bannerFor(list: BannerItem[]): BannerInfo | null {
  const waiting = list.filter(
    (it): it is BannerItem & { priority: Priority; since: number } =>
      it.priority !== undefined && it.since !== null,
  );
  if (waiting.length === 0) return null;
  waiting.sort((a, b) => a.since - b.since);
  const first = waiting[0]!;
  const tag = first.priority === 'medical' ? 'PAN PAN' : 'MINIMUM FUEL';
  const text =
    first.priority === 'medical' ? 'medical emergency, asks for priority' : 'can accept no extra delay';
  return { id: first.id, callsign: first.callsign, tag, text, more: waiting.length - 1 };
}

/** The confidence meter is about speech: while speaking, and for a moment after. */
export function showConfidence(
  voice: VoiceState['status'],
  draft: string,
  last: { source: 'voice' | 'typed' | 'button'; time: number } | undefined,
  now: number,
): boolean {
  if (voice === 'recording' || voice === 'transcribing') return true;
  if (draft === '' && last && last.source === 'voice' && now - last.time <= 10) return true;
  return false;
}
