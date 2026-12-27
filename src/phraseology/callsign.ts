import type { Airline } from '../core';
import { compact, similarity } from './normalize';

const AMBIG_NUM = new Set(['at', 'and', 'or', 'oh']);
const NOT_BEFORE_NUMBER = new Set(
  'heading runway fl level altitude qnh knots speed stand tower ground departure contact decimal left right to descend climb maintain by at'.split(
    ' ',
  ),
);
const NOT_AFTER_NUMBER = new Set(['knots', 'feet', 'degrees', 'miles', 'thousand', 'hundred', 'decimal']);

const isDigitWord = (w: string | undefined): boolean => {
  if (w === undefined) return false;
  if (/^\d+$/.test(w)) return true;
  const c = compact([w], false);
  return /^\d+$/.test(c);
};

/** Variants of a callsign word slice where at/and/or/oh inside a number may be "eight" or a hesitation. */
function numberVariants(ws: readonly string[]): string[][] {
  const indices: number[] = [];
  for (let i = 0; i < ws.length; i++) {
    if (!AMBIG_NUM.has(ws[i]!)) continue;
    if (isDigitWord(ws[i - 1]) && isDigitWord(ws[i + 1])) indices.push(i);
  }
  if (indices.length === 0) return [ws as string[]];
  const limit = Math.min(indices.length, 3);
  const total = 3 ** limit;
  const out: string[][] = [];
  for (let mask = 0; mask < total; mask++) {
    const copy = [...ws];
    let m = mask;
    for (let k = 0; k < limit; k++) {
      const choice = m % 3; // 0 = original, 1 = "eight", 2 = dropped
      m = Math.floor(m / 3);
      const idx = indices[k]!;
      if (choice === 1) copy[idx] = 'eight';
      else if (choice === 2) copy[idx] = '';
    }
    out.push(copy.filter((x) => x !== ''));
  }
  const seen = new Set<string>();
  return out.filter((v) => {
    const key = v.join('\0');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function readNumberCandidates(
  ws: readonly string[],
  start: number,
  maxEnd: number,
): { num: string; next: number }[] {
  const results: { num: string; next: number }[] = [];
  for (let end = start + 1; end <= Math.min(maxEnd, ws.length); end++) {
    const slice = ws.slice(start, end);
    if (!isDigitWord(slice[slice.length - 1])) continue;
    let ok = true;
    for (let j = 0; j < slice.length; j++) {
      const w = slice[j]!;
      if (isDigitWord(w)) continue;
      if (AMBIG_NUM.has(w) && isDigitWord(slice[j - 1]) && isDigitWord(slice[j + 1])) continue;
      ok = false;
      break;
    }
    if (!ok) continue;
    for (const v of numberVariants(slice)) {
      const c = compact(v, true);
      if (/^[a-z0-9]+$/.test(c) && /\d/.test(c) && c.length >= 3) results.push({ num: c, next: end });
      const c2 = compact(v, false);
      if (c2 !== c && /^[a-z0-9]+$/.test(c2) && /\d/.test(c2) && c2.length >= 3)
        results.push({ num: c2, next: end });
    }
  }
  const seen = new Set<string>();
  return results.filter((r) => {
    const k = r.num + '|' + r.next;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const letters = (t: string) => t.toLowerCase().replace(/[^a-z]/g, '');

/** The words clearly name an airline that is not this aircraft's own. */
function namesAnotherAirline(ws: readonly string[], callsign: string, airlines: readonly Airline[]): boolean {
  const said = [...new Set([letters(compact(ws, false)), letters(compact(ws, true))])].filter(
    (b) => b.length >= 3,
  );
  const named = (al: Airline) =>
    [al.telephony, al.icao, ...(al.aliases ?? [])]
      .map(letters)
      .some((n) => said.some((b) => similarity(b, n) >= 0.7));
  const own = airlines.find((al) => al.icao === callsign.slice(0, 3));
  return !(own && named(own)) && airlines.some((al) => al !== own && named(al));
}

/** Last resort: the name was lost, but one flight number on the frequency was said exactly. */
function garbledNameMatch(
  ws: readonly string[],
  onFrequency: readonly string[],
  airlines: readonly Airline[],
): CallsignMatch | null {
  const maxEnd = Math.min(MAX_WORDS, ws.length);
  type Cand = { callsign: string; k: number; start: number };
  const cands: Cand[] = [];
  for (let start = 0; start < maxEnd; start++) {
    const prev = ws[start - 1]?.toLowerCase();
    if (prev && (NOT_BEFORE_NUMBER.has(prev) || isDigitWord(prev))) continue;
    for (const nr of readNumberCandidates(ws, start, maxEnd)) {
      const after = ws[nr.next];
      if (after && (NOT_AFTER_NUMBER.has(after) || isDigitWord(after))) continue; // the whole number only
      for (const cs of onFrequency) {
        const flightNum = cs.slice(3).toLowerCase();
        if (flightNum.length < 3) continue;
        if (nr.num.toLowerCase() !== flightNum) continue;
        cands.push({ callsign: cs, k: nr.next, start });
      }
    }
  }
  if (cands.length === 0) return null;
  const accepted: Cand[] = [];
  for (const c of cands) {
    const flightNum = c.callsign.slice(3).toLowerCase();
    const sameNum = onFrequency.filter((cs) => cs.slice(3).toLowerCase() === flightNum);
    if (sameNum.length !== 1) continue;
    const before = ws.slice(0, c.start);
    // no name at all is not a call, and another airline's name is another aircraft
    if (!before.length || namesAnotherAirline(before, c.callsign, airlines)) continue;
    accepted.push(c);
  }
  if (accepted.length === 0) return null;
  const unique = new Map<string, Cand>();
  for (const c of accepted) {
    const prev = unique.get(c.callsign);
    if (!prev || c.k > prev.k) unique.set(c.callsign, c);
  }
  if (unique.size !== 1) return null;
  const best = [...unique.values()][0]!;
  return { callsign: best.callsign, confidence: 0.72, ambiguous: false, consumed: best.k };
}

export interface CallsignMatch {
  callsign: string | null;
  /** 0..1 similarity of the best candidate. */
  confidence: number;
  ambiguous: boolean;
  /** Number of leading words that belong to the callsign. */
  consumed: number;
}

export const ACCEPT = 0.72;
const AMBIGUOUS_MARGIN = 0.08;
const MAX_WORDS = 9;

const telephonyOf = (callsign: string, airlines: readonly Airline[]) =>
  airlines.find((a) => a.icao === callsign.slice(0, 3))?.telephony ?? callsign.slice(0, 3);

/** Accepted spoken forms as [name, number]: telephony/aliases + number, and the 3-letter code + number. */
function forms(callsign: string, airlines: readonly Airline[]): [string, string][] {
  const num = callsign.slice(3).toLowerCase();
  const airline = airlines.find((a) => a.icao === callsign.slice(0, 3));
  const tel = (airline?.telephony ?? callsign.slice(0, 3)).toLowerCase().replace(/[^a-z]/g, '');
  const code = callsign.slice(0, 3).toLowerCase();
  const names: string[] = [tel];
  if (airline?.aliases) {
    for (const a of airline.aliases) {
      const n = a.toLowerCase().replace(/[^a-z]/g, '');
      if (n && !names.includes(n)) names.push(n);
    }
  }
  if (!names.includes(code)) names.push(code);
  return names.map((n) => [n, num]);
}

/** The flight number carries more weight than the airline name: "Speedbird 111" is not "Speedbird 432". */
function score(said: string, [name, num]: [string, string]): number {
  const at = said.search(/\d/);
  if (at < 0) return 0.35 * similarity(said, name);
  return 0.35 * similarity(said.slice(0, at), name) + 0.65 * similarity(said.slice(at), num);
}

/**
 * Fuzzy-match the start of a transmission against the aircraft on frequency.
 * Works on partial transcripts too, which is what drives the early scope highlight.
 */
export function matchCallsign(
  ws: readonly string[],
  onFrequency: readonly string[],
  airlines: readonly Airline[],
): CallsignMatch {
  const best = new Map<string, { score: number; k: number }>();
  const aliases = new Set(airlines.flatMap((a) => a.aliases ?? []).map(letters));
  const maxK = Math.min(MAX_WORDS, ws.length);
  for (let k = 1; k <= maxK; k++) {
    const slice = ws.slice(0, k);
    // A reading that had to be mended counts a little less, so "five oh nine" stays 509 when 589 is there too.
    const readings = numberVariants(slice).flatMap((v, i) =>
      [...new Set([compact(v, true), compact(v, false)])].map((said) => ({ said, weight: i ? 0.92 : 1 })),
    );
    for (const cs of onFrequency) {
      let sc = 0;
      for (const f of forms(cs, airlines))
        for (const { said, weight } of readings) {
          // the short other names ("Nepal") must really be heard: they resemble too much
          if (aliases.has(f[0]) && similarity(said.replace(/\d.*$/, ''), f[0]) < 0.5) continue;
          sc = Math.max(sc, weight * score(said, f));
        }
      const prev = best.get(cs);
      if (!prev || sc > prev.score + 1e-9) best.set(cs, { score: sc, k });
    }
  }
  const ranked = [...best.entries()].sort((a, b) => b[1].score - a[1].score);
  const top = ranked[0];
  if (!top || top[1].score < ACCEPT) {
    const fallback = garbledNameMatch(ws, onFrequency, airlines);
    if (fallback) return fallback;
    return { callsign: null, confidence: top?.[1].score ?? 0, ambiguous: false, consumed: 0 };
  }
  const second = ranked[1];
  const ambiguous = !!second && top[1].score < 0.97 && second[1].score >= top[1].score - AMBIGUOUS_MARGIN;
  if (!ambiguous) {
    const said = ws.slice(0, top[1].k);
    const digitAt = said.findIndex(isDigitWord);
    if (namesAnotherAirline(digitAt < 0 ? said : said.slice(0, digitAt), top[0], airlines))
      return { callsign: null, confidence: top[1].score, ambiguous: false, consumed: 0 };
  }
  return { callsign: ambiguous ? null : top[0], confidence: top[1].score, ambiguous, consumed: top[1].k };
}

/** A partial name (or fuzzy prefix of it) of at least 3 letters. */
function fitsName(said: string, name: string): boolean {
  return (
    said.length >= 3 && said.length <= name.length && similarity(said, name.slice(0, said.length)) >= 0.75
  );
}

/**
 * Best early guess of the called aircraft while the player is still speaking.
 * Returns a callsign only when a full match exists or exactly one aircraft fits a half-said name/number.
 */
export function earlyCallsign(
  ws: readonly string[],
  onFrequency: readonly string[],
  airlines: readonly Airline[],
): string | null {
  const m = matchCallsign(ws, onFrequency, airlines);
  if (m.callsign) return m.callsign;

  const fits = new Set<string>();
  for (const cs of onFrequency) {
    let matched = false;
    for (const [name, num] of forms(cs, airlines)) {
      for (let k = 1; k <= ws.length && !matched; k++) {
        const nameWords = ws.slice(0, k);
        const numWords = ws.slice(k);
        const numSaid = compact(numWords, true);
        if (!/^(\d[a-z\d]*)?$/.test(numSaid)) continue; // "3HM" has letters too
        if (!num.startsWith(numSaid)) continue;
        for (const spell of [true, false]) {
          const said = compact(nameWords, spell);
          if (/^[a-z]+$/.test(said) && fitsName(said, name)) {
            matched = true;
            break;
          }
        }
      }
      if (matched) break;
    }
    if (matched) fits.add(cs);
  }
  if (fits.size !== 1) return null;
  return [...fits][0]!;
}

/**
 * The highlight while the player talks. In the first half second Whisper sometimes guesses a flight number nobody
 * has said yet, so with several aircraft of one airline a guess counts once two live transcripts in a row agree.
 */
export class EarlyCall {
  private last: string | null = null;

  reset() {
    this.last = null;
  }

  hear(ws: readonly string[], onFrequency: readonly string[], airlines: readonly Airline[]): string | null {
    const cs = earlyCallsign(ws, onFrequency, airlines);
    const agreed = cs === this.last;
    this.last = cs;
    if (!cs) return null;
    const alone = onFrequency.filter((o) => o.slice(0, 3) === cs.slice(0, 3)).length === 1;
    return alone || agreed ? cs : null;
  }
}

const SPOKEN_DIGIT = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'niner'];
const SPOKEN_LETTER: Record<string, string> = {
  A: 'Alfa',
  B: 'Bravo',
  C: 'Charlie',
  D: 'Delta',
  E: 'Echo',
  F: 'Foxtrot',
  G: 'Golf',
  H: 'Hotel',
  I: 'India',
  J: 'Juliett',
  K: 'Kilo',
  L: 'Lima',
  M: 'Mike',
  N: 'November',
  O: 'Oscar',
  P: 'Papa',
  Q: 'Quebec',
  R: 'Romeo',
  S: 'Sierra',
  T: 'Tango',
  U: 'Uniform',
  V: 'Victor',
  W: 'Whiskey',
  X: 'X-ray',
  Y: 'Yankee',
  Z: 'Zulu',
};

/** Spell characters the ICAO way: "45MP" → "four five Mike Papa". */
export const spell = (s: string): string =>
  [...s.toUpperCase()]
    .map((c) => (c === '.' ? 'decimal' : (SPOKEN_DIGIT[+c] ?? SPOKEN_LETTER[c] ?? c)))
    .join(' ');

/** "KLM1234" → "KLM one two three four"; "BAW432" → "Speedbird four three two". */
export function spokenCallsign(callsign: string, airlines: readonly Airline[]): string {
  const tel = telephonyOf(callsign, airlines);
  return `${tel === 'KLM' ? 'K L M' : tel} ${spell(callsign.slice(3))}`;
}
