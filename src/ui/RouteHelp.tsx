import type { Runway } from '../core/airport/types';
import type { GroundMap } from '../core/ground/map';
import type { GroundAircraft, GroundCommand, TaxiGoal } from '../core/ground/types';
import { shortestVia } from '../game/groundAdvice';
import type { GroundSessionApi } from '../game/groundSessionApi';
import {
  draftCommand,
  draftText,
  sameRoute,
  undoPick,
  usualRoute,
  type NextStep,
  type RouteDraft,
} from './groundBuild';
import { touchText } from './touchText';

/** The action area while a route is drawn: the draft, its next step and the buttons. */
export function RouteHelp(p: {
  ac: Readonly<GroundAircraft>;
  draft: RouteDraft;
  step: NextStep;
  session: GroundSessionApi;
  map: GroundMap;
  runways: Runway[];
  setDraft: (d: RouteDraft) => void;
  onSend: (cmd: GroundCommand) => void;
  onCancel: () => void;
  /** Shown while the goal the route should use is off the map. */
  showGoal?: { label: string; onShow: () => void } | null;
}) {
  const { ac, draft, step, session, map, runways, setDraft } = p;
  const usual =
    session.mode === 'beginner'
      ? usualRoute({
          callsign: ac.callsign,
          kind: ac.kind,
          stand: ac.stand,
          advisedHold: session.advisedHold(),
          wayNames: (to: TaxiGoal) => {
            const names = session.sim.wayNames?.(ac.callsign, to) ?? [];
            if (names.length) return names;
            const via = shortestVia(map, ac.pos, to, ac.headingDeg, runways);
            return via.length ? via : shortestVia(map, ac.pos, to);
          },
        })
      : null;
  const cmd = draftCommand(draft);
  const nextId = `gp-next-${ac.callsign}`;
  const empty = draft.via.length === 0 && !draft.goal && !draft.holdShort;

  return (
    <div class="gp-actions gp-route">
      {!empty && <span class="gp-draft-text">{touchText(draftText(draft))}</span>}
      <span id={nextId} class={`gp-next ${step.tone}`} role="status">
        {touchText(step.text)}
      </span>
      {p.showGoal && (
        <button type="button" class="btn small gp-route-help" onClick={p.showGoal.onShow}>
          {p.showGoal.label}
        </button>
      )}
      <button type="button" class="btn small" disabled={empty} onClick={() => setDraft(undoPick(draft))}>
        Undo
      </button>
      <button type="button" class="btn small" onClick={() => p.onCancel()}>
        Cancel
      </button>
      {usual && !sameRoute(draft, usual) && (
        <button
          type="button"
          class="btn small gp-route-help"
          onClick={() => setDraft({ ...draft, via: [...usual.via], goal: usual.goal })}
        >
          Use the usual route
        </button>
      )}
      <button
        type="button"
        class="btn small primary"
        disabled={!step.canSend}
        aria-describedby={!step.canSend ? nextId : undefined}
        onClick={() => {
          if (cmd && step.canSend) p.onSend(cmd);
        }}
      >
        Send
      </button>
    </div>
  );
}
