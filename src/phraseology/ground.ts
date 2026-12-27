import type { Airline } from '../core';
import type { GroundCommand, Facing, TaxiGoal } from '../core/ground/types';
import type { GroundMap } from '../core/ground/map';
import { typeMatches, typeName } from '../core/commands/apply';
import { ALL_DESTINATIONS } from '../core/ground/groundTraffic';
import { matchCallsign, spell, spokenCallsign } from './callsign';
import { DIGITS, PHONETIC, similarity, words } from './normalize';
import type { Issue } from './parser';
import type { Phrase } from './phrases';

export interface GroundParseContext {
  map: GroundMap;
  airlines: readonly Airline[];
  aircraft: readonly {
    callsign: string;
    type: string;
    kind: 'arrival' | 'departure';
    stand: string | null;
    destination?: string;
  }[];
  towerName: string;
  towerMhz: string;
  defaultCallsign?: string;
  pro?: boolean;
}

export interface GroundParseResult {
  callsign: string | null;
  confidence: number;
  ambiguous: boolean;
  commands: GroundCommand[];
  issues: Issue[];
  unknown: string[];
  negative: boolean;
  /** The destination sounded wrong; the session should confirm before clearing. */
  confirmDestination?: boolean;
}

const PHONETIC_LETTER: Record<string, string> = {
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

const DIGIT: Record<string, string> = { ...DIGITS, to: '2', too: '2', for: '4' };
const SOFT = new Set(['and', 'then', 'the', 'a', 'an']);
const CMD_START = new Set([
  'startup',
  'start',
  'pushback',
  'taxi',
  'hold',
  'holdshort',
  'holding',
  'continue',
  'resume',
  'give',
  'contact',
  'say',
  'standby',
  'cleared',
  'route',
  'line',
  'lineup',
  'cross',
  'backtrack',
  'negative',
  'correction',
  'stop',
]);

function isCmdStart(w: string | undefined): boolean {
  return w !== undefined && CMD_START.has(w);
}

interface Index {
  stands: Set<string>;
  runwayHolds: Set<string>;
  intermediateHolds: Set<string>;
  taxiways: Set<string>;
}

function buildIndex(map: GroundMap): Index {
  const stands = new Set<string>();
  for (const s of map.stands) if (!s.unused) stands.add(s.id.toUpperCase());
  const runwayHolds = new Set<string>();
  const intermediateHolds = new Set<string>();
  for (const h of map.holds) {
    if (h.id === 'Q' || h.id === 'R') continue;
    if (h.kind === 'runway') runwayHolds.add(h.id.toUpperCase());
    else intermediateHolds.add(h.id.toUpperCase());
  }
  const taxiways = new Set<string>();
  for (const t of map.json.taxiways) {
    if (!t.ref || t.status !== 'open') continue;
    const r = t.ref.toUpperCase();
    if (r === 'Q' || r === 'R' || r === 'J') continue;
    taxiways.add(r);
  }
  return { stands, runwayHolds, intermediateHolds, taxiways };
}

function readNum(ws: readonly string[], i: number): { s: string; n: number; next: number } | null {
  let j = i;
  let s = '';
  while (j < ws.length) {
    const w = ws[j]!;
    if (/^\d+$/.test(w)) {
      s += w;
      j++;
      continue;
    }
    if (w in DIGIT) {
      s += DIGIT[w];
      j++;
      continue;
    }
    break;
  }
  if (!s) return null;
  return { s, n: parseInt(s, 10), next: j };
}

function readLetter(ws: readonly string[], i: number): { letter: string; next: number } | null {
  const w = ws[i];
  if (!w) return null;
  if (w in PHONETIC) return { letter: PHONETIC[w]!.toUpperCase(), next: i + 1 };
  if (w === 'eco') return { letter: 'E', next: i + 1 }; // common ASR mishearing
  if (w.length === 1 && /^[a-z]$/.test(w)) return { letter: w.toUpperCase(), next: i + 1 };
  // two-word phonetic split by ASR ("fox trot")
  const w2 = ws[i + 1];
  if (w2) {
    const combo = w + w2;
    if (combo in PHONETIC) return { letter: PHONETIC[combo]!.toUpperCase(), next: i + 2 };
  }
  return null;
}

function readStandId(ws: readonly string[], i: number): { id: string; next: number } | null {
  let j = i;
  if (ws[j] === 'stand') j++;
  let prefix = '';
  const l = readLetter(ws, j);
  if (l && (l.letter === 'N' || l.letter === 'D')) {
    const numAfter = readNum(ws, l.next);
    if (numAfter) {
      prefix = l.letter;
      j = l.next;
    }
  }
  const num = readNum(ws, j);
  if (!num) return null;
  return { id: prefix + num.s.replace(/^0+(?=\d)/, ''), next: num.next };
}

function readHoldId(ws: readonly string[], i: number): { id: string; next: number } | null {
  const l = readLetter(ws, i);
  if (!l) return null;
  const num = readNum(ws, l.next);
  if (num) return { id: l.letter + num.s, next: num.next };
  return { id: l.letter, next: l.next };
}

function readTwName(
  ws: readonly string[],
  i: number,
  taxiways: Set<string>,
): { name: string; next: number } | null {
  const l = readLetter(ws, i);
  if (!l) return null;
  const num = readNum(ws, l.next);
  if (num) {
    const combined = l.letter + num.s;
    if (taxiways.has(combined)) return { name: combined, next: num.next };
    return { name: l.letter, next: l.next };
  }
  return { name: l.letter, next: l.next };
}

function isHoldingPoint(ws: readonly string[], i: number): boolean {
  return (ws[i] === 'holding' || ws[i] === 'hold') && ws[i + 1] === 'decimal';
}

function isHoldShort(ws: readonly string[], i: number): boolean {
  if (ws[i] === 'holdshort') return true;
  if (ws[i] === 'holding' && ws[i + 1] === 'short') return true;
  return false;
}

function holdShortLen(ws: readonly string[], i: number): number {
  if (ws[i] === 'holdshort') return 1;
  if (ws[i] === 'holding' && ws[i + 1] === 'short') return 2;
  return 0;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function textPlaceName(id: string): string {
  const m = id.match(/^([A-Z])(\d+)?$/);
  if (!m) return id;
  const letter = PHONETIC_LETTER[m[1]!] ?? m[1]!;
  return m[2] ? `${letter} ${m[2]}` : letter;
}

function spokenPlaceName(id: string): string {
  const m = id.match(/^([A-Z])(\d+)?$/);
  if (!m) return spell(id);
  const letter = PHONETIC_LETTER[m[1]!] ?? m[1]!;
  return m[2] ? `${letter} ${spell(m[2])}` : letter;
}

function textStandId(id: string): string {
  return `stand ${id}`;
}

function spokenStandId(id: string): string {
  return `stand ${spell(id)}`;
}

function freqKey(s: string): string {
  return s.replace('.', '').replace(/0+$/, '');
}

function readFreq(ws: readonly string[], i: number): { text: string; next: number } | null {
  const whole = readNum(ws, i);
  if (!whole) return null;
  const sep = ws[whole.next];
  if ((sep === 'decimal' || sep === 'point') && whole.next + 1 < ws.length) {
    const frac = readNum(ws, whole.next + 1);
    if (frac) return { text: `${whole.s}.${frac.s}`, next: frac.next };
  }
  return { text: whole.s, next: whole.next };
}

function said(ws: readonly string[], from: number, to: number): string {
  // The normalizer writes "point" as "decimal": show the player the word they said.
  return ws
    .slice(from, to)
    .join(' ')
    .replace(/\b(hold|holding) decimal\b/g, '$1 point');
}

const both = (text: string, speech = text): Phrase => ({ text, speech });
const join = (parts: Phrase[], sep = ', '): Phrase => ({
  text: parts.map((p) => p.text).join(sep),
  speech: parts.map((p) => p.speech).join(sep),
});

function consumeUntilCmd(ws: readonly string[], i: number): number {
  let j = i;
  while (j < ws.length) {
    const w = ws[j]!;
    if (
      w === 'pushback' ||
      w === 'taxi' ||
      w === 'holdshort' ||
      w === 'say' ||
      w === 'standby' ||
      w === 'contact' ||
      w === 'give' ||
      w === 'stop' ||
      w === 'lineup' ||
      w === 'cross' ||
      w === 'backtrack' ||
      w === 'startup' ||
      w === 'negative' ||
      w === 'correction'
    )
      break;
    if (w === 'start' && ws[j + 1] === 'up') break;
    if (w === 'hold' && (ws[j + 1] === 'position' || ws[j + 1] === 'decimal')) break;
    if (w === 'holding' && (ws[j + 1] === 'decimal' || ws[j + 1] === 'short')) break;
    if (w === 'continue' || w === 'resume') break;
    if (w === 'cleared' || w === 'route') break;
    if (w === 'line' && ws[j + 1] === 'up') break;
    j++;
  }
  return j;
}

interface Hit {
  cmd?: GroundCommand;
  cmds?: GroundCommand[];
  issues: Issue[];
  next: number;
  confirmDestination?: boolean;
}

function resolveGiveWay(target: string[], ctx: GroundParseContext, self: string): string | null {
  const cleaned = target.filter((w) => w !== 'the' && w !== 'a' && w !== 'an');
  if (cleaned.length === 0) return null;
  const others = ctx.aircraft.filter((a) => a.callsign !== self).map((a) => a.callsign);
  const m = matchCallsign(cleaned, others, ctx.airlines);
  if (m.callsign && !m.ambiguous) return m.callsign;
  const desc = cleaned.join(' ');
  const matching = ctx.aircraft.filter((a) => a.callsign !== self && typeMatches(desc, a.type));
  if (matching.length === 1) return matching[0]!.callsign;
  return null;
}

function spokenDescType(name: string): string {
  return name
    .replace(/\b([A-Z])(\d+)\b/g, (_, l: string, d: string) => `${l} ${spell(d)}`)
    .replace(/\b(\d{2,4})\b/g, (d) => spell(d));
}

function groundTypeName(type: string): string {
  if (type === 'AT72') return 'ATR 72';
  if (type === 'DH8D') return 'Dash 8';
  return typeName(type);
}

function groundTypeSpeech(type: string): string {
  if (type === 'AT72') return 'A T R seventy two';
  if (type === 'DH8D') return 'Dash eight';
  return spokenDescType(typeName(type));
}

function goalPhrase(goal: TaxiGoal, runway?: string): Phrase {
  if (goal.kind === 'stand') return both(textStandId(goal.id), spokenStandId(goal.id));
  const name = both(textPlaceName(goal.id), spokenPlaceName(goal.id));
  const parts = [both('holding point'), name];
  if (runway) parts.push(both(`runway ${runway}`, `runway ${spell(runway)}`));
  return join(parts, ' ');
}

function viaPhrase(via: string[]): Phrase | null {
  if (via.length === 0) return null;
  const text = via.map((v) => textPlaceName(v)).join(', ');
  const speech = via.map((v) => spokenPlaceName(v)).join(', ');
  return both(`via ${text}`, `via ${speech}`);
}

function holdShortPhrase(of: string): Phrase {
  return both(`hold short of ${textPlaceName(of)}`, `hold short of ${spokenPlaceName(of)}`);
}

function giveWayPhrase(to: string, ctx: GroundParseContext): Phrase {
  const target = ctx.aircraft.find((a) => a.callsign === to);
  if (target) {
    const familyMatches = ctx.aircraft.filter((a) => typeMatches(target.type, a.type));
    if (familyMatches.length === 1) {
      const tn = groundTypeName(target.type);
      return both(`give way to the ${tn}`, `give way to the ${groundTypeSpeech(target.type)}`);
    }
  }
  return both(`give way to ${to}`, `give way to ${spokenCallsign(to, ctx.airlines)}`);
}

function contactTowerPhrase(ctx: GroundParseContext): Phrase {
  return both(`contact ${ctx.towerName} ${ctx.towerMhz}`, `contact ${ctx.towerName} ${spell(ctx.towerMhz)}`);
}

function groundPhraseOne(
  cmd: GroundCommand,
  ctx: GroundParseContext,
  ac?: GroundParseContext['aircraft'][number],
): Phrase {
  switch (cmd.type) {
    case 'clearance': {
      const dest = ac?.destination ?? 'destination';
      return both(`cleared to ${dest}, departure runway 02`, `cleared to ${dest}, departure runway zero two`);
    }
    case 'startup':
      return both('start up approved');
    case 'pushback':
      if (cmd.facing) return both(`pushback approved, facing ${cmd.facing}`);
      return both('pushback approved');
    case 'taxi': {
      const bits: Phrase[] = [both('taxi to')];
      const isRunwayHold = ctx.map.holds.some((h) => h.id === cmd.to.id && h.kind === 'runway');
      const rw = cmd.to.kind === 'hold' && isRunwayHold ? '02' : undefined;
      bits.push(goalPhrase(cmd.to, rw));
      const v = viaPhrase(cmd.via);
      if (v) bits.push(v);
      let p = join(bits, ' ');
      if (cmd.holdShort) p = join([p, holdShortPhrase(cmd.holdShort)]);
      return p;
    }
    case 'holdShort':
      return holdShortPhrase(cmd.of);
    case 'holdPosition':
      return both('hold position');
    case 'continueTaxi':
      return both('continue taxi');
    case 'giveWay':
      return giveWayPhrase(cmd.to, ctx);
    case 'contactTower':
      return contactTowerPhrase(ctx);
    case 'sayAgain':
      return both('say again');
    case 'standby':
      return both('standby');
    case 'towBack':
      return both('tow back');
  }
}

export function groundPhrase(
  callsign: string,
  cmds: readonly GroundCommand[],
  ctx: GroundParseContext,
): Phrase {
  const cs = both(callsign, spokenCallsign(callsign, ctx.airlines));
  const ac = ctx.aircraft.find((a) => a.callsign === callsign);
  const parts: Phrase[] = [cs, ...cmds.map((cmd) => groundPhraseOne(cmd, ctx, ac))];
  return join(parts);
}

export function groundReadback(
  callsign: string,
  cmds: readonly GroundCommand[],
  ctx: GroundParseContext,
): Phrase {
  const cs = both(callsign, spokenCallsign(callsign, ctx.airlines));
  const ac = ctx.aircraft.find((a) => a.callsign === callsign);
  const parts: Phrase[] = [];
  for (const cmd of cmds) parts.push(groundReadbackOne(cmd, ctx, ac));
  parts.push(cs);
  return join(parts);
}

function groundReadbackOne(
  cmd: GroundCommand,
  ctx: GroundParseContext,
  ac?: GroundParseContext['aircraft'][number],
): Phrase {
  switch (cmd.type) {
    case 'clearance': {
      const dest = ac?.destination ?? 'destination';
      return both(`Cleared to ${dest}, departure runway 02`, `Cleared to ${dest}, departure runway zero two`);
    }
    case 'startup':
      return both('Start up approved');
    case 'pushback':
      if (cmd.facing) return both(`Pushback approved, facing ${cmd.facing}`);
      return both('Pushback approved');
    case 'taxi': {
      const bits: Phrase[] = [];
      const isRunwayHold = ctx.map.holds.some((h) => h.id === cmd.to.id && h.kind === 'runway');
      const rw = cmd.to.kind === 'hold' && isRunwayHold ? '02' : undefined;
      if (cmd.to.kind === 'hold') {
        const name = both(textPlaceName(cmd.to.id), spokenPlaceName(cmd.to.id));
        bits.push(join([both('Holding point'), name], ' '));
        if (rw) bits.push(both(`runway ${rw}`, `runway ${spell(rw)}`));
      } else {
        bits.push(both(textStandId(cmd.to.id), spokenStandId(cmd.to.id)));
      }
      const v = viaPhrase(cmd.via);
      if (v) bits.push(v);
      let p = join(bits, ' ');
      p = { text: cap(p.text), speech: cap(p.speech) };
      if (cmd.holdShort) {
        const hs = both(
          `holding short of ${textPlaceName(cmd.holdShort)}`,
          `holding short of ${spokenPlaceName(cmd.holdShort)}`,
        );
        p = join([p, hs]);
      }
      return p;
    }
    case 'holdShort':
      return both(`Holding short of ${textPlaceName(cmd.of)}`, `Holding short of ${spokenPlaceName(cmd.of)}`);
    case 'holdPosition':
      return both('Holding position');
    case 'continueTaxi':
      return both('Continuing');
    case 'giveWay': {
      const gw = giveWayPhrase(cmd.to, ctx);
      return {
        text: cap(gw.text.replace(/^give way/, 'Giving way')),
        speech: cap(gw.speech.replace(/^give way/, 'Giving way')),
      };
    }
    case 'contactTower':
      return both(`${ctx.towerName} ${ctx.towerMhz}`, `${ctx.towerName} ${spell(ctx.towerMhz)}`);
    case 'sayAgain':
      return both('Say again');
    case 'standby':
      return both('Standing by');
    case 'towBack':
      return both('Tow back');
  }
}

export function groundCall(
  what: 'vacated' | 'clearance' | 'startup' | 'pushback' | 'taxi' | 'holding',
  ac: {
    callsign: string;
    type: string;
    kind: 'arrival' | 'departure';
    stand: string | null;
    destination?: string;
    hold?: string;
  },
  ctx: GroundParseContext,
): Phrase {
  const cs = both(ac.callsign, spokenCallsign(ac.callsign, ctx.airlines));
  const groundName = ctx.towerName.replace(/\bTower\b/, 'Ground');
  const st = both(groundName);
  const type = both(groundTypeName(ac.type), groundTypeSpeech(ac.type));
  const stand = ac.stand ? both(textStandId(ac.stand), spokenStandId(ac.stand)) : null;
  switch (what) {
    case 'vacated':
      return join([st, cs, type, both('runway vacated, request taxi')]);
    case 'clearance': {
      const dest = ac.destination ?? 'destination';
      return join([st, cs, type, ...(stand ? [stand] : []), both(`request clearance to ${dest}`)]);
    }
    case 'startup':
      return join([st, cs, type, ...(stand ? [stand] : []), both('request start up')]);
    case 'pushback':
      return join([st, cs, type, ...(stand ? [stand] : []), both('request pushback')]);
    case 'taxi':
      return join([st, cs, type, both('request taxi')]);
    case 'holding': {
      const hold = ac.hold ?? ac.stand ?? 'L';
      const hp = both(`holding point ${textPlaceName(hold)}`, `holding point ${spokenPlaceName(hold)}`);
      return join([st, cs, type, hp]);
    }
  }
}

export function groundChip(cmd: GroundCommand): string {
  switch (cmd.type) {
    case 'taxi': {
      const goal = cmd.to.kind === 'stand' ? `STAND ${cmd.to.id}` : cmd.to.id;
      const via = cmd.via.length ? ` via ${cmd.via.join(' ')}` : '';
      const hs = cmd.holdShort ? ` HS ${cmd.holdShort}` : '';
      return `TAXI ${goal}${via}${hs}`;
    }
    case 'pushback':
      return cmd.facing ? `PUSH ${cmd.facing}` : 'PUSH';
    case 'holdShort':
      return `HOLD SHORT ${cmd.of}`;
    case 'giveWay':
      return `GIVE WAY ${cmd.to}`;
    case 'contactTower':
      return 'TOWER';
    case 'startup':
      return 'START UP';
    case 'clearance':
      return 'CLEARANCE';
    case 'holdPosition':
      return 'HOLD';
    case 'continueTaxi':
      return 'CONTINUE';
    case 'sayAgain':
      return 'SAY AGAIN';
    case 'standby':
      return 'STANDBY';
    case 'towBack':
      return 'TOW';
  }
}

export const GROUND_RULE_TEXT: Record<string, string> = {
  startupCleared: 'Use "start up approved", not "cleared", for a start-up.',
  pushbackCleared: 'Use "pushback approved", not "cleared", for pushback.',
  holdingPointIntermediate: 'P2 is an intermediate hold; say "hold short of Papa 2".',
  viaMissing: 'Give a taxi route with "via".',
  runwayMissing: 'Give the runway with a runway holding point.',
  stopWord: 'Say "hold position", not "stop".',
  frequencyMissing: 'Give the tower frequency when handing over.',
  frequencyWrong: 'That is not the tower frequency.',
  runwayNotYours: 'Runway clearances come from Tower, not Ground.',
  unknownPlace: 'That stand, hold or taxiway is not on the map.',
  giveWayWho: 'Say which aircraft to give way to (callsign or type).',
  alreadyOnGround: 'They are already on Ground.',
};

function parseTaxi(
  rest: readonly string[],
  i: number,
  idx: Index,
  ctx: GroundParseContext,
  callsign: string,
): Hit {
  // i is at "taxi"
  let j = i + 1;
  let goal: TaxiGoal | null = null;
  const via: string[] = [];
  let holdShort: string | undefined;
  let sawVia = false;
  let goalSaid = '';
  let runwayGiven = false;
  let goalWasIntermediateHoldingPoint = false;
  const issues: Issue[] = [];

  let progressed = true;
  while (j < rest.length && progressed) {
    progressed = false;
    if (j < rest.length && SOFT.has(rest[j]!)) {
      j++;
      progressed = true;
      continue;
    }

    // inline hold short (before consuming 'to' which might be meaningless)
    if (isHoldShort(rest, j)) {
      let k = j + holdShortLen(rest, j);
      if (rest[k] === 'of') k++;
      // "hold short of runway 02" - allowed, means the runway hold on the way; ignore
      if (rest[k] === 'runway') {
        const rn = readNum(rest, k + 1);
        if (rn) {
          j = rn.next;
          progressed = true;
          continue;
        }
        j = k + 1;
        progressed = true;
        continue;
      }
      const hs = readHoldId(rest, k);
      if (hs) {
        const hsId = hs.id;
        // validate: must be intermediate hold or taxiway name
        if (!idx.intermediateHolds.has(hsId) && !idx.taxiways.has(hsId) && !idx.runwayHolds.has(hsId)) {
          issues.push({
            severity: 'error',
            rule: 'unknownPlace',
            said: said(rest, k, hs.next),
            expected: '',
          });
          return { issues, next: hs.next };
        }
        holdShort = hsId;
        j = hs.next;
        progressed = true;
        continue;
      }
    }

    // via list
    if (rest[j] === 'via') {
      sawVia = true;
      let k = j + 1;
      while (k < rest.length) {
        while (k < rest.length && (SOFT.has(rest[k]!) || rest[k] === 'then')) k++;
        if (isHoldShort(rest, k)) break;
        // stop at command starters / goal markers
        if (
          (rest[k] === 'to' || rest[k] === 'too') &&
          (rest[k + 1] === 'stand' || isHoldingPoint(rest, k + 1))
        )
          break;
        if (rest[k] === 'stand' && readStandId(rest, k)) break;
        if (isHoldingPoint(rest, k)) break;
        if (isCmdStart(rest[k]) && rest[k] !== 'hold') break;
        const tw = readTwName(rest, k, idx.taxiways);
        if (!tw) break;
        if (!idx.taxiways.has(tw.name)) {
          issues.push({
            severity: 'error',
            rule: 'unknownPlace',
            said: said(rest, k, tw.next),
            expected: '',
          });
          return { issues, next: tw.next };
        }
        via.push(tw.name);
        k = tw.next;
      }
      j = k;
      progressed = true;
      continue;
    }

    // goal
    {
      const k = j;
      const atTo = rest[k] === 'to' || rest[k] === 'too' || rest[k] === 'for';
      const gk = atTo ? k + 1 : k;
      if (rest[gk] === 'stand') {
        const st = readStandId(rest, gk);
        if (st) {
          if (!idx.stands.has(st.id)) {
            issues.push({
              severity: 'error',
              rule: 'unknownPlace',
              said: said(rest, gk, st.next),
              expected: '',
            });
            return { issues, next: st.next };
          }
          goal = { kind: 'stand', id: st.id };
          goalSaid = said(rest, atTo ? k : gk, st.next);
          j = st.next;
          progressed = true;
          continue;
        }
      }
      if (isHoldingPoint(rest, gk)) {
        const hpStart = atTo ? k : gk;
        const hk = gk + 2; // skip holding/hold + decimal
        const hid = readHoldId(rest, hk);
        if (hid) {
          const id = hid.id;
          const isRunway = idx.runwayHolds.has(id);
          const isInter = idx.intermediateHolds.has(id);
          if (!isRunway && !isInter) {
            issues.push({
              severity: 'error',
              rule: 'unknownPlace',
              said: said(rest, hk, hid.next),
              expected: '',
            });
            return { issues, next: hid.next };
          }
          goal = { kind: 'hold', id };
          goalSaid = said(rest, hpStart, hid.next);
          j = hid.next;
          if (rest[j] === 'runway') {
            const rn = readNum(rest, j + 1);
            if (rn) {
              runwayGiven = true;
              j = rn.next;
            }
          }
          if (isInter) goalWasIntermediateHoldingPoint = true;
          progressed = true;
          continue;
        }
      }
      // bare goal: number or N/D+number = stand, letter that is a runway hold = hold
      const bareSt = readStandId(rest, gk);
      if (bareSt) {
        if (!idx.stands.has(bareSt.id)) {
          if (atTo || !sawVia) {
            issues.push({
              severity: 'error',
              rule: 'unknownPlace',
              said: said(rest, gk, bareSt.next),
              expected: '',
            });
            return { issues, next: bareSt.next };
          }
        } else {
          goal = { kind: 'stand', id: bareSt.id };
          goalSaid = said(rest, atTo ? k : gk, bareSt.next);
          j = bareSt.next;
          progressed = true;
          continue;
        }
      }
      const bareH = readHoldId(rest, gk);
      if (bareH && idx.runwayHolds.has(bareH.id)) {
        goal = { kind: 'hold', id: bareH.id };
        goalSaid = said(rest, atTo ? k : gk, bareH.next);
        j = bareH.next;
        progressed = true;
        continue;
      }
    }
  }

  if (!goal) {
    // no goal found - not a valid taxi command
    return { issues: [], next: i + 1 };
  }

  const cmd: GroundCommand = { type: 'taxi', to: goal, via, ...(holdShort ? { holdShort } : {}) };
  const exp = groundPhrase(callsign, [cmd], ctx).text;

  if (goalWasIntermediateHoldingPoint) {
    issues.push({
      severity: 'warn',
      rule: 'holdingPointIntermediate',
      said: goalSaid,
      expected: groundPhrase(callsign, [cmd], ctx).text,
    });
  }
  if (goal.kind === 'hold' && idx.runwayHolds.has(goal.id) && !runwayGiven) {
    issues.push({ severity: 'info', rule: 'runwayMissing', said: goalSaid, expected: exp });
  }
  if (!sawVia || via.length === 0) {
    // don't nag if goal is stand and no via is kind of normal? problem says "viaMissing (info): a taxi without a route"
    issues.push({ severity: 'info', rule: 'viaMissing', said: said(rest, i, j), expected: exp });
  }

  // rebuild expected with actual via/holdShort (exp already has them)
  // fix expected for all issues to be the full correct phrase
  for (const is of issues) if (!is.expected) is.expected = exp;

  return { cmd, issues, next: j };
}

function parseHoldShortStandalone(rest: readonly string[], i: number, idx: Index): Hit | null {
  if (!isHoldShort(rest, i)) return null;
  let j = i + holdShortLen(rest, i);
  if (rest[j] === 'of') j++;
  // "hold short of runway 02" - allowed, means the runway hold on the way; ignore
  if (rest[j] === 'runway') {
    const rn = readNum(rest, j + 1);
    if (rn) return { issues: [], next: rn.next };
    return { issues: [], next: j + 1 };
  }
  const hs = readHoldId(rest, j);
  if (!hs) return null;
  const id = hs.id;
  if (!idx.intermediateHolds.has(id) && !idx.taxiways.has(id) && !idx.runwayHolds.has(id)) {
    return {
      issues: [{ severity: 'error', rule: 'unknownPlace', said: said(rest, j, hs.next), expected: '' }],
      next: hs.next,
    };
  }
  return { cmd: { type: 'holdShort', of: id }, issues: [], next: hs.next };
}

function parseOne(
  rest: readonly string[],
  i: number,
  idx: Index,
  ctx: GroundParseContext,
  callsign: string,
): Hit | null {
  const w = rest[i]!;

  // standby
  if (w === 'standby') {
    // what follows ("for pushback") is filtered in parseGround, so "hold position" still counts
    return { cmd: { type: 'standby' }, issues: [], next: i + 1 };
  }

  // say again
  if (w === 'say' && rest[i + 1] === 'again') {
    return { cmd: { type: 'sayAgain' }, issues: [], next: i + 2 };
  }

  // hold position
  if (w === 'hold' && rest[i + 1] === 'position') {
    return { cmd: { type: 'holdPosition' }, issues: [], next: i + 2 };
  }
  if (w === 'stop') {
    const cmd: GroundCommand = { type: 'holdPosition' };
    const exp = groundPhrase(callsign, [cmd], ctx).text;
    return {
      cmd,
      issues: [{ severity: 'info', rule: 'stopWord', said: 'stop', expected: exp }],
      next: i + 1,
    };
  }

  // continue / resume
  if (w === 'continue' && rest[i + 1] === 'taxi') {
    return { cmd: { type: 'continueTaxi' }, issues: [], next: i + 2 };
  }
  if (w === 'resume' && rest[i + 1] === 'taxi') {
    return { cmd: { type: 'continueTaxi' }, issues: [], next: i + 2 };
  }
  if (w === 'continue') {
    return { cmd: { type: 'continueTaxi' }, issues: [], next: i + 1 };
  }

  // start up approved
  if (w === 'startup' || (w === 'start' && rest[i + 1] === 'up')) {
    const j = w === 'startup' ? i + 1 : i + 2;
    if (rest[j] === 'approved') {
      return { cmd: { type: 'startup' }, issues: [], next: j + 1 };
    }
    if (rest[j] === 'cleared') {
      const cmd: GroundCommand = { type: 'startup' };
      const exp = groundPhrase(callsign, [cmd], ctx).text;
      return {
        cmd,
        issues: [{ severity: 'warn', rule: 'startupCleared', said: said(rest, i, j + 1), expected: exp }],
        next: j + 1,
      };
    }
    // bare "start up" / "startup" - accept
    return { cmd: { type: 'startup' }, issues: [], next: j };
  }
  // ASR garbles of "start up approved" (only when "approved" follows directly)
  if (w === 'started' && rest[i + 1] === 'approved') {
    return { cmd: { type: 'startup' }, issues: [], next: i + 2 };
  }
  if (w === 'instead' && rest[i + 1] === 'of' && rest[i + 2] === 'approved') {
    return { cmd: { type: 'startup' }, issues: [], next: i + 3 };
  }
  if (w === 'start' && (rest[i + 1] === 'of' || rest[i + 1] === 'a') && rest[i + 2] === 'approved') {
    return { cmd: { type: 'startup' }, issues: [], next: i + 3 };
  }

  // pushback
  if (w === 'pushback' || w === 'push') {
    let j = i + 1;
    if (w === 'push' && rest[j] === 'back') j++;
    // "push and start approved" / "pushback and start up approved"
    if (rest[j] === 'and' && (rest[j + 1] === 'start' || rest[j + 1] === 'startup')) {
      let k = j + 1;
      if (rest[k] === 'startup') k++;
      else {
        k++;
        if (rest[k] === 'up') k++;
      }
      if (rest[k] === 'approved') k++;
      return { cmds: [{ type: 'startup' }, { type: 'pushback' }], issues: [], next: k };
    }
    let cleared = false;
    if (rest[j] === 'approved') {
      j++;
    } else if (rest[j] === 'cleared') {
      cleared = true;
      j++;
    }
    let facing: Facing | undefined;
    if (rest[j] === 'facing' || rest[j] === 'face') {
      if (rest[j + 1] === 'south' || rest[j + 1] === 'north') {
        facing = rest[j + 1] as Facing;
        j += 2;
      }
    } else if (rest[j] === 'tail') {
      if (rest[j + 1] === 'north') {
        facing = 'south';
        j += 2;
      } else if (rest[j + 1] === 'south') {
        facing = 'north';
        j += 2;
      }
    }
    const cmd: GroundCommand = facing ? { type: 'pushback', facing } : { type: 'pushback' };
    const issues: Issue[] = [];
    if (cleared) {
      const exp = groundPhrase(callsign, [cmd], ctx).text;
      issues.push({
        severity: 'warn',
        rule: 'pushbackCleared',
        said: said(rest, i, facing ? j - 2 : j),
        expected: exp,
      });
    }
    return { cmd, issues, next: j };
  }

  // runwayNotYours / clearance
  if (w === 'lineup' || (w === 'line' && rest[i + 1] === 'up')) {
    let j = w === 'lineup' ? i + 1 : i + 2;
    while (j < rest.length && ['and', 'wait', 'weight', 'runway', 'holding', 'decimal'].includes(rest[j]!))
      j++;
    const rn = readNum(rest, j);
    if (rn) j = rn.next;
    const exp = `contact ${ctx.towerName} ${ctx.towerMhz}`;
    return {
      issues: [{ severity: 'error', rule: 'runwayNotYours', said: said(rest, i, j), expected: exp }],
      next: j,
    };
  }
  if (w === 'cross') {
    let j = i + 1;
    while (j < rest.length && ['the', 'runway'].includes(rest[j]!)) j++;
    const rn = readNum(rest, j);
    if (rn) j = rn.next;
    // consume "at ..." if any
    if (rest[j] && !isCmdStart(rest[j]) && !SOFT.has(rest[j]!)) j = consumeUntilCmd(rest, j);
    const exp = `contact ${ctx.towerName} ${ctx.towerMhz}`;
    return {
      issues: [
        { severity: 'error', rule: 'runwayNotYours', said: said(rest, i, Math.min(j, i + 6)), expected: exp },
      ],
      next: j,
    };
  }
  if (w === 'backtrack') {
    let j = i + 1;
    while (j < rest.length && ['runway', 'and', 'lineup', 'line', 'up', 'via'].includes(rest[j]!)) j++;
    const rn = readNum(rest, j);
    if (rn) j = rn.next;
    const exp = `contact ${ctx.towerName} ${ctx.towerMhz}`;
    return {
      issues: [{ severity: 'error', rule: 'runwayNotYours', said: said(rest, i, j), expected: exp }],
      next: j,
    };
  }

  if (w === 'cleared' || (w === 'route' && (rest[i + 1] === 'clearance' || rest[i + 1] === 'cleared'))) {
    // runwayNotYours checks
    const w1 = rest[i + 1];
    const w2 = rest[i + 2];
    const isLand = w === 'cleared' && (w1 === 'land' || ((w1 === 'to' || w1 === 'too') && w2 === 'land'));
    const isTakeoff =
      w === 'cleared' &&
      (w1 === 'takeoff' ||
        (w1 === 'take' && (w2 === 'off' || w2 === 'of')) ||
        (w1 === 'for' && (w2 === 'takeoff' || w2 === 'take' || w2 === 'immediate')));
    if (isLand || isTakeoff) {
      let j = i + 1;
      while (
        j < rest.length &&
        ['to', 'too', 'for', 'land', 'takeoff', 'take', 'off', 'of', 'immediate', 'departure'].includes(
          rest[j]!,
        )
      )
        j++;
      const exp = `contact ${ctx.towerName} ${ctx.towerMhz}`;
      return {
        issues: [{ severity: 'error', rule: 'runwayNotYours', said: said(rest, i, j), expected: exp }],
        next: j,
      };
    }
    // route clearance
    let j = i + 1;
    if (w === 'route') j = i + 2; // past "route clearance" / "route cleared"
    let hasTo = false;
    if (rest[j] === 'to' || rest[j] === 'too' || rest[j] === 'for') {
      hasTo = true;
      j++;
    }
    const destStart = j;
    let destEnd = destStart;
    while (destEnd < rest.length) {
      const dw = rest[destEnd]!;
      if (dw === 'departure' || dw === 'runway' || dw === 'via') break;
      if (isCmdStart(dw)) break;
      destEnd++;
    }
    const destWords = rest.slice(destStart, destEnd);
    const endJ = consumeUntilCmd(rest, j);

    if (hasTo && destWords.length > 0) {
      const destText = destWords.join(' ').toLowerCase().trim();
      if (!['as filed', 'filed', 'destination'].includes(destText)) {
        const ac = ctx.aircraft.find((a) => a.callsign === callsign);
        const ownDest = ac?.destination;
        if (ownDest) {
          const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
          const saidFull = norm(destWords.join(''));
          const saidFirst = norm(destWords[0] ?? '');
          const saidTwo = norm(destWords.slice(0, 2).join(''));
          const scoreAgainst = (dest: string) => {
            const d = norm(dest);
            let best = similarity(saidFull, d);
            if (saidFirst) best = Math.max(best, similarity(saidFirst, d));
            if (destWords.length >= 2 && saidTwo) best = Math.max(best, similarity(saidTwo, d));
            return best;
          };
          const ownScore = scoreAgainst(ownDest);
          let bestOther = 0;
          for (const d of ALL_DESTINATIONS) {
            if (norm(d) === norm(ownDest)) continue;
            const s = scoreAgainst(d);
            if (s > bestOther) bestOther = s;
          }
          if (ownScore < 0.4 || (bestOther >= 0.75 && bestOther > ownScore)) {
            return { issues: [], next: endJ, confirmDestination: true };
          }
        }
      }
    }
    return { cmd: { type: 'clearance' }, issues: [], next: endJ };
  }

  // taxi
  if (w === 'taxi') {
    return parseTaxi(rest, i, idx, ctx, callsign);
  }

  // hold short standalone
  const hs = parseHoldShortStandalone(rest, i, idx);
  if (hs) return hs;

  // give way
  if (w === 'give' && rest[i + 1] === 'way') {
    let j = i + 2;
    if (rest[j] === 'to') j++;
    const start = j;
    while (j < rest.length) {
      const ww = rest[j]!;
      if (ww === 'on' || ww === 'from') break;
      if (isCmdStart(ww)) break;
      j++;
    }
    const targetWords = rest.slice(start, j);
    let k = j;
    // consume trailing location phrase like "on the apron", "from your right"
    while (k < rest.length && !isCmdStart(rest[k]!)) {
      // but don't eat a command start
      if (rest[k] === 'and' || rest[k] === 'then') break;
      // stop if it looks like a new instruction
      const wk = rest[k]!;
      if (
        wk === 'taxi' ||
        wk === 'hold' ||
        wk === 'holdshort' ||
        wk === 'continue' ||
        wk === 'contact' ||
        wk === 'pushback' ||
        wk === 'cleared' ||
        wk === 'say' ||
        wk === 'startup' ||
        wk === 'stop'
      )
        break;
      if (wk === 'start' && rest[k + 1] === 'up') break;
      k++;
    }
    const who = resolveGiveWay(targetWords, ctx, callsign);
    if (who) {
      return { cmd: { type: 'giveWay', to: who }, issues: [], next: k };
    }
    const saidTarget = said(rest, start, j) || said(rest, i, k);
    return {
      issues: [
        { severity: 'error', rule: 'giveWayWho', said: saidTarget, expected: 'give way to <callsign>' },
      ],
      next: k,
    };
  }

  // contact tower
  if (w === 'contact') {
    let j = i + 1;
    const towerNameLower = ctx.towerName.toLowerCase().split(/\s+/)[0] ?? '';
    while (
      j < rest.length &&
      (rest[j] === towerNameLower || rest[j] === 'schiphol' || rest[j] === 'tribhuvan')
    )
      j++;
    if (rest[j] === 'ground') {
      j++;
      const freq = readFreq(rest, j);
      if (freq) j = freq.next;
      return {
        issues: [{ severity: 'warn', rule: 'alreadyOnGround', said: said(rest, i, j), expected: '' }],
        next: j,
      };
    }
    if (rest[j] === 'tower') j++;
    // if we didn't find "tower", still treat as contact tower in ground context
    const freq = readFreq(rest, j);
    const cmd: GroundCommand = { type: 'contactTower' };
    const issues: Issue[] = [];
    const exp = groundPhrase(callsign, [cmd], ctx).text;
    if (freq) {
      j = freq.next;
      if (freqKey(freq.text) !== freqKey(ctx.towerMhz)) {
        issues.push({ severity: 'error', rule: 'frequencyWrong', said: freq.text, expected: exp });
      }
    } else {
      issues.push({ severity: 'info', rule: 'frequencyMissing', said: said(rest, i, j), expected: exp });
    }
    return { cmd, issues, next: j };
  }

  return null;
}

export function parseGround(text: string, ctx: GroundParseContext): GroundParseResult {
  const ws = words(text);
  const onFreq = ctx.aircraft.map((a) => a.callsign);
  const m = matchCallsign(ws, onFreq, ctx.airlines);

  const negative = ws.some((w) => w === 'negative' || w === 'correction');

  let callsign = m.callsign;
  let confidence = m.confidence;
  const ambiguous = m.ambiguous;
  let rest = ws.slice(m.consumed);

  if (!callsign && !ambiguous && ctx.defaultCallsign) {
    let k = 0;
    while (
      k < ws.length &&
      (ws[k] === 'negative' ||
        ws[k] === 'correction' ||
        ws[k] === 'and' ||
        ws[k] === 'then' ||
        ws[k] === 'the')
    )
      k++;
    const w = ws[k];
    const startsInstruction =
      w !== undefined &&
      (CMD_START.has(w) ||
        w === 'via' ||
        w === 'stand' ||
        w === 'push' ||
        w === 'affirm' ||
        w === 'affirmative' ||
        w === 'correct' ||
        w === 'confirmed');
    if (startsInstruction) {
      callsign = ctx.defaultCallsign;
      confidence = 1;
      rest = ws.slice(0);
    }
  }

  if (!callsign) {
    return { callsign: null, confidence, ambiguous, commands: [], issues: [], unknown: [], negative };
  }

  const idx = buildIndex(ctx.map);
  const commands: GroundCommand[] = [];
  const issues: Issue[] = [];
  const unknown: string[] = [];
  const towerNameLower = ctx.towerName.toLowerCase().split(/\s+/)[0] ?? '';

  const collected: { cmd: GroundCommand; issueStart: number; issueEnd: number; qualified: boolean }[] = [];
  let standbyAt = -1;
  let confirmDestination = false;
  let i = 0;
  while (i < rest.length) {
    const w = rest[i]!;

    if (w === 'negative' || w === 'correction') {
      i++;
      continue;
    }
    if (SOFT.has(w)) {
      i++;
      continue;
    }
    if (w === 'runway' && readNum(rest, i + 1)) {
      i = readNum(rest, i + 1)!.next;
      continue;
    }
    if (towerNameLower && w === towerNameLower) {
      i++;
      continue;
    }

    const hit = parseOne(rest, i, idx, ctx, callsign);
    if (hit) {
      if (hit.confirmDestination) confirmDestination = true;
      const slice = rest.slice(i, hit.next);
      const hasApprovedOrCleared = slice.includes('approved') || slice.includes('cleared');
      const clearedIdx = slice.indexOf('cleared');
      const isClearedTo =
        clearedIdx >= 0 &&
        (slice[clearedIdx + 1] === 'to' ||
          slice[clearedIdx + 1] === 'too' ||
          slice[clearedIdx + 1] === 'for');
      const cmds = hit.cmds ?? (hit.cmd ? [hit.cmd] : []);
      const issueStart = issues.length;
      issues.push(...hit.issues);
      const issueEnd = issues.length;
      // "… for pushback" with words that made no sense before it is no approval: that takes the word "approved"
      const doubtful = unknown.length > 0 || rest[i - 1] === 'for';
      for (const cmd of cmds) {
        if (doubtful && !hasApprovedOrCleared && (cmd.type === 'startup' || cmd.type === 'pushback'))
          continue;
        const qualified =
          cmd.type === 'clearance'
            ? isClearedTo
            : cmd.type === 'startup' || cmd.type === 'pushback'
              ? hasApprovedOrCleared
              : true;
        if (cmd.type === 'standby' && standbyAt === -1) standbyAt = collected.length;
        collected.push({ cmd, issueStart, issueEnd, qualified });
      }
      i = hit.next;
      continue;
    }

    unknown.push(w);
    i++;
  }

  if (standbyAt !== -1) {
    const keepIssues = new Set<number>();
    const out: GroundCommand[] = [];
    for (let k = 0; k < collected.length; k++) {
      const c = collected[k]!;
      if (c.cmd.type === 'standby') {
        if (!out.some((x) => x.type === 'standby')) {
          out.push(c.cmd);
          for (let j = c.issueStart; j < c.issueEnd; j++) keepIssues.add(j);
        }
        continue;
      }
      if (k < standbyAt) {
        // before standby: drop startup/pushback unless approved/cleared; drop clearance unless "cleared to ..."
        if (
          (c.cmd.type === 'startup' || c.cmd.type === 'pushback' || c.cmd.type === 'clearance') &&
          !c.qualified
        )
          continue;
        out.push(c.cmd);
        for (let j = c.issueStart; j < c.issueEnd; j++) keepIssues.add(j);
      } else {
        // after standby: keep only holdPosition and holdShort
        if (c.cmd.type === 'holdPosition' || c.cmd.type === 'holdShort') {
          out.push(c.cmd);
          for (let j = c.issueStart; j < c.issueEnd; j++) keepIssues.add(j);
        }
      }
    }
    const filteredIssues = issues.filter((_, idx) => keepIssues.has(idx));
    issues.length = 0;
    issues.push(...filteredIssues);
    commands.push(...out);
  } else {
    for (const c of collected) commands.push(c.cmd);
  }

  // If we got nothing but have unknowns, that's fine - unknown reported.
  // Filter unknowns that are just stray numbers/letters already handled? keep simple.
  return {
    callsign,
    confidence,
    ambiguous,
    commands,
    issues,
    unknown,
    negative,
    ...(confirmDestination && standbyAt === -1 ? { confirmDestination: true } : {}),
  };
}
