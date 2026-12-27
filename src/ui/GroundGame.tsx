import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { AIRPORTS, GROUND_MAPS } from '../core';
import { GroundWorld } from '../core/ground/groundWorld';
import { GroundSession } from '../game/groundSession';
import type { Settings } from '../game/settings';
import { fromPx, toPx, type MapFrame } from '../render/groundmap';
import { GroundSounds } from '../sound/groundSounds';
import { sounds } from '../sound/sounds';
import { groundPrompt } from '../speech/prompt';
import type { Tts } from '../speech/tts';
import type { VoiceInput } from '../speech/voiceInput';
import { GroundPlay } from './GroundPlay';
import { groundDebriefRows, isGroundSessionEmpty } from './groundDebrief';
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
  const rows = groundDebriefRows(session.stats, session.score);
  return (
    <div class="overlay">
      <div ref={ref} class="dialog" role="dialog" aria-modal="true" aria-labelledby="gp-debrief-title">
        <h1 id="gp-debrief-title">
          Kathmandu Ground · {session.mode === 'pro' ? 'Professional' : 'Beginner'}
        </h1>
        <table class="score">
          <tbody>
            {rows.map((row) => (
              <tr key={row.label}>
                <td>{row.label}</td>
                <td>{row.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style="display:flex;gap:8px;justify-content:flex-end">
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
  onSettings: () => void;
  onEnableVoice: () => void;
  onQuit: () => void;
  onAgain: () => void;
}) {
  const { mode, settings, voice, tts, onSettings, onEnableVoice, onQuit, onAgain } = p;
  const [draft, setDraft] = useState('');
  const [, bump] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const session = useMemo(() => {
    const world = new GroundWorld(MAP, AP, {
      seed: Date.now(),
      arrivalsPerHour: mode === 'beginner' ? 4 : 9,
      departuresPerHour: mode === 'beginner' ? 4 : 9,
      landing: '02',
    });
    const s = new GroundSession({
      mode,
      world,
      map: MAP,
      airport: AP,
      ...(mode === 'pro' ? { durationMin: 45 } : {}),
    });
    s.radio.speak = tts.speak;
    s.radio.prepare = tts.prepare;
    return s;
  }, [mode, tts]);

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

  const liveRef = useRef({ pttDown, pttUp, session });
  liveRef.current = { pttDown, pttUp, session };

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
    if (session.mode === 'beginner' && isGroundSessionEmpty(session)) {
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
        onEnableVoice={onEnableVoice}
        onSettings={onSettings}
        onEnd={handleEnd}
        onFrame={handleFrame}
      />
      {session.finished && <GroundDebrief session={session} onAgain={onAgain} onQuit={onQuit} />}
    </>
  );
}
