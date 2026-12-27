import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { AIRPORTS, GROUND_MAPS } from '../core';
import { GroundWorld } from '../core/ground/groundWorld';
import { GroundSession } from '../game/groundSession';
import type { GroundLesson } from '../game/groundLessons';
import type { Settings } from '../game/settings';
import { GROUND_RULE_TEXT } from '../phraseology/ground';
import { RULE_TEXT } from '../phraseology/phrases';
import { fromPx, toPx, type MapFrame } from '../render/groundmap';
import { GroundSounds } from '../sound/groundSounds';
import { sounds } from '../sound/sounds';
import { groundPrompt } from '../speech/prompt';
import type { Tts } from '../speech/tts';
import type { VoiceInput } from '../speech/voiceInput';
import { GroundPlay } from './GroundPlay';
import {
  groundMoments,
  groundPhraseNotes,
  groundScoreRows,
  groundTip,
  isGroundSessionEmpty,
} from './groundDebrief';
import { useDialog } from './overlays';

const AP = AIRPORTS.VNKT!;
const MAP = GROUND_MAPS.VNKT!;

const isTextField = (el: EventTarget | null) =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;

function GroundDebrief({
  session,
  onAgain,
  onQuit,
}: {
  session: GroundSession;
  onAgain: () => void;
  onQuit: () => void;
}) {
  const ref = useDialog();
  // The focus goes to a button at the bottom: start reading at the score.
  useEffect(() => ref.current?.scrollTo(0, 0), [ref]);
  const rows = groundScoreRows(session.stats, session.mode, session.score);
  const tip = groundTip(session.stats, session.mode);
  const moments = groundMoments(session.log, session.readbackMisses);
  const notes = groundPhraseNotes(session.log);
  const pts = (n: number) => (n > 0 ? `+${n}` : String(n));
  return (
    <div class="overlay">
      <div
        ref={ref}
        class="dialog gp-debrief"
        role="dialog"
        aria-modal="true"
        aria-labelledby="gp-debrief-title"
      >
        <h1 id="gp-debrief-title">
          Kathmandu Ground · {session.mode === 'pro' ? 'Professional' : 'Beginner'}
        </h1>
        <div>
          <div class="dim">Score</div>
          <div class="gp-debrief-score">{session.score.toLocaleString('en')}</div>
        </div>
        <p class="gp-debrief-tip">{tip}</p>
        <table class="score">
          <thead>
            <tr>
              <th scope="col">Result</th>
              <th scope="col">Count</th>
              <th scope="col">Points</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label}>
                <td>{row.label}</td>
                <td>{row.count}</td>
                <td>{pts(row.points)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {moments.length > 0 && (
          <>
            <h2>What went wrong</h2>
            <ul class="gp-debrief-moments">
              {moments.map((m, i) => (
                <li key={`${m.time}-${i}`}>
                  <span class="mono">{session.clockAt(m.time)}</span>
                  <span>
                    <span aria-hidden="true">{m.tone === 'bad' ? '✕' : '!'}</span> {m.text}
                    {m.count > 1 && ` (${m.count} times)`}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        {notes.length > 0 && (
          <>
            <h2>Your phraseology</h2>
            {notes.map((n) => (
              <p key={n.rule}>
                {n.count}× {GROUND_RULE_TEXT[n.rule] ?? RULE_TEXT[n.rule] ?? n.rule}
                {n.said && (
                  <>
                    {' '}
                    You said <span class="gp-issue-said">“{n.said}”</span>
                    {n.expected && (
                      <>
                        {' '}
                        — ICAO: <span class="gp-issue-expected">“{n.expected}”</span>
                      </>
                    )}
                  </>
                )}
              </p>
            ))}
          </>
        )}
        <div class="gp-debrief-actions">
          <button type="button" class="btn" onClick={onAgain}>
            Play again
          </button>
          <button type="button" class="btn primary" onClick={onQuit}>
            Back to the menu
          </button>
        </div>
      </div>
    </div>
  );
}

export function GroundGame(p: {
  mode: 'beginner' | 'pro';
  settings: Settings;
  voice: VoiceInput;
  tts: Tts;
  lesson?: GroundLesson;
  onSettings: () => void;
  onEnableVoice: () => void;
  onQuit: () => void;
  onAgain: () => void;
  onLessonDone?: (id: string) => void;
  onNextLesson?: () => void;
}) {
  const {
    mode,
    settings,
    voice,
    tts,
    lesson,
    onSettings,
    onEnableVoice,
    onQuit,
    onAgain,
    onLessonDone,
    onNextLesson,
  } = p;
  const [draft, setDraft] = useState('');
  const [, bump] = useState(0);
  const [lessonStep, setLessonStep] = useState(0);
  const [lessonFinished, setLessonFinished] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const session = useMemo(() => {
    const world = lesson
      ? new GroundWorld(MAP, AP, {
          seed: 1,
          arrivalsPerHour: 0,
          departuresPerHour: 0,
          startParked: 0,
          landing: '02',
        })
      : new GroundWorld(MAP, AP, {
          seed: Date.now(),
          arrivalsPerHour: mode === 'beginner' ? 4 : 9,
          departuresPerHour: mode === 'beginner' ? 4 : 9,
          landing: '02',
        });
    lesson?.setup(world);
    const s = new GroundSession({
      mode: lesson ? 'beginner' : mode,
      world,
      map: MAP,
      airport: AP,
      readbackErrorRate: settingsRef.current.readbackErrorRate,
      seed: Date.now(),
      ...(!lesson && mode === 'pro' ? { durationMin: 45 } : {}),
    });
    s.radio.speak = tts.speak;
    s.radio.prepare = tts.prepare;
    return s;
  }, [lesson, mode, tts]);

  // Advance the lesson through steps whose condition just became true.
  useEffect(() => {
    if (!lesson || lessonFinished) return;
    let i = lessonStep;
    while (i < lesson.steps.length && lesson.steps[i]!.done(session)) i++;
    if (i >= lesson.steps.length) {
      setLessonFinished(true);
      onLessonDone?.(lesson.id);
    } else if (i !== lessonStep) {
      setLessonStep(i);
    }
  }, [session, session.version, lesson, lessonStep, lessonFinished, onLessonDone]);

  // Select the aircraft a lesson step is about, so its actions are visible.
  useEffect(() => {
    if (!lesson || lessonFinished) return;
    const cs = lesson.steps[lessonStep]?.callsign;
    if (cs) session.select(cs);
  }, [session, lesson, lessonStep, lessonFinished]);

  const groundSounds = useMemo(() => new GroundSounds(), []);

  // Unlock audio/TTS on entry and clean up session, sounds and speech on unmount.
  useEffect(() => {
    tts.unlock();
    sounds.setVolume(settingsRef.current.sfxVolume);
    sounds.unlock();
    if (settingsRef.current.voice && voice.state.status === 'off') {
      void voice.enable(settingsRef.current);
    }
    const off = session.subscribe(() => bump((v) => v + 1));
    return () => {
      off();
      groundSounds.stop();
      if (voice.state.status === 'recording') void voice.stop();
      session.finish();
    };
  }, [session, groundSounds, tts, voice]);

  // Feed live partial speech transcript to the session for early callsign recognition.
  useEffect(() => {
    if (voice.state.status === 'recording') {
      session.partial(voice.state.partial ?? null);
    }
  }, [session, voice.state.status, voice.state.partial]);

  const pttDown = () => {
    if (session.finished || voice.state.status !== 'ready') return;
    session.keyDown();
    voice.prompt = groundPrompt(session);
    voice.start();
  };

  const pttUp = () => {
    if (voice.state.status !== 'recording') return;
    const blocked = session.keyUp();
    void voice.stop().then((text) => {
      if (text) session.transmit(text, 'voice', blocked);
      else session.partial(null);
    });
  };

  const canTalk = voice.state.status === 'ready' || voice.state.status === 'recording';
  const liveRef = useRef({ pttDown, pttUp, session, canTalk });
  liveRef.current = { pttDown, pttUp, session, canTalk };

  // Keyboard: PTT key (hold), Enter to focus text box, Escape to deselect.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const { session: s, pttDown: d } = liveRef.current;
      if (
        e.defaultPrevented ||
        s.finished ||
        isTextField(e.target) ||
        (e.target as Element).closest?.('.overlay')
      )
        return;
      if (e.code === settingsRef.current.pttKey) {
        // Without voice, Space presses the focused button as usual.
        if (!liveRef.current.canTalk && e.target instanceof HTMLButtonElement) return;
        e.preventDefault();
        if (!e.repeat) d();
      } else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        inputRef.current?.focus();
      } else if (e.key === 'Escape') {
        s.select(null);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === settingsRef.current.pttKey) liveRef.current.pttUp();
    };
    const blur = () => liveRef.current.pttUp();
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);

  const handleFrame = (frame: MapFrame, dtS: number) => {
    const centre = fromPx(AP, frame, frame.w / 2, frame.h / 2);
    groundSounds.update(
      session.sim.aircraft,
      frame,
      centre,
      (pt) => toPx(AP, frame, pt),
      dtS,
      session.paused || session.finished,
    );
  };

  const handleEnd = () => {
    if (voice.state.status === 'recording') void voice.stop();
    if (lesson || (session.mode === 'beginner' && isGroundSessionEmpty(session))) {
      onQuit();
    } else {
      session.finish();
    }
  };

  return (
    <>
      <GroundPlay
        session={session}
        voice={voice.state}
        draft={draft}
        setDraft={setDraft}
        inputRef={inputRef}
        onPttDown={pttDown}
        onPttUp={pttUp}
        pttKey={settings.pttKey}
        onEnableVoice={onEnableVoice}
        onSettings={onSettings}
        onEnd={handleEnd}
        onFrame={handleFrame}
        lesson={lesson}
        lessonStep={lessonStep}
        lessonFinished={lessonFinished}
        onLessonSay={(say) => session.transmit(say, 'typed')}
        onNextLesson={onNextLesson}
      />
      {session.finished && !lesson && <GroundDebrief session={session} onAgain={onAgain} onQuit={onQuit} />}
    </>
  );
}
