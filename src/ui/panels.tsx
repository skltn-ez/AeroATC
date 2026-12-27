import type { ComponentChild } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { approachName, dist, isOnGround, priorityTag, runwayById, runwayFrame, type Aircraft } from '../core';
import { AIRPORT } from '../game/airport';
import type { LogEntry, Session } from '../game/session';
import type { Settings } from '../game/settings';
import { RULE_TEXT, chip } from '../phraseology/phrases';
import type { ParseResult } from '../phraseology/parser';
import type { VoiceState } from '../speech/voice';
import { sounds } from '../sound/sounds';
import { answerBadge, arrivalOrder, moveStrip, showConfidence } from './attention';
import { hhmmss } from './hooks';
import { pttText } from './pttText';
import { touchText } from './touchText';
import { isTouch, usePhone } from './phone';
import { MicIcon } from './phoneParts';

const EXAMPLE_CS = AIRPORT.airlines.some((a) => a.icao === 'KLM')
  ? 'KLM1426'
  : `${AIRPORT.airlines[0]!.icao}426`;
const AP_NAME = approachName(runwayById(AIRPORT, AIRPORT.config.landing));

const Icon = ({ d, size = 14 }: { d: string; size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2.2"
    aria-hidden="true"
  >
    <path d={d} />
  </svg>
);

// ------------------------------------------------------------------ top bar

interface TopBarProps {
  session: Session;
  settings: Settings;
  onDisplay: (d: Settings['display']) => void;
  onSettings: () => void;
  onLearn: () => void;
  onEnd: () => void;
}

/** Another unit's frequency, on a strip. */
const COMMS_LABEL: Record<string, string> = {
  app: 'APP',
  tower: 'TWR',
  radar: 'RADAR',
  ground: 'GND',
  departure: 'DEP',
};
/** Tower strips: where an aircraft on the ground is. */
const GROUND_WHERE: Partial<Record<Aircraft['nav']['mode'], string>> = {
  holding: 'HOLDING',
  lineup: 'LINED UP',
  takeoff: 'ROLLING',
  rollout: 'ROLLOUT',
  taxi: 'TAXI',
};

export function TopBar({ session, settings, onDisplay, onSettings, onLearn, onEnd }: TopBarProps) {
  const f = session.station;
  const left = session.remainingSec;
  const speeds = [1, 2, 4, 8];
  return (
    <header class={`topbar ${session.role === 'tower' ? 'topbar-tower' : 'topbar-radar'}`}>
      <div class="brand">
        <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3 L19.5 20 L12 15.5 L4.5 20 Z" fill="var(--amber)" />
        </svg>
        <span class="brand-name">{f.name}</span>
        <span class="mono dim">
          {AIRPORT.icao} · {{ approach: 'APP', tower: 'TWR', ground: 'GND' }[session.role]} {f.mhz}
        </span>
      </div>
      <div class="seg" role="group" aria-label="Display mode">
        {(['modern', 'realistic'] as const).map((d) => (
          <button type="button" key={d} aria-pressed={settings.display === d} onClick={() => onDisplay(d)}>
            {d === 'modern' ? 'Modern' : 'Realistic'}
          </button>
        ))}
      </div>
      <span class="chip" title={session.mode === 'pro' ? 'Professional rules' : 'Beginner rules'}>
        {session.mode === 'pro' ? 'PRO' : 'BEGINNER'}
      </span>
      <div class="spacer" />
      <div class="stats mono">
        <div>
          <span class="dim">UTC </span>
          {session.clock}
        </div>
        {left !== null && (
          <div>
            <span class="dim">Left </span>
            {Math.floor(left / 60)}:{String(Math.floor(left % 60)).padStart(2, '0')}
          </div>
        )}
        <div title="Surface wind (degrees / knots)">
          <span class="dim">Wind </span>
          {session.sim.env.wind.speed === 0
            ? 'Calm'
            : `${String(session.sim.env.wind.dir).padStart(3, '0')}/${session.sim.env.wind.speed}`}
        </div>
        <div>
          <span class="dim">QNH </span>
          {session.sim.qnh}
        </div>
        {/* tower: traffic counts are on the desk, visibility and cloud on the view's weather button */}
        {session.role !== 'tower' && (
          <div>
            <span class="dim">Traffic </span>
            {session.sim.aircraft.length}
          </div>
        )}
        <div>
          <span class="dim">Landed </span>
          {session.stats.landed}
        </div>
        <div>
          <span class="dim">Score </span>
          <span style={{ color: session.score < 0 ? 'var(--red)' : 'var(--green)' }}>
            {session.score.toLocaleString('en')}
          </span>
        </div>
      </div>
      <div class="topbar-actions">
        <button
          type="button"
          class="btn"
          aria-label={session.paused ? 'Resume' : 'Pause'}
          aria-pressed={session.paused}
          onClick={() => session.setPaused(!session.paused)}
        >
          <Icon d={session.paused ? 'M7 4l13 8-13 8z' : 'M8 5v14M16 5v14'} />
        </button>
        <button
          type="button"
          class="btn mono"
          aria-label={touchText(`Simulation speed ${session.speed} times. Click to change.`)}
          onClick={() => session.setSpeed(speeds[(speeds.indexOf(session.speed) + 1) % speeds.length]!)}
        >
          {session.speed}×
        </button>
        <button type="button" class="btn" onClick={onLearn} title="Phraseology and procedures reference">
          Learn
        </button>
        <button type="button" class="btn" onClick={onSettings}>
          Settings
        </button>
        <button type="button" class="btn" onClick={onEnd}>
          End
        </button>
      </div>
    </header>
  );
}

// ------------------------------------------------------------------ strips

function etaMin(ac: Readonly<Aircraft>, session: Session): number {
  const rwy = session.sim.env.landing;
  const nm = ac.nav.mode === 'loc' ? runwayFrame(ac.pos, rwy).along : dist(ac.pos, rwy.pos) + 8;
  return Math.max(0, Math.round((nm / Math.max(ac.gs, 120)) * 60));
}

export function Strips({
  session,
  top,
  onPick,
}: {
  session: Session;
  top?: ComponentChild;
  onPick?: () => void;
}) {
  // Manual order (drag or Alt+arrows); aircraft the player has not placed follow in ETA order.
  const [order, setOrder] = useState<number[]>([]);
  // a new session counts its aircraft from 1 again, so the old order would land on the wrong ones
  useEffect(() => setOrder([]), [session]);
  const dragId = useRef<number | null>(null);
  const all = session.sim.aircraft;
  // Tower keeps a landed arrival's strip until it has vacated
  const arrivals = all.filter((a) => a.kind === 'arrival' && (session.role === 'tower' || !isOnGround(a)));
  const departures = all.filter((a) => a.kind === 'departure');
  const items = arrivals.map((a) => {
    const since = session.prioritySince(a.callsign);
    return { id: a.id, eta: etaMin(a, session), pinned: since };
  });
  const { normal, shown } = arrivalOrder(items, order);
  const byId = new Map(arrivals.map((a) => [a.id, a]));
  const sorted = shown.map((id) => byId.get(id)).filter((a): a is Readonly<Aircraft> => a !== undefined);
  const pinnedSet = new Set(items.filter((it) => it.pinned !== null).map((it) => it.id));
  const alerts = new Set(session.sim.conflicts.flatMap((c) => [c.a, c.b]));

  const move = (id: number, toIndex: number) => {
    setOrder(moveStrip(normal, shown, id, toIndex, pinnedSet));
    sounds.click();
  };

  const strip = (ac: Readonly<Aircraft>, n: number | null) => {
    const est = ac.nav.mode === 'loc';
    const waiting = session.waitingSince(ac.callsign);
    const answer = answerBadge(waiting, session.sim.time);
    const pinned = n !== null && pinnedSet.has(ac.id);
    const cls = [
      'strip',
      session.selectedId === ac.id ? 'selected' : est ? 'est' : alerts.has(ac.id) ? 'alert' : '',
      ac.comms === 'none' ? 'pending' : '',
      answer ? 'wait' : '',
      ac.priority ? 'priority' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const where =
      session.role === 'tower' && GROUND_WHERE[ac.nav.mode]
        ? GROUND_WHERE[ac.nav.mode]
        : ac.kind === 'departure'
          ? ac.route
          : est
            ? AP_NAME
            : ac.nav.mode === 'hold'
              ? `HOLD ${ac.nav.fix}`
              : ac.nav.mode === 'direct'
                ? ac.nav.fix
                : `HDG ${String(ac.tgtHdg).padStart(3, '0')}`;
    const status =
      ac.comms === 'none'
        ? ac.kind === 'departure'
          ? 'departing'
          : 'inbound'
        : ac.comms !== session.mine
          ? COMMS_LABEL[ac.comms]
          : ac.landClear || ac.takeoffClear
            ? 'CLR'
            : null;
    const waitSeconds = waiting === null ? 0 : Math.max(0, session.sim.time - waiting);
    const waitingLabel =
      waiting !== null
        ? `, needs an answer${waitSeconds > 30 ? `, ${Math.floor(waitSeconds / 60)}:${String(Math.floor(waitSeconds % 60)).padStart(2, '0')}` : ''}`
        : '';
    return (
      <button
        type="button"
        key={ac.id}
        class={cls}
        draggable={n !== null && !pinned && !isTouch()}
        aria-pressed={session.selectedId === ac.id}
        aria-label={`${ac.callsign}, ${ac.type}, ${where}, ${Math.round(ac.alt / 100) * 100} feet${waitingLabel}${!answer && status ? ', ' + status : ''}`}
        onClick={() => {
          session.select(ac.id);
          onPick?.();
        }}
        onDragStart={() => (dragId.current = ac.id)}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (dragId.current !== null && n !== null) move(dragId.current, n - 1);
          dragId.current = null;
        }}
        onKeyDown={(e) => {
          if (n === null || pinned || !e.altKey) return;
          if (e.key === 'ArrowUp') move(ac.id, n - 2);
          if (e.key === 'ArrowDown') move(ac.id, n);
        }}
      >
        {n !== null && <span class="n">{pinned ? '!' : n}</span>}
        <span class="col">
          <span class="row">
            <span class="cs">{ac.callsign}</span>
            {ac.priority && <span class="prio">{priorityTag(ac.priority)}</span>}
            {answer ? (
              <span class="answer">{answer}</span>
            ) : (
              <span class="dim">
                {status ??
                  (ac.kind === 'arrival' ? `+${etaMin(ac, session)}` : isOnGround(ac) ? '' : 'airborne')}
              </span>
            )}
          </span>
          <span class="row sub cols">
            <span>
              {ac.type}/{ac.perf.wake}
            </span>
            <span>{where}</span>
            <span>
              {ac.kind === 'departure' ? '↑ ' : ''}
              {
                ac.tgtAlt > AIRPORT.transitionAltitudeFt
                  ? String(Math.round(ac.tgtAlt / 100)).padStart(3, '0')
                  : Math.round(ac.tgtAlt / 100) * 100 /* on the glideslope the target is not a round number */
              }
            </span>
          </span>
        </span>
        {n !== null && !pinned && (
          <svg width="10" height="16" viewBox="0 0 10 16" fill="var(--dim)" aria-hidden="true">
            <circle cx="2" cy="3" r="1.4" />
            <circle cx="8" cy="3" r="1.4" />
            <circle cx="2" cy="8" r="1.4" />
            <circle cx="8" cy="8" r="1.4" />
            <circle cx="2" cy="13" r="1.4" />
            <circle cx="8" cy="13" r="1.4" />
          </svg>
        )}
      </button>
    );
  };

  return (
    <aside class="left" aria-label="Flight strips">
      {top}
      <div class="panel-title">
        <span>ARRIVAL SEQUENCE</span>
        <span>RWY {AIRPORT.config.landing}</span>
      </div>
      <div class="strips" title={touchText('Drag to reorder, or focus a strip and press Alt+Up / Alt+Down')}>
        {sorted.map((ac, i) => strip(ac, i + 1))}
        {!sorted.length && (
          <span class="dim" style="padding:4px 6px">
            No arrivals yet.
          </span>
        )}
      </div>
      <div class="panel-title" style="padding-top:18px">
        <span>DEPARTURES</span>
        <span>RWY {AIRPORT.config.departure}</span>
      </div>
      <div class="strips" style="padding-bottom:16px">
        {departures.map((ac) => strip(ac, null))}
        {!departures.length && (
          <span class="dim" style="padding:4px 6px">
            {session.role === 'tower' ? 'None waiting.' : 'None airborne.'}
          </span>
        )}
      </div>
    </aside>
  );
}

