/** The radar game on a phone: the scope with one row on top, and everything else in tabs. The desktop has its own frame in App.tsx. */
import type { ComponentChild } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { approachName, runwayById } from '../core';
import { AIRPORT } from '../game/airport';
import type { LogEntry } from '../game/session';
import type { GameProps } from './App';
import { CommandDock } from './DockPanel';
import { HelpCard, TutorialCard } from './overlays';
import { RadioPanel, Strips } from './panels';
import { isTouch } from './phone';
import {
  PhoneBar,
  PhoneCall,
  PhoneMenu,
  PhoneTabs,
  callingBadge,
  initialPanel,
  latestCall,
  panelAfterTab,
  panelAfterTurn,
  usePhoneWide,
  type PhonePanel,
  type PhoneTab,
} from './phoneParts';
import { PriorityBanner } from './PriorityBanner';
import { ScopeView } from './ScopeView';

const SPEEDS = [1, 2, 4, 8];
const LEADER = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

export function PhoneRadar({
  game: p,
  title,
  realistic,
  talk,
  status,
  dialogs,
  onReplay,
}: {
  game: GameProps;
  title: string;
  realistic: boolean;
  talk: ComponentChild;
  /** PAUSED and the messages over the scope. */
  status: ComponentChild;
  dialogs: ComponentChild;
  onReplay?: (e: LogEntry) => void;
}) {
  const { session, settings } = p;
  const wide = usePhoneWide();
  const [panel, setPanel] = useState<PhonePanel>(() => initialPanel(wide, !!session.lesson));
  const [menuOpen, setMenuOpen] = useState(false);
  const wideRef = useRef(wide);
  wideRef.current = wide;
  useEffect(() => {
    setPanel(initialPanel(wideRef.current, !!session.lesson));
    setMenuOpen(false);
  }, [session]);
  useEffect(() => {
    setPanel((cur) => panelAfterTurn(cur, wide, !!session.lesson));
  }, [wide, session.lesson]);
  const call = latestCall(session.log, session.radio);
  const activeTab: string | null =
    panel === 'help' ? 'phrases' : panel === 'none' ? (session.lesson ? 'lesson' : null) : panel;
  const tabs: PhoneTab[] = [];
  if (session.lesson && !session.finished) tabs.push({ id: 'lesson', label: 'Lesson' });
  tabs.push({
    id: 'aircraft',
    label: 'Aircraft',
    badge: callingBadge(session.sim.aircraft, session.mine, (cs) => session.waitingSince(cs) === null),
  });
  tabs.push({ id: 'radio', label: 'Radio' });
  if (realistic) {
    if (!session.lesson && session.mode === 'beginner') tabs.push({ id: 'phrases', label: 'Phrases' });
  } else tabs.push({ id: 'phrases', label: 'Instruct' });
  const chooseTab = (id: string) => {
    const target: PhonePanel = id === 'phrases' ? 'help' : id === 'aircraft' || id === 'radio' ? id : 'none';
    setPanel(panelAfterTab(panel, target, wide));
  };
  const closeUpright = () => {
    if (!wide) setPanel('none');
  };
  const insertPhrase = (text: string) => {
    p.setDraft(text);
    if (!wide) setPanel('none');
    if (!isTouch()) p.inputRef.current?.focus();
  };
  const wind = session.sim.env.wind;
  const windText = wind.speed === 0 ? 'Calm' : `${String(wind.dir).padStart(3, '0')}/${wind.speed}`;
  const left = session.remainingSec;
  const menu = menuOpen && (
    <PhoneMenu onClose={() => setMenuOpen(false)}>
      <div class="phone-menu-head">
        <h2>Menu</h2>
      </div>
      <div class="phone-menu-facts mono">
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
        <div>
          <span class="dim">Wind </span>
          {windText}
        </div>
        <div>
          <span class="dim">QNH </span>
          {session.sim.qnh}
        </div>
        <div>
          <span class="dim">Traffic </span>
          {session.sim.aircraft.length}
        </div>
        <div>
          <span class="dim">Landed </span>
          {session.stats.landed}
        </div>
        <div>{session.mode === 'pro' ? 'Pro' : 'Beginner'}</div>
      </div>
      <div class="phone-menu-actions">
        <button
          type="button"
          class="btn"
          onClick={() => {
            setMenuOpen(false);
            p.onLearn();
          }}
        >
          Learn
        </button>
        <button
          type="button"
          class="btn"
          onClick={() => {
            setMenuOpen(false);
            p.setShowSettings(true);
          }}
        >
          Settings
        </button>
        <div class="seg" role="group" aria-label="Display mode">
          {(['modern', 'realistic'] as const).map((d) => (
            <button
              type="button"
              key={d}
              aria-pressed={settings.display === d}
              onClick={() => p.patch({ display: d })}
            >
              {d === 'modern' ? 'Modern' : 'Realistic'}
            </button>
          ))}
        </div>
        <button
          type="button"
          class="btn"
          onClick={() => {
            setMenuOpen(false);
            session.finish();
          }}
        >
          End
        </button>
      </div>
      <div class="phone-menu-legend">
        <h2>Scope legend</h2>
        <ul>
          <li>
            <i style="background:var(--blue)" /> Selected / heard
          </li>
          <li>
            <i style="background:var(--green)" /> Established{' '}
            {approachName(runwayById(AIRPORT, AIRPORT.config.landing))}
          </li>
          <li>
            <i style="background:var(--amber)" /> Conflict
          </li>
          <li>
            <i style="border-top:1px dashed var(--dim)" /> Cleared route
          </li>
          <li>▼ Departure</li>
        </ul>
      </div>
      {realistic && (
        <div class="phone-menu-options">
          <h2>Display</h2>
          <div class="phone-menu-grid">
            <button
              type="button"
              class="btn small"
              onClick={() => p.setDcb({ ...p.dcb, rr: p.dcb.rr === 10 ? 5 : 10 })}
            >
              Range rings {p.dcb.rr}
            </button>
            <button
              type="button"
              class="btn small"
              aria-pressed={p.dcb.maps}
              onClick={() => p.setDcb({ ...p.dcb, maps: !p.dcb.maps })}
            >
              Maps
            </button>
            <button
              type="button"
              class="btn small"
              onClick={() => p.setDcb({ ...p.dcb, brite: p.dcb.brite <= 0.5 ? 1 : p.dcb.brite - 0.25 })}
            >
              Brightness {Math.round(p.dcb.brite * 100)}
            </button>
            <button
              type="button"
              class="btn small"
              onClick={() => p.setDcb({ ...p.dcb, leaderDir: (p.dcb.leaderDir + 1) % 8 })}
            >
              Leader {LEADER[p.dcb.leaderDir % 8]}
            </button>
            <button
              type="button"
              class="btn small"
              onClick={() => p.setDcb({ ...p.dcb, charSize: p.dcb.charSize >= 16 ? 10 : p.dcb.charSize + 2 })}
            >
              Characters {p.dcb.charSize}
            </button>
          </div>
        </div>
      )}
    </PhoneMenu>
  );
  return (
    <div class={`app phone-game${realistic ? ' realistic' : ''}`} data-panel={panel}>
      <PhoneBar
        paused={session.paused}
        speed={session.speed}
        speeds={SPEEDS}
        setPaused={(v) => session.setPaused(v)}
        setSpeed={(v) => session.setSpeed(v)}
        menuOpen={menuOpen}
        onMenu={() => setMenuOpen((v) => !v)}
      >
        <span>
          Score{' '}
          <b style={{ color: session.score < 0 ? 'var(--red)' : 'var(--green)' }}>
            {session.score.toLocaleString('en')}
          </b>
        </span>
        <span>QNH {session.sim.qnh}</span>
      </PhoneBar>
      <div class="body">
        <Strips session={session} onPick={realistic ? closeUpright : () => setPanel('help')} />
        <main class="scope">
          <h1 class="sr-only">{title}</h1>
          <ScopeView
            session={session}
            realistic={realistic}
            dcb={p.dcb}
            range={p.range}
            recenter={p.recenter}
            onCycleRange={p.onCycleRange}
            onToggleHeadings={() => p.patch({ showHeadings: !settings.showHeadings })}
            onToggleKey={() => p.patch({ showKey: !settings.showKey })}
          />
          {!realistic && !session.finished && <PriorityBanner session={session} />}
          {status}
        </main>
        <RadioPanel session={session} settings={settings} onReplay={onReplay} />
        {(!realistic || (!session.lesson && session.mode === 'beginner')) && (
          <div class="phone-help">
            {realistic ? (
              <HelpCard session={session} onInsert={insertPhrase} />
            ) : (
              <CommandDock
                session={session}
                phone
                onSent={() => {
                  if (!wide) setPanel('none');
                }}
              />
            )}
          </div>
        )}
      </div>
      {session.lesson && !session.finished && (
        <div class="phone-lesson">
          <TutorialCard session={session} voice={p.voice.state} onInsert={insertPhrase} />
        </div>
      )}
      <PhoneCall call={call} onOpen={() => setPanel('radio')} />
      <PhoneTabs tabs={tabs} active={activeTab} onSelect={chooseTab} />
      {talk}
      {menu}
      {dialogs}
    </div>
  );
}
