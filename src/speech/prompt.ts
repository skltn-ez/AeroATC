import { VNKT, approachName, runwayById } from '../core';
import type { GroundSessionApi } from '../game/groundSessionApi';
import { spokenCallsign } from '../phraseology/callsign';
import type { ParseContext } from '../phraseology/parser';

/** Callsigns written into the prompt; Whisper allows 224 prompt tokens and 12 transmissions use about 130. */
const MAX_CALLSIGNS = 10;

/**
 * Text Whisper treats as what was said just before the recording, so it expects these words: the station, the
 * callsigns on frequency and the phrases of the current role. Whisper copies the prompt's spelling, so it is
 * written the way the parser reads best ("KLM 1234", "QNH 1013", "18R").
 */
export function asrPrompt(ctx: ParseContext): string {
  const ap = ctx.airport;
  const { landing, departure } = ap.config;
  const f = ap.frequencies;
  const calls = ctx.aircraft.slice(0, MAX_CALLSIGNS).map(({ callsign }) => {
    const tel = ap.airlines.find((a) => a.icao === callsign.slice(0, 3))?.telephony ?? callsign.slice(0, 3);
    return `${tel} ${callsign.slice(3)}`;
  });
  const wind = `wind ${String(ctx.wind?.dir ?? ap.wind.dir).padStart(3, '0')} degrees ${ctx.wind?.speed ?? ap.wind.speed} knots`;
  const exits = ap.runways.find((r) => r.id === landing)?.exits ?? [];
  const exit = exits[Math.floor(exits.length / 2)];
  const phrases =
    ctx.role === 'tower'
      ? [
          // in the order controllers say them: with "cleared to land runway 18R" the only "runway …, cleared"
          // in the prompt was the take-off clearance, and real speakers got "cleared for take-off" for "to land"
          `${wind}, runway ${landing}, cleared to land`,
          `runway ${departure}, line up and wait`,
          `${wind}, runway ${departure}, cleared for take-off`,
          'continue approach',
          'standby',
          exit ? `vacate ${exit.side === 'L' ? 'left' : 'right'} via ${exit.name}` : 'vacate',
          'go around',
          `contact Ground ${f.ground.mhz}`,
          `contact Departure ${f.departure.mhz}`,
        ]
      : [
          'identified',
          ap.approachGate ? 'turn right heading 355' : 'turn left heading 210',
          'fly heading 360',
          `descend altitude ${ap.approachGate?.altitudeFt ?? 3000}, QNH ${ctx.qnh}`,
          'climb flight level 100',
          'reduce speed 220 knots',
          'resume normal speed',
          ...[...new Set(ap.stars.map((s) => s.iaf))].map((fix) => `proceed direct ${fix}`),
          'hold as published',
          'standby',
          `cleared ${approachName(runwayById(ap, landing))} approach runway ${landing}`,
          `contact Tower ${f.tower.mhz}`,
          'go around',
        ];
  const station = ctx.role === 'tower' ? f.tower.name : f.approach.name;
  // One transmission per phrase, callsigns taken in turn: a bare callsign list made Whisper add callsigns
  // nobody said (synthetic-voice test: base 37/48 commands right as a list, 41/48 as transmissions).
  const n = calls.length ? Math.max(phrases.length, calls.length) : phrases.length;
  const lines = Array.from({ length: n }, (_, i) => {
    const phrase = phrases[i % phrases.length]!;
    return calls.length ? `${calls[i % calls.length]}, ${phrase}.` : `${phrase}.`;
  });
  return `${station}. ${lines.join(' ')}`;
}

const GROUND_TAXIWAYS = [
  'Kilo',
  'Lima',
  'Echo',
  'Delta',
  'Charlie',
  'Bravo',
  'Uniform',
  'Tango',
  'Sierra',
  'Foxtrot',
  'Papa',
  'Hotel',
];

/** Prompt for Whisper when controlling Kathmandu Ground. */
export function groundPrompt(session: Pick<GroundSessionApi, 'sim'>): string {
  const onGround = session.sim.aircraft.filter((a) => a.comms === 'ground' && a.type !== 'none');
  const calls = onGround.slice(0, MAX_CALLSIGNS).map((a) => spokenCallsign(a.callsign, VNKT.airlines));

  const destLines: string[] = [];
  const seenDest = new Set<string>();
  for (const a of onGround) {
    if (a.kind !== 'departure' || a.phase !== 'parked') continue;
    const dest = a.destination;
    if (!dest || seenDest.has(dest.toLowerCase())) continue;
    seenDest.add(dest.toLowerCase());
    destLines.push(
      `${spokenCallsign(a.callsign, VNKT.airlines)}, cleared to ${dest}, departure runway zero two.`,
    );
    if (destLines.length >= 2) break;
  }

  const phrases = [
    `taxi to holding point Lima runway zero two via ${GROUND_TAXIWAYS.slice(0, 6).join(', ')}`,
    `taxi to stand five via ${GROUND_TAXIWAYS.slice(6).join(', ')}`,
    'start up approved',
    'standby',
    'pushback approved, facing south',
    'hold short of Papa two',
    'hold position',
    'continue taxi',
    'give way to the A330',
    `contact Kathmandu Tower ${VNKT.frequencies.tower.mhz}`,
  ];
  const n = calls.length ? Math.max(phrases.length, calls.length) : phrases.length;
  const lines = Array.from({ length: n }, (_, i) => {
    const phrase = phrases[i % phrases.length]!;
    return calls.length ? `${calls[i % calls.length]}, ${phrase}.` : `${phrase}.`;
  });
  return `${VNKT.frequencies.ground.name}. ${[...destLines, ...lines].join(' ')}`;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

function sentences(s: string): string[] {
  return s
    .split('.')
    .map((part) => norm(part))
    .filter((part) => part.length > 0);
}

/**
 * On silence or noise Whisper can "hear" its prompt. A transcript is an echo only when it is the start of the
 * prompt and either begins with the station name line or holds at least two whole sentences of the prompt.
 */
export const isPromptEcho = (text: string, prompt: string): boolean => {
  const t = norm(text);
  const p = norm(prompt);
  if (!t || !p || !p.startsWith(t)) return false;

  const parts = sentences(prompt);
  if (parts.length === 0) return false;

  // The station name is the first sentence of the prompt.
  if (t === parts[0] || t.startsWith(parts[0] + ' ')) return true;

  // Or the transcript holds at least two whole sentences of the prompt.
  let rest = t;
  let count = 0;
  for (const part of parts) {
    if (rest === part) {
      count++;
      break;
    }
    if (rest.startsWith(part + ' ')) {
      count++;
      rest = rest.slice(part.length + 1);
      continue;
    }
    break;
  }
  return count >= 2;
};