// ------------------------------------------------------------------ radio panel

const TONE_ICON = { info: 'ℹ', good: '✓', warn: '!', bad: '✕' } as const;
const TONE_COLOR = {
  info: 'var(--dim)',
  good: 'var(--green)',
  warn: 'var(--amber)',
  bad: 'var(--red)',
} as const;

function Entry({
  e,
  verbosity,
  reveal,
  onReplay,
}: {
  e: LogEntry;
  verbosity: Settings['feedback'];
  reveal: boolean;
  onReplay?: (e: LogEntry) => void;
}) {
  if (e.kind === 'system')
    return (
      <div class="entry system" style={{ color: TONE_COLOR[e.tone] }}>
        <span>
          <b aria-hidden="true">{TONE_ICON[e.tone]}</b> {e.text}
        </span>
      </div>
    );
  if (e.kind === 'pilot') {
    const flagged = e.rb === 'caught' || (reveal && e.rb === 'missed');
    return (
      <div class={`entry ${flagged ? 'rberr' : 'pilot'}${e.priority ? ' prio-call' : ''}`}>
        <div class="meta">
          <span class="who">{e.callsign}</span>
          <span>{hhmmss(e.time)}</span>
        </div>
        <div>{e.text}</div>
        {e.rb === 'ok' && <div class="ok">✓ Readback correct</div>}
        {flagged && (
          <div class="note" style="font-weight:600">
            {e.rb === 'caught' ? 'Readback error caught' : 'Readback error missed'}: {e.detail}
          </div>
        )}
        {onReplay && (
          <button type="button" class="btn small" style="align-self:flex-start" onClick={() => onReplay(e)}>
            ▶ Play again
          </button>
        )}
      </div>
    );
  }
  const shown = e.issues.filter(
    (i) =>
      i.rule !== 'unknown-words' &&
      (verbosity === 'all' || (verbosity === 'errors' && i.severity !== 'info')),
  );
  const missed = e.issues.find((i) => i.rule === 'unknown-words');
  const errors = e.issues.filter((i) => i.severity === 'error');
  return (
    <div class="entry you">
      <div class="meta">
        <span>
          <span class="who">YOU</span>
          {e.source === 'button' && <span class="by-button">by button</span>}
        </span>
        <span>{hhmmss(e.time)}</span>
      </div>
      <div style={e.understood ? undefined : { color: 'var(--dim)' }}>{e.text}</div>
      {(e.callsign || e.chips.length > 0) && (
        <div class="chips">
          {e.callsign && <span class="chip cs">{e.callsign}</span>}
          {e.chips.map((c) => (
            <span class="chip">{c}</span>
          ))}
        </div>
      )}
      {!e.understood && errors.map((i) => <div class="note error">✕ {RULE_TEXT[i.rule] ?? i.rule}</div>)}
      {e.understood && missed && verbosity !== 'off' && (
        <div class={`note ${missed.severity}`}>
          {missed.severity === 'warn'
            ? `! The clearance was not understood (“${missed.said}”). Say it again.`
            : `· Not understood, ignored: “${missed.said}”`}
        </div>
      )}
      {e.understood && !e.issues.length && e.source !== 'button' && verbosity !== 'off' && (
        <div class="ok">✓ Standard phraseology</div>
      )}
      {e.understood &&
        shown.map((i) => (
          <div class={`note ${i.severity}`}>
            {i.severity === 'warn' ? '! ' : '· '}
            {RULE_TEXT[i.rule] ?? i.rule}
          </div>
        ))}
      {e.understood && shown.length > 0 && e.expected && (
        <div class="note info">
          ICAO: <span class="mono">“{e.expected}”</span>
        </div>
      )}
    </div>
  );
}

