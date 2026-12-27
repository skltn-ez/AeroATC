import type { ComponentChild, JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { scenariosFor, type Scenario } from '../game/scenarios';
import { AIRPORT, bestKey } from '../game/airport';
import { Session, type LogEntry } from '../game/session';
import { DEFAULT_SETTINGS, load, save, type Settings } from '../game/settings';
import { DEFAULT_DCB } from '../render/realistic/scope';
import { Tts } from '../speech/tts';
import { webGpuHint } from '../speech/voice';
import { sounds } from '../sound/sounds';
import { VoiceInput } from '../speech/voiceInput';
import { useSession, useWide } from './hooks';
import { asrFor } from '../speech/models';
import { Learn } from './learn';
import { Debrief, HelpCard, SettingsDialog, TutorialCard } from './overlays';
import { Menu } from './Menu';
import type { GroundStart, Progress } from './menuModel';
import { PttBar, RadioPanel, Strips, TopBar } from './panels';
import { PriorityBanner } from './PriorityBanner';
import { CommandDock, type DockControl } from './DockPanel';
import { RealisticChrome, RealisticDcb, RealisticLog } from './realistic';
import { ScopeView } from './ScopeView';
import { TowerView } from './TowerView';
import { asrPrompt } from '../speech/prompt';
import { isPhoneDevice, usePhone } from './phone';
import { applyTheme } from './themes';
import { PhoneRadar } from './phoneRadar';

export const APP_NAME = 'AeroATC';
const RANGES = [40, 60, 20];
/** Learn screen voice: VCTK p225 (English, female), the clearest in a Whisper listening test (DECISIONS.md). */
const LEARN_VOICE = 6;

const isTextField = (el: EventTarget | null) =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;

export function App() {
  const [settings, setSettings] = useState<Settings>(() => load('settings', DEFAULT_SETTINGS));
  const [progress, setProgress] = useState<Progress>(() => load('progress', { lessons: [], best: {} }));
  const [session, setSession] = useState<Session | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showLearn, setShowLearn] = useState(false);
  const [showGround, setShowGround] = useState(false);
  const [groundStart, setGroundStart] = useState<GroundStart | null>(null);
  const [GroundComp, setGroundComp] = useState<
    | ((p: {
        settings: Settings;
        voice: VoiceInput;
        tts: Tts;
        onSettings: () => void;
        onEnableVoice: () => void;
        onClose: () => void;
        start?: GroundStart;
      }) => JSX.Element)
    | null
  >(null);
  const openGround = (start?: GroundStart) => {
    setGroundStart(start ?? null);
    setShowGround(true);
    if (!GroundComp)
      void import('./GroundMapPage').then(
        (m) => setGroundComp(() => m.GroundMapPage),
        () => setShowGround(false), // offline: back to the menu
      );
  };
  const [draft, setDraft] = useState('');
  const [range, setRange] = useState(() =>
    AIRPORT.airspace.poly.some((p) => Math.hypot(p.x, p.y) > 45) ? 60 : 40,
  );
  const [recenter, setRecenter] = useState(0);
  const [dcb, setDcb] = useState(DEFAULT_DCB);
  const [, bump] = useState(0);
  // a new session waits, paused, while the pilot voices download (no robotic browser voice first)
  const [voiceWait, setVoiceWait] = useState<Session | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dockControl = useRef<DockControl | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const voice = useMemo(() => new VoiceInput(), []);
  const tts = useMemo(() => new Tts(() => settingsRef.current), []);
  useEffect(() => {
    voice.onChange = tts.onChange = () => bump((v) => v + 1);
  }, [voice, tts]);

  const patch = (p: Partial<Settings>) => {
    const next = { ...settingsRef.current, ...p };
    if (p.asr !== undefined) next.asrChosen = true;
    setSettings(next);
    save('settings', next);
    if (p.theme !== undefined) applyTheme(p.theme);
    if (session) session.settings = next;
    if (p.voice === true || (p.asr && next.voice)) {
      voice.disable();
      void voice.enable(next);
    } else if (p.voice === false) voice.disable();
    if (p.tts === 'piper') tts.unlock();
    if (p.sfxVolume !== undefined) sounds.setVolume(p.sfxVolume);
  };

  const stopWaiting = () => {
    voiceWait?.setPaused(false);
    setVoiceWait(null);
  };
  useEffect(() => {
    if (!voiceWait || (voiceWait === session && tts.state.status === 'loading')) return;
    if (voiceWait === session) voiceWait.setPaused(false);
    setVoiceWait(null);
  });

  // menu ambience, if turned on: browsers only allow audio after a click or key, so start on the first one
  useEffect(() => {
    if (session || showGround || !settings.menuSound) return;
    const go = () => {
      sounds.setVolume(settingsRef.current.sfxVolume);
      sounds.unlock();
      sounds.menu(true);
    };
    if (navigator.userActivation?.hasBeenActive) go();
    addEventListener('pointerdown', go, { once: true });
    addEventListener('keydown', go, { once: true });
    return () => {
      removeEventListener('pointerdown', go);
      removeEventListener('keydown', go);
      sounds.menu(false);
    };
  }, [session, showGround, settings.menuSound]);

  const start = (sc: Scenario) => {
    // Free play follows the rules chosen in settings.
    const scenario =
      sc.id === 'free'
        ? { ...sc, mode: settings.mode, traffic: { ...sc.traffic, arrivalsPerHour: settings.freeRate } }
        : sc;
    const s = new Session(scenario, settings);
    s.radio.speak = tts.speak;
    s.radio.prepare = tts.prepare;
    tts.unlock(); // we are inside a click: audio may start now
    sounds.setVolume(settings.sfxVolume);
    sounds.unlock();
    if (settings.voice && voice.state.status === 'off') void voice.enable(settings);
    setDraft('');
    // lessons with a path to fly start zoomed in on it
    if (s.lesson?.guide) setRange(20);
    if (settings.tts === 'piper' && tts.state.status === 'loading') {
      s.setPaused(true);
      setVoiceWait(s);
    } else setVoiceWait(null);
    setSession(s);
  };

  const pttDown = () => {
    if (!session || voice.state.status !== 'ready') return;
    session.keyDown();
    voice.prompt = asrPrompt(session.parseContext(false));
    voice.start();
  };
  const pttUp = () => {
    if (!session || voice.state.status !== 'recording') return;
    const releasedAt = performance.now();
    const blocked = session.keyUp();
    void voice.stop().then((text) => {
      if (text) session.transmit(text, 'voice', blocked, releasedAt);
      else session.hear('');
    });
  };
  const live = useRef({ pttDown, pttUp, session, patch, showGround, dock: dockControl });
  live.current = { pttDown, pttUp, session, patch, showGround, dock: dockControl };

  // Keyboard: PTT key (hold), Enter to type, Escape to deselect, H for a halo, C for headings.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const { session: s, pttDown: d, showGround: g } = live.current;
      if (g || !s || s.finished || isTextField(e.target) || (e.target as Element).closest?.('.overlay'))
        return;
      if (e.code === settingsRef.current.pttKey) {
        // Space on a focused button would also click it: PTT wins.
        e.preventDefault();
        if (!e.repeat) d();
      } else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        inputRef.current?.focus();
      } else if (e.key === 'Escape') {
        if (!live.current.dock.current?.escape()) s.select(null);
      } else if ((e.key === 'h' || e.key === 'H') && s.selectedId !== null && s.scenario.view !== 'tower')
        s.toggleHalo(s.selectedId);
      else if (
        (e.key === 'c' || e.key === 'C') &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.repeat &&
        s.scenario.view !== 'tower'
      )
        live.current.patch({ showHeadings: !settingsRef.current.showHeadings });
    };
    const up = (e: KeyboardEvent) => {
      if (live.current.showGround || !live.current.session) return;
      if (e.code === settingsRef.current.pttKey) live.current.pttUp();
    };
    const blur = () => {
      if (!live.current.showGround && live.current.session) live.current.pttUp();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);

  // Approach: a go-around is coordinated by Tower on the landline (the log says what was said)
  useEffect(() => {
    if (!session || session.role === 'tower') return;
    return session.listen((e) => e.type === 'goAround' && e.ac.kind === 'arrival' && sounds.landline());
  }, [session]);

  // Record results when a session ends.
  useEffect(() => {
    if (!session) return;
    return session.subscribe(() => {
      if (!session.finished) return;
      setProgress((p) => {
        const sc = session.scenario;
        const lessons = sc.lesson && !p.lessons.includes(sc.lesson) ? [...p.lessons, sc.lesson] : p.lessons;
        const key = bestKey(AIRPORT, sc.id);
        const best =
          sc.lesson || (p.best[key] ?? -Infinity) >= session.score
            ? p.best
            : { ...p.best, [key]: session.score };
        if (lessons === p.lessons && best === p.best) return p;
        const next = { lessons, best };
        save('progress', next);
        return next;
      });
    });
  }, [session]);

  // Learn pauses the game while open and restores the previous pause state on close.
  const wasPaused = useRef(false);
  const openLearn = () => {
    tts.unlock();
    wasPaused.current = !!session?.paused;
    session?.setPaused(true);
    setShowLearn(true);
  };
  const closeLearn = () => {
    setShowLearn(false);
    session?.setPaused(wasPaused.current);
  };
  const learn = showLearn && (
    <Learn
      onClose={closeLearn}
      say={(ph) => void tts.speak({ from: 'LEARN', voice: LEARN_VOICE, text: ph.text, speech: ph.speech })}
      voice={voice}
    />
  );

  const insert = (text: string) => {
    setDraft(text);
    inputRef.current?.focus();
  };

  if (!session) {
    if (showGround) {
      if (!GroundComp)
        return (
          <div class="app ground-page">
            <div class="ground-loading">Loading map…</div>
          </div>
        );
      return (
        <>
          <GroundComp
            settings={settings}
            voice={voice}
            tts={tts}
            onSettings={() => setShowSettings(true)}
            onEnableVoice={() => patch({ voice: true })}
            onClose={() => setShowGround(false)}
            start={groundStart ?? undefined}
          />
          {showSettings && (
            <SettingsDialog
              settings={settings}
              voice={voice.state}
              onChange={patch}
              onClose={() => setShowSettings(false)}
            />
          )}
        </>
      );
    }
    return (
      <div class="app">
        <Menu
          progress={progress}
          voice={voice.state}
          settings={settings}
          onStart={start}
          onSettings={() => setShowSettings(true)}
          onLearn={openLearn}
          onGround={openGround}
          onEnableVoice={() => patch({ voice: true })}
          onTheme={(theme) => patch({ theme })}
          sound={settings.menuSound}
          onSound={(on) => {
            patch({ menuSound: on });
            sounds.setVolume(settings.sfxVolume);
            sounds.unlock();
            sounds.menu(on);
          }}
        />
        {showSettings && (
          <SettingsDialog
            settings={settings}
            voice={voice.state}
            onChange={patch}
            onClose={() => setShowSettings(false)}
          />
        )}
        {learn}
      </div>
    );
  }
  return (
    <Game
      session={session}
      settings={settings}
      voice={voice}
      tts={tts}
      waitingForVoices={voiceWait === session}
      onStartNow={stopWaiting}
      draft={draft}
      setDraft={setDraft}
      inputRef={inputRef}
      dock={dockControl}
      range={range}
      recenter={recenter}
      dcb={dcb}
      setDcb={setDcb}
      onCycleRange={() => {
        setRange(RANGES[(RANGES.indexOf(range) + 1) % RANGES.length]!);
        setRecenter((r) => r + 1);
      }}
      onRecenter={() => setRecenter((r) => r + 1)}
      patch={patch}
      pttDown={pttDown}
      pttUp={pttUp}
      insert={insert}
      showSettings={showSettings}
      setShowSettings={setShowSettings}
      onLearn={openLearn}
      learn={learn}
      onMenu={() => {
        session.finish();
        setSession(null);
      }}
      onAgain={() => start(session.scenario)}
      onNext={() => {
        const list = scenariosFor(AIRPORT);
        const i = list.findIndex((s) => s.id === session.scenario.id);
        const next = list[i + 1];
        if (next?.lesson) start(next);
        else setSession(null);
      }}
    />
  );
}

