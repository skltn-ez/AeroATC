import type { ComponentChild } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { AIRPORTS, approachName, runwayById } from '../core';
import type { Airport } from '../core';
import { AIRPORT, bestKey, saveAirport, stationPlace } from '../game/airport';
import { GROUND_LESSON_LIST } from '../game/groundLessonList';
import { loadDoneLessons } from '../game/groundProgress';
import { scenariosFor, type Scenario } from '../game/scenarios';
import { load, save, type Settings } from '../game/settings';
import { asrFor, WHISPER_MB } from '../speech/models';
import type { VoiceState } from '../speech/voice';
import { expectedModel } from '../speech/voiceInput';
import {
  airportOffer,
  continueLabel,
  continueTarget,
  modelSize,
  positionCards,
  startPosition,
  stationAt,
  voiceBox,
  waysToPlay,
  type GroundStart,
  type Position,
  type PositionCard,
  type Progress,
} from './menuModel';
import { MenuCredits, useDialog } from './overlays';
import { isPhoneDevice, usePhone } from './phone';
import { pttText } from './pttText';
import { touchText } from './touchText';
import { nextTheme, themeName, type ThemeChoice } from './themes';

export interface MenuProps {
  progress: Progress;
  voice: VoiceState;
  settings: Settings;
  onStart: (s: Scenario) => void;
  onSettings: () => void;
  onLearn: () => void;
  onGround: (start?: GroundStart) => void;
  onEnableVoice: () => void;
  sound: boolean;
  onSound: (on: boolean) => void;
  onTheme: (theme: ThemeChoice) => void;
}

const selectSavedPosition = (): Position =>
  startPosition(AIRPORT, load<{ position?: unknown }>('menu', { position: 'radar' }).position);

const cardClass = (classes: string) => `card ${classes}`.trim();