export function RadioPanel({
  session,
  settings,
  onReplay,
}: {
  session: Session;
  settings: Settings;
  onReplay?: (e: LogEntry) => void;
}) {
  const r = session.radio;
  const tx = r.playerKeyed ? 'me' : r.current ? 'busy' : '';
  return (
    <aside class="right" aria-label="Radio">
      <div class="radio-head">
        <div class="panel-title">
          <span>RADIO</span>
          <span class="mono" style="color:var(--text2);letter-spacing:0">
            {session.station.mhz}
          </span>
        </div>
        <div class={`tx ${tx}`} role="status" aria-live="polite">
          <span class="dot" />
          {r.playerKeyed ? (
            <span>
              <b class="mono">YOU</b> <span class="dim">transmitting</span>
            </span>
          ) : r.current ? (
            <span>
              <b class="mono">{r.current.from}</b> <span class="dim">transmitting</span>
            </span>
          ) : (
            <span class="dim">Frequency clear{r.waiting ? ` · ${r.waiting} waiting` : ''}</span>
          )}
        </div>
        <div class="handoffs" aria-label="Hand-off frequencies">
          {session.handoffs.map((f) => (
            <span key={f.mhz + f.short}>
              <span class="dim">{f.short}</span> <b class="mono">{f.mhz}</b>
            </span>
          ))}
        </div>
        {r.current && !r.playerKeyed && session.mode === 'pro' && (
          <div class="dim" style="font-size:12px">
            Frequency busy: you'll block {r.current.from} if you transmit now.
          </div>
        )}
      </div>
      <div class="log" aria-label="Radio log" tabIndex={0}>
        {[...session.log].reverse().map((e) => (
          <Entry
            key={e.id}
            e={e}
            verbosity={settings.feedback}
            reveal={session.finished || !!session.scenario.drill}
            onReplay={e.kind === 'pilot' ? onReplay : undefined}
          />
        ))}
        {!session.log.length && <span class="dim">Transmissions will appear here.</span>}
      </div>
    </aside>
  );
}

