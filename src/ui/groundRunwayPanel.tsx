/** Ground control: the runway 02 panel above the arrivals strips. Reads the sim, changes nothing. */
import { runwayBoard } from './groundRunway';
import type { GroundSessionApi } from '../game/groundSessionApi';

const RUNWAY_ICON: Record<'ok' | 'busy' | 'warn', string> = { ok: '✓', busy: '●', warn: '!' };
const RUNWAY_COLOR = { ok: 'var(--green)', busy: 'var(--amber)', warn: 'var(--red)' } as const;

export function RunwayPanel({ session }: { session: GroundSessionApi }) {
  const board = runwayBoard(session.sim);
  const onMap = board.by !== null && session.sim.aircraft.some((a) => a.callsign === board.by);
  return (
    <section class="gp-runway" aria-label="Runway 02">
      <div class="panel-title">
        <span>Runway 02</span>
        <span class="mono">{board.next.length} to land</span>
      </div>
      <button
        type="button"
        class={`gp-runway-state ${board.tone}`}
        disabled={!onMap}
        aria-pressed={onMap && session.selected === board.by}
        onClick={() => board.by && session.select(board.by)}
      >
        <span class="gp-runway-icon" aria-hidden="true">
          {RUNWAY_ICON[board.tone]}
        </span>
        {board.tone === 'warn' && <span class="sr-only">Warning: </span>}
        <span style={{ color: RUNWAY_COLOR[board.tone] }}>{board.state}</span>
      </button>
      {board.next.length > 0 ? (
        <ul class="gp-runway-list">
          {board.next.map((f) => (
            <li key={f.callsign} class={f.soon ? 'soon' : undefined}>
              <span class="cs">{f.callsign}</span>
              <span class="ty">{f.type}</span>
              <span class="st">{f.stand ? `\u2192 ${f.stand}` : '\u2192 \u2014'}</span>
              <span class="tm mono">{f.inText}</span>
            </li>
          ))}
        </ul>
      ) : (
        <div class="gp-runway-empty">Nothing on final.</div>
      )}
    </section>
  );
}