export function Menu({
  progress,
  voice,
  settings,
  onStart,
  onSettings,
  onLearn,
  onGround,
  onEnableVoice,
  sound,
  onSound,
  onTheme,
}: MenuProps) {
  const ref = useDialog();
  const phone = usePhone();
  const phoneDevice = isPhoneDevice();
  const airports = useMemo(() => Object.values(AIRPORTS), []);
  const playable = useMemo(() => scenariosFor(AIRPORT), []);
  const [position, setPosition] = useState<Position>(selectSavedPosition);
  const [openList, setOpenList] = useState<'lessons' | 'pro' | null>(null);
  const [groundDone] = useState<string[]>(() => loadDoneLessons());
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (openList) listRef.current?.scrollIntoView({ block: 'nearest' });
  }, [openList, position]);

  const cardInfo: Record<Position, { label: string; hint: string }> = {
    radar: {
      label: 'Radar',
      hint: `Guide arrivals onto the ${approachName(runwayById(AIRPORT, AIRPORT.config.landing))}`,
    },
    tower: { label: 'Tower', hint: 'Clear aircraft to land and take off' },
    ground: { label: 'Ground', hint: 'Taxi aircraft to their stands and the runway' },
  };

  const target = continueTarget(AIRPORT, position, playable, progress.lessons, groundDone);
  const targetBlurb =
    target.kind === 'scenario'
      ? target.scenario.blurb
      : target.kind === 'groundLesson'
        ? (GROUND_LESSON_LIST.find((l) => l.id === target.id)?.about ?? '')
        : 'Light traffic, no time limit, with phrase suggestions.';

  const startContinue = () => {
    if (target.kind === 'scenario') onStart(target.scenario);
    else if (target.kind === 'groundLesson') onGround({ lesson: target.id });
    else onGround({ mode: target.mode });
  };

  const asr = asrFor(settings, phoneDevice);
  // which model a computer gets depends on its browser, which takes a moment to ask
  const [modelMb, setModelMb] = useState<number | null>(null);
  useEffect(() => {
    if (asr === 'webspeech') return;
    let gone = false;
    setModelMb(null);
    void expectedModel(asr).then((m) => {
      if (!gone) setModelMb(WHISPER_MB[m]);
    });
    return () => {
      gone = true;
    };
  }, [asr]);
  const voiceInfo = voiceBox(voice, { voice: settings.voice, asr }, modelSize(modelMb));

  const chooseAirport = (ap: Airport) => {
    if (ap.icao === AIRPORT.icao) return;
    saveAirport(ap.icao);
    save('menu', { position });
    location.reload();
  };

  const choosePosition = (card: PositionCard) => {
    if (!card.here) {
      if (!card.at) return;
      saveAirport(card.at.icao);
      save('menu', { position: card.id });
      location.reload();
      return;
    }
    save('menu', { position: card.id });
    setPosition(card.id);
    setOpenList(null);
  };

  const toggleList = (which: 'lessons' | 'pro') =>
    setOpenList((current) => (current === which ? null : which));

  const ways = waysToPlay(AIRPORT, position, playable);
  const scenarioDone = (s: Scenario) => (s.lesson ? progress.lessons.includes(s.lesson) : false);
  const lessonsDone = ways.lessons.filter(scenarioDone).length;
  const groundDoneCount = GROUND_LESSON_LIST.filter((l) => groundDone.includes(l.id)).length;

  const bestOf = (s: Scenario) => {
    const best = progress.best[bestKey(AIRPORT, s.id)];
    return best === undefined ? null : <span class="mono">Best {best.toLocaleString('en')}</span>;
  };

  const scenarioCard = (s: Scenario) => (
    <button type="button" class="card" key={s.id} onClick={() => onStart(s)}>
      <b>
        {s.name}
        {scenarioDone(s) ? ' ✓' : ''}
      </b>
      <span>{s.blurb}</span>
      {s.minutes !== undefined && <span class="mono">About {s.minutes} min</span>}
      {bestOf(s)}
    </button>
  );

  const radarOrTowerWays = () => {
    const cards: ComponentChild[] = [];
    if (ways.lessons.length > 0) {
      cards.push(
        <button
          type="button"
          class="card"
          key="lessons"
          aria-expanded={openList === 'lessons'}
          aria-controls="menu-list"
          onClick={() => toggleList('lessons')}
        >
          <b>Lessons</b>
          <span>
            {lessonsDone} of {ways.lessons.length} done
          </span>
          <span class="menu-bar">
            <progress value={lessonsDone} max={ways.lessons.length} aria-hidden="true" />
          </span>
        </button>,
      );
    }
    if (ways.free) {
      const best = progress.best[bestKey(AIRPORT, ways.free.id)];
      cards.push(
        <button type="button" class="card" key="free" onClick={() => onStart(ways.free!)}>
          <b>Free play</b>
          {best !== undefined ? (
            <span class="mono">Best {best.toLocaleString('en')}</span>
          ) : (
            <span>No penalties, no time limit</span>
          )}
        </button>,
      );
    }
    if (ways.pro.length > 0) {
      cards.push(
        <button
          type="button"
          class="card"
          key="pro"
          aria-expanded={openList === 'pro'}
          aria-controls="menu-list"
          onClick={() => toggleList('pro')}
        >
          <b>Professional</b>
          <span>
            {ways.pro.length} {ways.pro.length === 1 ? 'scenario' : 'scenarios'}
          </span>
        </button>,
      );
    }
    if (ways.drill) {
      const drill = ways.drill;
      const best = progress.best[bestKey(AIRPORT, drill.id)];
      cards.push(
        <button type="button" class="card" key="drill" onClick={() => onStart(drill)}>
          <b>Readback drill</b>
          {best !== undefined ? (
            <span class="mono">Best {best.toLocaleString('en')}</span>
          ) : (
            <span>
              {drill.minutes !== undefined ? `About ${drill.minutes} min` : 'Catch wrong readbacks'}
            </span>
          )}
        </button>,
      );
    }
    return cards;
  };

  const groundWays = () => [
    <button
      type="button"
      class="card"
      key="lessons"
      aria-expanded={openList === 'lessons'}
      aria-controls="menu-list"
      onClick={() => toggleList('lessons')}
    >
      <b>Lessons</b>
      <span>
        {groundDoneCount} of {GROUND_LESSON_LIST.length} done
      </span>
      <span class="menu-bar">
        <progress value={groundDoneCount} max={GROUND_LESSON_LIST.length} aria-hidden="true" />
      </span>
    </button>,
    <button type="button" class="card" key="beginner" onClick={() => onGround({ mode: 'beginner' })}>
      <b>Beginner</b>
      <span>Light traffic, no time limit</span>
    </button>,
    <button type="button" class="card" key="pro" onClick={() => onGround({ mode: 'pro' })}>
      <b>Professional</b>
      <span>Busier traffic, 45 minutes</span>
    </button>,
    <button type="button" class="card" key="map" onClick={() => onGround()}>
      <b>Look around the map</b>
      <span>Airport map, routes and taxiways</span>
    </button>,
  ];

  const wayCards = position === 'ground' ? groundWays() : radarOrTowerWays();

  const openedList = () => {
    if (!openList) return null;
    if (position === 'ground') {
      if (openList !== 'lessons') return null;
      return (
        <div class="menu-list" id="menu-list" ref={listRef}>
          <h3>Lessons</h3>
          <div class="cards">
            {GROUND_LESSON_LIST.map((l) => (
              <button type="button" class="card" key={l.id} onClick={() => onGround({ lesson: l.id })}>
                <b>
                  {l.title}
                  {groundDone.includes(l.id) ? ' ✓' : ''}
                </b>
                <span>{l.about}</span>
              </button>
            ))}
          </div>
        </div>
      );
    }
    const list = openList === 'lessons' ? ways.lessons : ways.pro;
    return (
      <div class="menu-list" id="menu-list" ref={listRef}>
        <h3>{openList === 'lessons' ? 'Lessons' : 'Professional'}</h3>
        <div class="cards">{list.map(scenarioCard)}</div>
      </div>
    );
  };

  return (
    <div
      class="overlay menu-backdrop"
      onMouseMove={(e) => {
        // -1…1 from the centre of the screen; CSS turns it into a small shift of the backdrop
        const el = e.currentTarget;
        el.style.setProperty('--px', ((e.clientX / innerWidth) * 2 - 1).toFixed(3));
        el.style.setProperty('--py', ((e.clientY / innerHeight) * 2 - 1).toFixed(3));
      }}
    >
      <div ref={ref} class="dialog menu" role="dialog" aria-modal="true" aria-labelledby="menu-title">
        <div class="menu-head">
          <div>
            <h1 id="menu-title" class="menu-title">
              AeroATC
            </h1>
            <div class="menu-sub">{stationAt(AIRPORT, position)}</div>
          </div>
          <div class="menu-head-actions">
            <button
              type="button"
              class="btn menu-theme"
              aria-label={`Theme: ${themeName(settings.theme)}. Change to ${themeName(
                nextTheme(settings.theme),
              )}.`}
              onClick={() => onTheme(nextTheme(settings.theme))}
            >
              Theme: {themeName(settings.theme)}
            </button>
            <button
              type="button"
              class="btn menu-sound"
              aria-pressed={sound}
              title="Radar room sounds on the menu"
              onClick={() => onSound(!sound)}
            >
              <span aria-hidden="true">{sound ? '🔊' : '🔈'}</span> Sound {sound ? 'on' : 'off'}
            </button>
          </div>
        </div>

        <div class="menu-top">
          <section class="menu-box" aria-labelledby="menu-continue-title">
            <h2 id="menu-continue-title">Continue</h2>
            <button type="button" class="btn primary" data-autofocus onClick={startContinue}>
              {`${continueLabel(target)}\u00a0→`}
            </button>
            <span class="menu-continue-blurb" title={targetBlurb}>
              {targetBlurb}
            </span>
          </section>
          <section class="menu-box" aria-labelledby="menu-voice-title">
            <h2 id="menu-voice-title">Voice</h2>
            <p class="menu-voice-text" role="status">
              {pttText(touchText(voiceInfo.text), settings.pttKey)}
            </p>
            {voiceInfo.progress !== undefined && (
              <div class="menu-voice-progress">
                <progress
                  value={voiceInfo.progress}
                  max={1}
                  aria-label="Speech model download"
                  aria-valuetext={`${Math.round(voiceInfo.progress * 100)} %`}
                />
                <span class="mono">{Math.round(voiceInfo.progress * 100)} %</span>
              </div>
            )}
            {voiceInfo.button && (
              <button type="button" class="btn" onClick={onEnableVoice}>
                {voiceInfo.button}
              </button>
            )}
          </section>
        </div>

        <section aria-labelledby="menu-airport-title">
          <h2 id="menu-airport-title">Airport</h2>
          <div class="menu-grid" role="group" aria-labelledby="menu-airport-title">
            {airports.map((ap) => (
              <button
                type="button"
                key={ap.icao}
                class="card"
                aria-pressed={ap.icao === AIRPORT.icao}
                onClick={() => chooseAirport(ap)}
              >
                <b>{ap.name}</b>
                <span class="mono menu-code">{ap.icao}</span>
                <span>{airportOffer(ap)}</span>
              </button>
            ))}
          </div>
        </section>

        <section aria-labelledby="menu-position-title">
          <h2 id="menu-position-title">Position</h2>
          <div class="menu-grid" role="group" aria-labelledby="menu-position-title">
            {positionCards(AIRPORT, airports).map((card) => (
              <button
                type="button"
                key={card.id}
                class={cardClass(card.here ? '' : 'away')}
                aria-pressed={card.here && position === card.id}
                onClick={() => choosePosition(card)}
              >
                <b>{cardInfo[card.id].label}</b>
                <span class="menu-hint">{cardInfo[card.id].hint}</span>
                {!card.here && card.at && <span>At {stationPlace(card.at)}</span>}
              </button>
            ))}
          </div>
        </section>

        <section aria-labelledby="menu-play-title">
          <h2 id="menu-play-title">How to play</h2>
          {position === 'tower' && phone && (
            <p>The tower view is made for a computer. It may be slow and hard to use on a phone.</p>
          )}
          <div class={`menu-ways ${wayCards.length <= 3 ? 'three' : ''}`}>{wayCards}</div>
          {openedList()}
        </section>

        <div class="menu-foot">
          <button type="button" class="btn" onClick={onLearn}>
            Learn the radio
          </button>
          <button type="button" class="btn" onClick={onSettings}>
            Settings
          </button>
        </div>
        <MenuCredits />
      </div>
    </div>
  );
}