// ------------------------------------------------------------------ push-to-talk bar

interface PttProps {
  session: Session;
  voice: VoiceState;
  draft: string;
  setDraft: (s: string) => void;
  inputRef: { current: HTMLInputElement | null };
  onPttDown: () => void;
  onPttUp: () => void;
  onEnableVoice: () => void;
  /** The game decides: the tower stays on its computer layout even on a phone. */
  phone?: boolean;
}

const VOICE_LABEL: Record<VoiceState['status'], string> = {
  off: 'VOICE OFF',
  loading: 'LOADING VOICE MODEL',
  ready: 'READY',
  recording: 'LISTENING',
  transcribing: 'TRANSCRIBING',
  error: 'VOICE ERROR',
};

export function PttBar({
  session,
  voice,
  draft,
  setDraft,
  inputRef,
  onPttDown,
  onPttUp,
  onEnableVoice,
  phone: phoneProp,
}: PttProps) {
  const [preview, setPreview] = useState<ParseResult | null>(null);
  const warning = preview ? session.warning(preview) : null;
  const live = voice.status === 'recording' || voice.status === 'transcribing';
  const text = live ? voice.partial : draft;
  useEffect(() => {
    if (!text.trim()) {
      setPreview(null);
      if (session.heardId !== null) session.hear('');
      return;
    }
    // Typed text may omit the callsign when an aircraft is selected; speech may not.
    const r = session.hear(text, !live);
    setPreview(
      live || r.callsign
        ? r
        : { ...r, callsign: session.selected?.comms === session.mine ? session.selected.callsign : null },
    );
  }, [text, live]);

  // sent transmissions, newest last: Up / Down recall them (the unsent draft comes back past the newest)
  const history = useRef<{ list: string[]; i: number; draft: string }>({ list: [], i: -1, draft: '' });
  const submit = (e: Event) => {
    e.preventDefault();
    if (!draft.trim()) return;
    session.transmit(draft, 'typed');
    const h = history.current;
    if (h.list.at(-1) !== draft) h.list = [...h.list, draft].slice(-50);
    h.i = -1;
    setDraft('');
  };
  const recall = (step: 1 | -1) => {
    const h = history.current;
    const i = Math.max(-1, Math.min(h.list.length - 1, h.i + step));
    if (i === h.i) return;
    if (h.i === -1) h.draft = draft;
    h.i = i;
    setDraft(i === -1 ? h.draft : h.list[h.list.length - 1 - i]!);
  };
  const lastYou = [...session.log]
    .reverse()
    .find((e): e is Extract<LogEntry, { kind: 'you' }> => e.kind === 'you');
  const confVisible = showConfidence(
    voice.status,
    draft,
    lastYou ? { source: lastYou.source, time: lastYou.time } : undefined,
    session.sim.time,
  );
  const confCallsign = live ? preview?.callsign : lastYou?.callsign;
  const confValue = confCallsign ? (live ? (preview?.confidence ?? 0) : (lastYou?.confidence ?? 0)) : 0;
  const micClass = `mic ${voice.status === 'recording' ? 'live' : voice.status === 'ready' || voice.status === 'transcribing' ? 'ready' : ''}`;
  const layoutPhone = usePhone();
  const phone = phoneProp ?? layoutPhone;
  const hasText = text.trim().length > 0;
  const voiceState = (
    <span
      class="ptt-state"
      style={
        voice.status === 'error'
          ? { color: 'var(--red)' }
          : voice.status === 'off'
            ? { color: 'var(--dim)' }
            : undefined
      }
    >
      {VOICE_LABEL[voice.status]}
    </span>
  );
  const voiceLine = (
    <>
      {voiceState}
      {voice.status === 'loading' && (
        <span
          class="progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(voice.progress * 100)}
        >
          <div style={{ width: `${voice.progress * 100}%` }} />
        </span>
      )}
      <span>
        {pttText(
          touchText(
            voice.message ??
              (voice.status === 'off'
                ? 'click the mic to enable voice · press Enter to type'
                : voice.status === 'ready'
                  ? 'hold Space to talk · press Enter to type'
                  : ''),
          ),
          session.settings.pttKey,
        )}
      </span>
    </>
  );
  const previewChips = (
    <>
      {preview?.callsign && <span class="chip cs">{preview.callsign} ✓</span>}
      {preview?.ambiguous && <span class="chip hint">callsign unclear</span>}
      {preview?.commands.map((c) => (
        <span class="chip">{chip(c, AP_NAME)}</span>
      ))}
      {preview && preview.callsign && !preview.commands.length && (
        <span class="chip hint">+ instruction?</span>
      )}
      <span role="status" aria-live="polite">
        {warning && <span class="chip warn">⚠ {warning}</span>}
      </span>
    </>
  );
  const input = (
    <input
      ref={inputRef}
      class="cmd-input"
      type="text"
      value={draft}
      onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') (e.target as HTMLInputElement).blur();
        else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          recall(e.key === 'ArrowUp' ? 1 : -1);
        }
      }}
      placeholder={
        session.lesson?.steps[session.lessonStep]?.say ??
        `${session.selected?.callsign ?? EXAMPLE_CS}, ${
          session.role !== 'tower'
            ? 'turn left heading 270'
            : session.selected?.kind === 'departure'
              ? `runway ${AIRPORT.config.departure}, line up and wait`
              : `runway ${AIRPORT.config.landing}, cleared to land`
        }`
      }
      aria-label={touchText('Type a transmission and press Enter to send. Up and Down recall earlier ones.')}
      autocomplete="off"
      spellcheck={false}
      enterkeyhint={phone ? 'send' : undefined}
    />
  );
  const mic = (
    <button
      type="button"
      class={phone ? `${micClass} phone-mic` : micClass}
      aria-label={pttText(
        touchText(voice.status === 'off' ? 'Enable voice input' : 'Push to talk (hold Space)'),
        session.settings.pttKey,
      )}
      aria-pressed={voice.status === 'recording'}
      onPointerDown={(e) => {
        if (voice.status === 'off' || voice.status === 'error') return onEnableVoice();
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        onPttDown();
      }}
      onPointerUp={() => voice.status === 'recording' && onPttUp()}
      onPointerCancel={() => voice.status === 'recording' && onPttUp()}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
          e.preventDefault();
          if (voice.status === 'off' || voice.status === 'error') onEnableVoice();
          else onPttDown();
        }
      }}
      onKeyUp={(e) => (e.key === 'Enter' || e.key === ' ') && voice.status === 'recording' && onPttUp()}
      onContextMenu={phone ? (e) => e.preventDefault() : undefined}
    >
      <MicIcon size={22} />
    </button>
  );
  if (phone) {
    return (
      <footer class="pttbar">
        <div class="ptt-mid">
          <div class="ptt-line" role="status" aria-live="polite">
            {hasText && voice.status !== 'loading' && voice.status !== 'error' ? (
              <>
                {voice.status !== 'off' && voiceState}
                <div class="phone-preview">{previewChips}</div>
              </>
            ) : (
              voiceLine
            )}
          </div>
          {live ? (
            <div class="transcript">
              {voice.partial || <span class="dim">…</span>}
              <span style="color:var(--blue)">▍</span>
            </div>
          ) : (
            <form onSubmit={submit}>
              {input}
              {draft.trim() && (
                <button type="submit" class="btn primary phone-send">
                  Send
                </button>
              )}
            </form>
          )}
        </div>
        {mic}
      </footer>
    );
  }
  return (
    <footer class="pttbar">
      {mic}
      <div class="ptt-mid">
        <div class="ptt-line" role="status" aria-live="polite">
          {voiceLine}
        </div>
        {live ? (
          <div class="transcript">
            {voice.partial || <span class="dim">…</span>}
            <span style="color:var(--blue)">▍</span>
          </div>
        ) : (
          <form onSubmit={submit}>{input}</form>
        )}
      </div>
      <div class="chips" style="font-size:12px;align-items:center;max-width:340px">
        {previewChips}
      </div>
      {confVisible && (
        <div class="conf" aria-label="Callsign confidence">
          <span>Confidence</span>
          <div class="bar">
            <div style={{ width: `${Math.round(confValue * 100)}%` }} />
          </div>
          <span class="mono" style="color:var(--text2)">
            {confCallsign ? `${Math.round(confValue * 100)}%` : '—'}
          </span>
        </div>
      )}
    </footer>
  );
}
