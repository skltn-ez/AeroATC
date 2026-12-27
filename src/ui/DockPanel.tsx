/** The instruction dock below the radar: status, advice or a draft, and the command buttons. */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { runwayById, type Command } from '../core';
import { approachAdvice } from '../game/advice';
import { AIRPORT } from '../game/airport';
import type { Session } from '../game/session';
import { canonicalTransmission } from '../phraseology/phrases';
import {
  addToDraft,
  awayText,
  doing,
  dockButtons,
  escapeStep,
  fixChoices,
  headingCommand,
  levelChoices,
  nudge,
  speedChoices,
  type DockButton,
  type DockButtonId,
  type DockRow,
  withQnh,
} from './commandDock';
import { isTouch } from './phone';
import { touchText } from './touchText';

export interface DockControl {
  escape(): boolean;
}

const NO_SELECTION = 'Click an aircraft or a strip to give it an instruction.';

/** To the nearest 5, 360 for north: where the heading row starts. */
const toFive = (deg: number): number => Math.round(deg / 5) * 5 || 360;

const levelLabel = (ft: number, transitionAlt: number): string =>
  ft > transitionAlt
    ? `FL${String(Math.round(ft / 100)).padStart(3, '0')}`
    : String(Math.round(ft / 100) * 100);

export function CommandDock({
  session,
  phone = false,
  onSent,
  control,
}: {
  session: Session;
  phone?: boolean;
  onSent?: () => void;
  control?: { current: DockControl | null };
}) {
  const airport = AIRPORT;
  const landing = runwayById(airport, airport.config.landing);
  const selected = session.selected;
  const ac = selected && selected.comms === session.mine ? selected : undefined;
  const away = selected && selected.comms !== session.mine ? selected : undefined;
  const [row, setRow] = useState<DockRow | null>(null);
  const [picked, setDraft] = useState<Command[]>([]);
  const draft = withQnh(picked, session.sim.qnh);
  const [heading, setHeading] = useState(360);
  const openerRefs = useRef<Partial<Record<DockButtonId, HTMLButtonElement | null>>>({});
  const buttonsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const firstChoiceRef = useRef<HTMLButtonElement | null>(null);
  const sendRef = useRef<HTMLButtonElement | null>(null);
  const pendingFocus = useRef<(() => void) | null>(null);
  const noScriptFocus = phone || isTouch();

  const key = ac?.id ?? null;
  const lastKey = useRef(key);
  useEffect(() => {
    if (lastKey.current === key) return;
    lastKey.current = key;
    setRow(null);
    setDraft([]);
  }, [key]);

  useEffect(() => {
    const fn = pendingFocus.current;
    pendingFocus.current = null;
    fn?.();
  });

  const focusFirstEnabled = () => {
    if (noScriptFocus) return;
    buttonsRef.current.find((b) => b && !b.disabled)?.focus();
  };

  const send = (cmds: Command[], callsign: string) => {
    if (!cmds.length) return;
    session.transmit(canonicalTransmission(callsign, cmds, session.parseContext(false)), 'button');
    onSent?.();
  };

  const sendNow = (cmds: Command[]) => {
    if (!ac) return;
    send(cmds, ac.callsign);
  };

  const sendDraft = () => {
    if (!ac || !draft.length) return;
    send(draft, ac.callsign);
    setDraft([]);
    pendingFocus.current = focusFirstEnabled;
  };

  const clearDraft = () => {
    setDraft([]);
    pendingFocus.current = focusFirstEnabled;
  };

  const openRow = (id: DockRow) => {
    if (id === 'heading' && ac) setHeading(toFive(ac.tgtHdg));
    setRow(id);
    pendingFocus.current = () => {
      if (!noScriptFocus) firstChoiceRef.current?.focus();
    };
  };

  const choose = (cmd: Command) => {
    setDraft((d) => addToDraft(d, cmd));
    setRow(null);
    pendingFocus.current = () => {
      if (!noScriptFocus) sendRef.current?.focus();
    };
  };

  const closeRow = () => {
    const opening = row;
    setRow(null);
    pendingFocus.current = () => {
      if (noScriptFocus || !opening) return;
      openerRefs.current[opening]?.focus();
    };
  };

  const escape = (): boolean => {
    const step = escapeStep(row !== null, draft);
    if (step === 'row') {
      closeRow();
      return true;
    }
    if (step === 'draft') {
      setDraft([]);
      if (!noScriptFocus) pendingFocus.current = focusFirstEnabled;
      return true;
    }
    return false;
  };
  if (control) control.current = { escape };
  // gone with the dock, so Escape works as before in the Realistic display
  useEffect(
    () => () => {
      if (control) control.current = null;
    },
    [control],
  );

  const ctx = session.parseContext(false);

  if (!ac) {
    return (
      <section class={`dock ${session.mode}`} aria-label="Instructions">
        <p class="dock-empty">{away ? awayText(away, airport) : touchText(NO_SELECTION)}</p>
      </section>
    );
  }

  const buttons = dockButtons(ac, airport, {
    waitingSince: session.waitingSince(ac.callsign),
    prioritySince: session.prioritySince(ac.callsign),
    contacted: session.wasContacted(ac.callsign),
  });
  const status = (
    <div class="dock-status">
      <b class="mono">{ac.callsign}</b>{' '}
      <span class="mono">
        {ac.type}/{ac.perf.wake}
      </span>{' '}
      <span class="mono">
        {levelLabel(ac.alt, airport.transitionAltitudeFt)}
        {ac.tgtAlt > ac.alt + 50
          ? ` ↑ ${levelLabel(ac.tgtAlt, airport.transitionAltitudeFt)}`
          : ac.tgtAlt < ac.alt - 50
            ? ` ↓ ${levelLabel(ac.tgtAlt, airport.transitionAltitudeFt)}`
            : ''}
      </span>{' '}
      <span class="mono">{Math.round(ac.ias)} kt</span> <span class="mono">{doing(ac, airport)}</span>
    </div>
  );

  let middle: ComponentChildren = null;
  if (draft.length) {
    middle = (
      <div class="dock-draft" role="group" aria-label="Draft instruction">
        <span class="mono">{canonicalTransmission(ac.callsign, draft, ctx)}</span>
        <button ref={sendRef} type="button" class="btn small primary" onClick={sendDraft}>
          Send
        </button>
        <button type="button" class="btn small" onClick={clearDraft}>
          Clear
        </button>
      </div>
    );
  } else if (session.mode === 'beginner' && !session.lesson) {
    const advice = approachAdvice(ac, landing, {
      contacted: session.wasContacted(ac.callsign),
      qnh: session.sim.qnh,
      airport,
    });
    middle = (
      <div class="dock-advice" role="group" aria-label="Suggested instructions">
        <span>{advice.why}</span>
        {advice.say.map((cmds) => {
          const text = canonicalTransmission(ac.callsign, cmds, ctx);
          return (
            <button type="button" class="btn small" onClick={() => sendNow(cmds)}>
              {text}
            </button>
          );
        })}
      </div>
    );
  }

  const pressMain = (b: DockButton) => {
    if (b.id === 'identify' || b.id === 'handoff') {
      sendNow(b.commands);
      return;
    }
    if (b.id === 'ils') {
      setDraft((d) => addToDraft(d, { type: 'ils', runway: landing.id }));
      return;
    }
    openRow(b.id as DockRow);
  };

  const back = (
    <button type="button" class="btn small" onClick={closeRow}>
      ‹ Back
    </button>
  );

  let rowContent: ComponentChildren = null;
  if (row === 'heading') {
    rowContent = (
      <div class="dock-row" role="group" aria-label="Heading">
        {back}
        <div class="dock-group" role="group" aria-label="Heading change">
          {[-30, -10, -5].map((by, i) => (
            <button
              ref={i === 0 ? firstChoiceRef : undefined}
              type="button"
              class="btn small"
              onClick={() => setHeading((h) => nudge(h, by))}
            >
              {by < 0 ? `−${Math.abs(by)}` : `+${by}`}
            </button>
          ))}
          <span class="dock-value mono" role="status">
            {String(heading).padStart(3, '0')}
          </span>
          {[5, 10, 30].map((by) => (
            <button type="button" class="btn small" onClick={() => setHeading((h) => nudge(h, by))}>
              +{by}
            </button>
          ))}
        </div>
        <div class="dock-group" role="group" aria-label="Turn direction">
          {(['left', 'right', 'shortest'] as const).map((turn) => (
            <button type="button" class="btn small" onClick={() => choose(headingCommand(ac, heading, turn))}>
              {turn === 'left' ? 'Turn left' : turn === 'right' ? 'Turn right' : 'Shortest turn'}
            </button>
          ))}
        </div>
      </div>
    );
  } else if (row === 'level') {
    const choices = levelChoices(ac, airport, session.sim.qnh);
    rowContent = (
      <div class="dock-row" role="group" aria-label="Level">
        {back}
        <div class="dock-group" role="group" aria-label="Levels">
          {choices.map((cmd, i) =>
            cmd.type === 'altitude' ? (
              <button
                ref={i === 0 ? firstChoiceRef : undefined}
                type="button"
                class="btn small"
                aria-pressed={Math.round(ac.tgtAlt) === cmd.altitude}
                onClick={() => choose(cmd)}
              >
                {cmd.fl
                  ? `FL${String(Math.round(cmd.altitude / 100)).padStart(3, '0')}`
                  : `${cmd.altitude} ft`}
              </button>
            ) : null,
          )}
        </div>
      </div>
    );
  } else if (row === 'speed') {
    const choices = speedChoices(ac);
    rowContent = (
      <div class="dock-row" role="group" aria-label="Speed">
        {back}
        <div class="dock-group" role="group" aria-label="Speeds">
          {choices.map((cmd, i) => (
            <button
              ref={i === 0 ? firstChoiceRef : undefined}
              type="button"
              class="btn small"
              aria-pressed={
                cmd.type === 'speed'
                  ? ac.tgtIas === cmd.speed
                  : cmd.type === 'resumeSpeed' && ac.tgtIas === null
              }
              onClick={() => choose(cmd)}
            >
              {cmd.type === 'speed' ? `${cmd.speed} kt` : 'Resume speed'}
            </button>
          ))}
        </div>
      </div>
    );
  } else if (row === 'direct' || row === 'hold') {
    const choices = fixChoices(ac, airport, row);
    rowContent = (
      <div class="dock-row" role="group" aria-label={row === 'direct' ? 'Direct to' : 'Hold'}>
        {back}
        <div class="dock-group" role="group" aria-label={row === 'direct' ? 'Fixes' : 'Holding fixes'}>
          {choices.map((cmd, i) => (
            <button
              ref={i === 0 ? firstChoiceRef : undefined}
              type="button"
              class="btn small"
              aria-pressed={
                (row === 'direct' && ac.nav.mode === 'direct' && ac.nav.fix === cmd.fix) ||
                (row === 'hold' && ac.nav.mode === 'hold' && ac.nav.fix === cmd.fix)
              }
              onClick={() => choose(cmd)}
            >
              {cmd.fix}
            </button>
          ))}
        </div>
      </div>
    );
  }

  buttonsRef.current = [];
  return (
    <section class={`dock ${session.mode}`} aria-label="Instructions">
      {status}
      <div class="dock-middle">{middle}</div>
      {rowContent ? (
        rowContent
      ) : (
        <div class="dock-buttons" role="group" aria-label="Commands">
          {buttons.map((b, i) => (
            <button
              key={b.id}
              ref={(el) => {
                buttonsRef.current[i] = el;
                openerRefs.current[b.id] = el;
              }}
              type="button"
              class={`btn small${b.primary ? ' primary' : ''}`}
              disabled={b.disabled}
              title={b.disabled ? b.reason : b.title}
              onClick={() => pressMain(b)}
            >
              {b.label}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