export interface GameProps {
  session: Session;
  settings: Settings;
  voice: VoiceInput;
  tts: Tts;
  waitingForVoices: boolean;
  onStartNow: () => void;
  draft: string;
  setDraft: (s: string) => void;
  inputRef: { current: HTMLInputElement | null };
  dock: { current: DockControl | null };
  range: number;
  recenter: number;
  dcb: typeof DEFAULT_DCB;
  setDcb: (d: typeof DEFAULT_DCB) => void;
  onCycleRange: () => void;
  onRecenter: () => void;
  patch: (p: Partial<Settings>) => void;
  pttDown: () => void;
  pttUp: () => void;
  insert: (text: string) => void;
  showSettings: boolean;
  setShowSettings: (b: boolean) => void;
  onLearn: () => void;
  learn: ComponentChild;
  onMenu: () => void;
  onAgain: () => void;
  onNext: () => void;
}

function Game(p: GameProps) {
  const { session, settings } = p;
  useSession(session);
  const wide = useWide();
  const phone = usePhone();
  const tower = session.scenario.view === 'tower';
  const phoneLayout = phone && !tower;
  const realistic = settings.display === 'realistic' && !tower;
  const realTower = settings.display === 'realistic' && tower;
  const showDock = session.role === 'approach' && !realistic && wide && !session.finished;
  const lessonInLeft = !!session.lesson && !session.finished && !realistic && !tower && !phoneLayout && wide;
  // once per browser: Whisper base could not run, and how to turn on WebGPU
  const [gpuHintSeen, setGpuHintSeen] = useState(() => load('hints', { webgpu: false }).webgpu);
  const fellBack = asrFor(settings, isPhoneDevice()) === 'whisper-base' ? p.voice.state.fellBack : undefined;
  const replay =
    settings.tts === 'off'
      ? undefined
      : (e: LogEntry) =>
          e.kind === 'pilot' && p.tts.replay({ from: e.callsign, text: e.text, speech: e.speech });
  const enableVoice = () => p.patch({ voice: true });
  const ptt = (
    <PttBar
      session={session}
      voice={p.voice.state}
      draft={p.draft}
      setDraft={p.setDraft}
      inputRef={p.inputRef}
      onPttDown={p.pttDown}
      onPttUp={p.pttUp}
      onEnableVoice={enableVoice}
      phone={phoneLayout}
    />
  );
  const scopeStatus = (
    <>
      {session.paused && !session.finished && !p.waitingForVoices && (
        <div class="paused" role="status">
          PAUSED
        </div>
      )}
      {fellBack && !gpuHintSeen && (
        <div class="toast notice" role="alert">
          <span>{webGpuHint(fellBack, navigator.userAgent, p.voice.state.model)}</span>
          <button
            type="button"
            class="chipbtn"
            onClick={() => {
              save('hints', { webgpu: true });
              setGpuHintSeen(true);
            }}
          >
            Got it
          </button>
        </div>
      )}
      {p.tts.state.status === 'error' && settings.tts === 'piper' && (
        <div class="toast" role="alert">
          Pilot voices unavailable ({p.tts.state.message}). Using browser voices.
        </div>
      )}
      {p.waitingForVoices && (
        <div class="toast notice" role="status">
          <span>
            Loading pilot voices… {Math.round(p.tts.state.progress * 100)} %. The game starts when they are
            ready.
          </span>
          <button type="button" class="chipbtn" onClick={p.onStartNow}>
            Start now with browser voices
          </button>
        </div>
      )}
      {!p.waitingForVoices && p.tts.state.status === 'loading' && settings.tts === 'piper' && (
        <div class="toast" role="status">
          Downloading pilot voices… {Math.round(p.tts.state.progress * 100)} % (using browser voices
          meanwhile)
        </div>
      )}
    </>
  );
  const dialogs = (
    <>
      {session.finished && (
        <Debrief
          session={session}
          onMenu={p.onMenu}
          onAgain={p.onAgain}
          onNext={session.lesson ? p.onNext : undefined}
        />
      )}
      {p.showSettings && (
        <SettingsDialog
          settings={settings}
          voice={p.voice.state}
          onChange={p.patch}
          onClose={() => p.setShowSettings(false)}
        />
      )}
      {p.learn}
    </>
  );
  if (phoneLayout)
    return (
      <PhoneRadar
        game={p}
        title={`${APP_NAME} · ${session.scenario.name}`}
        realistic={realistic}
        talk={ptt}
        status={scopeStatus}
        dialogs={dialogs}
        onReplay={replay}
      />
    );
  return (
    <div class={`app ${realistic || realTower ? 'realistic' : ''}`}>
      {realistic ? (
        <RealisticDcb
          session={session}
          range={p.range}
          dcb={p.dcb}
          setDcb={p.setDcb}
          onCycleRange={p.onCycleRange}
          onRecenter={p.onRecenter}
          onToggleHeadings={() => p.patch({ showHeadings: !settings.showHeadings })}
          onModern={() => p.patch({ display: 'modern' })}
          onSettings={() => p.setShowSettings(true)}
          onLearn={p.onLearn}
          onEnd={() => session.finish()}
        />
      ) : realTower ? null : (
        <TopBar
          session={session}
          settings={settings}
          onDisplay={(d) => p.patch({ display: d })}
          onSettings={() => p.setShowSettings(true)}
          onLearn={p.onLearn}
          onEnd={() => session.finish()}
        />
      )}
      <div class="body">
        {!realistic && !tower && (
          <Strips
            session={session}
            top={
              lessonInLeft ? (
                <TutorialCard session={session} voice={p.voice.state} onInsert={p.insert} />
              ) : undefined
            }
          />
        )}
        <div class="center">
          <main class={`scope ${tower ? 'tower-mode' : ''}`}>
            <h1 class="sr-only">
              {APP_NAME} · {session.scenario.name}
            </h1>
            {tower ? (
              <TowerView
                session={session}
                realistic={realTower}
                dcb={{
                  onModern: () => p.patch({ display: 'modern' }),
                  onSettings: () => p.setShowSettings(true),
                  onLearn: p.onLearn,
                  onEnd: () => session.finish(),
                }}
                log={<RealisticLog session={session} settings={settings} voice={p.voice.state} />}
              />
            ) : (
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
            )}
            {realistic && (
              <RealisticChrome
                session={session}
                settings={settings}
                voice={p.voice.state}
                range={p.range}
                dcb={p.dcb}
              />
            )}
            {tower ? (
              <div class="on-view">
                {!realistic && !realTower && !session.finished && <PriorityBanner session={session} />}
                {!lessonInLeft && session.lesson && !session.finished && (
                  <TutorialCard session={session} voice={p.voice.state} onInsert={p.insert} />
                )}
                {!realistic && !realTower && !session.lesson && session.mode === 'beginner' && !showDock && (
                  <HelpCard session={session} onInsert={p.insert} />
                )}
                {scopeStatus}
              </div>
            ) : (
              <>
                {!realistic && !session.finished && <PriorityBanner session={session} />}
                {!lessonInLeft && session.lesson && !session.finished && (
                  <TutorialCard session={session} voice={p.voice.state} onInsert={p.insert} />
                )}
                {!realistic && !session.lesson && session.mode === 'beginner' && !showDock && (
                  <HelpCard session={session} onInsert={p.insert} />
                )}
                {scopeStatus}
              </>
            )}
          </main>
          {showDock && <CommandDock session={session} control={p.dock} />}
        </div>
        {!realistic && !realTower && <RadioPanel session={session} settings={settings} onReplay={replay} />}
      </div>
      {ptt}
      {dialogs}
    </div>
  );
}
