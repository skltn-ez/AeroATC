import { bannerFor } from './attention';
import type { Session } from '../game/session';

/** Top centre of the Modern views while an aircraft with priority waits for its first answer. */
export function PriorityBanner({ session }: { session: Session }) {
  const list = session.sim.aircraft.map((a) => ({
    id: a.id,
    callsign: a.callsign,
    priority: a.priority,
    since: session.prioritySince(a.callsign),
  }));
  const b = bannerFor(list);
  if (!b) return null;
  return (
    <div class="priority-banner" role="alert">
      <span class="pb-icon" aria-hidden="true">
        ▲
      </span>
      <span class="pb-tag">{b.tag}</span>
      <span class="pb-cs">{b.callsign}</span>
      <span class="pb-text">{b.text}</span>
      {b.more > 0 && <span class="pb-more">+{b.more} more</span>}
      <button type="button" class="btn small" onClick={() => session.select(b.id)}>
        Show
      </button>
    </div>
  );
}
