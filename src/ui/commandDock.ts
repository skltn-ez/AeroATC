/**
 * The instruction dock on the radar: which buttons an aircraft gets, the choices behind each row, the
 * draft, and the status text. Pure, with the airport passed in (never the AIRPORT constant).
 */
import {
  angleDiff,
  approachName,
  norm360,
  runwayById,
  topLevel,
  transitionLevel,
  type Aircraft,
  type Airport,
  type Command,
} from '../core';
import { validateCommand } from '../core/commands/apply';

export type DockButtonId = 'identify' | 'heading' | 'level' | 'speed' | 'direct' | 'ils' | 'hold' | 'handoff';
export type DockRow = 'heading' | 'level' | 'speed' | 'direct' | 'hold';

export interface DockState {
  waitingSince: number | null;
  prioritySince: number | null;
  contacted: boolean;
}

export interface DockButton {
  id: DockButtonId;
  label: string;
  primary: boolean;
  disabled: boolean;
  /** Shown as the title when the button is disabled. */
  reason?: string;
  /** Shown as the title when the button is enabled. */
  title?: string;
  /** Commands sent at once (identify and handoff), or a row's command. */
  commands: Command[];
}

const lastWord = (s: string) => s.trim().split(/\s+/).at(-1) ?? s;

const envFor = (airport: Airport) => ({
  airport,
  landing: runwayById(airport, airport.config.landing),
  departure: runwayById(airport, airport.config.departure),
  wind: airport.wind,
  strictIls: false,
  time: 0,
  role: 'approach' as const,
});

/** The buttons offered for an aircraft on the player's frequency, in order. */
export function dockButtons(ac: Readonly<Aircraft>, airport: Airport, state: DockState): DockButton[] {
  const env = envFor(airport);
  const landing = env.landing;
  const buttons: DockButton[] = [];

  const priority = state.prioritySince !== null;
  const identifyCommands: Command[] = priority
    ? [{ type: 'acknowledge', what: ac.priority === 'fuel' ? 'fuel' : 'pan' }, { type: 'identify' }]
    : [{ type: 'identify' }];
  buttons.push({
    id: 'identify',
    label: 'Identified',
    primary: state.waitingSince !== null || !state.contacted,
    disabled: false,
    commands: identifyCommands,
  });
  buttons.push({ id: 'heading', label: 'Heading', primary: false, disabled: false, commands: [] });
  buttons.push({ id: 'level', label: 'Level', primary: false, disabled: false, commands: [] });
  buttons.push({ id: 'speed', label: 'Speed', primary: false, disabled: false, commands: [] });
  buttons.push({ id: 'direct', label: 'Direct to', primary: false, disabled: false, commands: [] });

  if (ac.kind === 'arrival') {
    const established = ac.nav.mode === 'loc';
    buttons.push({
      id: 'ils',
      label: `Clear ${approachName(landing)}`,
      primary: false,
      disabled: established,
      reason: established ? 'Already on the final' : undefined,
      commands: [{ type: 'ils', runway: landing.id }],
    });
  }

  buttons.push({ id: 'hold', label: 'Hold', primary: false, disabled: false, commands: [] });

  const to = ac.kind === 'arrival' ? 'tower' : 'radar';
  const frequency = airport.frequencies[to];
  const handoff: Command = { type: 'handoff', to };
  const verdict = validateCommand(ac, handoff, env);
  buttons.push({
    id: 'handoff',
    label: `Hand off to ${lastWord(frequency.name)}`,
    primary: false,
    disabled: !verdict.ok,
    reason: verdict.ok
      ? undefined
      : ac.kind === 'arrival'
        ? 'When it is established on the final'
        : verdict.reason,
    title: `${frequency.name} ${frequency.mhz}`,
    commands: [handoff],
  });

  return buttons;
}

/** Cleared levels as altitude commands: steps up to the transition altitude, then flight levels. */
export function levelChoices(ac: Readonly<Aircraft>, airport: Airport, qnh: number): Command[] {
  const env = envFor(airport);
  const choices: Command[] = [];
  const first = airport.approachGate?.altitudeFt ?? 2000;
  for (let ft = first; ft <= airport.transitionAltitudeFt; ft += 1000)
    choices.push({ type: 'altitude', altitude: ft, fl: false, qnh });
  const top = topLevel(airport);
  const tl = Math.ceil(transitionLevel(airport, qnh) / 10) * 10;
  if (top.fl)
    for (let fl = tl; fl * 100 <= top.altitude; fl += 10)
      choices.push({ type: 'altitude', altitude: fl * 100, fl: true });
  return choices.filter((cmd) => {
    if (cmd.type !== 'altitude') return false;
    const high = Math.max(ac.alt, ac.tgtAlt);
    if (ac.kind === 'arrival' && cmd.altitude > high + 1000) return false;
    if (ac.kind === 'departure' && cmd.altitude < ac.alt - 500) return false;
    return validateCommand(ac, cmd, env).ok;
  });
}

/** Sensible speeds for the aircraft, then a return to normal speed. */
export function speedChoices(ac: Readonly<Aircraft>): Command[] {
  const speeds = ac.kind === 'arrival' ? [160, 170, 180, 200, 220, 250] : [210, 220, 250, 280];
  return [
    ...speeds
      .filter((speed) => speed >= ac.perf.vapp && speed <= ac.perf.maxIas)
      .map((speed): Command => ({ type: 'speed', speed })),
    { type: 'resumeSpeed' },
  ];
}

export type FixCommand = Extract<Command, { type: 'direct' }> | Extract<Command, { type: 'hold' }>;

/** Fixes on the aircraft's route first, then the rest by name. Holds only at the airport's holding fixes. */
export function fixChoices(ac: Readonly<Aircraft>, airport: Airport, kind: 'direct' | 'hold'): FixCommand[] {
  const route: string[] = [];
  if (ac.kind === 'arrival') {
    const star = airport.stars.find((s) => s.id === ac.route);
    if (star) route.push(star.iaf, ...(star.then ?? []));
    if (airport.approachGate) route.push(airport.approachGate.fix);
  } else {
    route.push(...(airport.departures.via?.[ac.route] ?? []), ac.route);
  }
  const fixes: string[] = [];
  const add = (fix: string) => {
    if (airport.fixes[fix] && !fixes.includes(fix)) fixes.push(fix);
  };
  route.forEach(add);
  Object.keys(airport.fixes).sort().forEach(add);
  return fixes
    .filter((fix) => kind === 'direct' || fix in airport.holds)
    .map((fix): FixCommand => (kind === 'hold' ? { type: 'hold', fix } : { type: 'direct', fix }));
}

/** A heading command that always names the turn; 'shortest' follows the present heading. */
export function headingCommand(
  ac: Readonly<Aircraft>,
  heading: number,
  turn: 'left' | 'right' | 'shortest',
): Command {
  const h = Math.round(norm360(heading)) || 360;
  const direction = turn === 'shortest' ? (angleDiff(ac.hdg, h) < 0 ? 'left' : 'right') : turn;
  return { type: 'heading', heading: h, turn: direction };
}

/** The draft with the QNH of now: it may have changed since the level was picked. */
export const withQnh = (draft: Command[], qnh: number): Command[] =>
  draft.map((c) => (c.type === 'altitude' && c.qnh !== undefined ? { ...c, qnh } : c));

/** Move a heading by degrees, wrapped to 1–360. Steps of 10 and 30 land on whole tens: 215 + 10 is 220. */
export const nudge = (heading: number, by: number): number => {
  const to = heading + by;
  const tens = by > 0 ? Math.floor(to / 10) * 10 : Math.ceil(to / 10) * 10;
  return Math.round(norm360(by % 10 === 0 ? tens : to)) || 360;
};

const draftGroup = (cmd: Command): string => {
  if (cmd.type === 'heading' || cmd.type === 'direct' || cmd.type === 'hold') return 'route';
  if (cmd.type === 'speed' || cmd.type === 'resumeSpeed') return 'speed';
  return cmd.type;
};
const draftOrder = (cmd: Command): number => {
  if (cmd.type === 'heading' || cmd.type === 'direct' || cmd.type === 'hold') return 0;
  if (cmd.type === 'altitude') return 1;
  if (cmd.type === 'speed' || cmd.type === 'resumeSpeed') return 2;
  if (cmd.type === 'ils') return 3;
  return 4;
};

/** Add a command to the draft, replacing what it supersedes, in the order the phrase is said. */
export function addToDraft(draft: Command[], cmd: Command): Command[] {
  const group = draftGroup(cmd);
  const kept = draft.filter((old) => {
    if (draftGroup(old) === group) return false;
    if (cmd.type === 'hold' && old.type === 'ils') return false;
    if (cmd.type === 'ils' && old.type === 'hold') return false;
    return true;
  });
  return [...kept, cmd].sort((a, b) => draftOrder(a) - draftOrder(b));
}

const COMMS_FREQUENCY = {
  app: 'approach',
  tower: 'tower',
  radar: 'radar',
  ground: 'ground',
  departure: 'departure',
} as const;

/** Who an aircraft that is not on the player's frequency is with. */
export function awayText(ac: Readonly<Aircraft>, airport: Airport): string {
  if (ac.comms === 'none') return `${ac.callsign} has not called you yet.`;
  const name = airport.frequencies[COMMS_FREQUENCY[ac.comms]].name;
  return `${ac.callsign} is with ${name}.`;
}

/** What the aircraft is doing, in the words the dock shows. */
export function doing(ac: Readonly<Aircraft>, airport: Airport): string {
  const landing = runwayById(airport, airport.config.landing);
  const name = approachName(landing);
  switch (ac.nav.mode) {
    case 'heading':
      return `heading ${String(Math.round(ac.tgtHdg)).padStart(3, '0')}${ac.ilsArmed ? `, cleared ${name}` : ''}`;
    case 'direct':
      return `direct ${ac.nav.fix}${ac.ilsArmed ? `, cleared ${name}` : ''}`;
    case 'hold':
      return `holding at ${ac.nav.fix}${ac.ilsArmed ? `, cleared ${name}` : ''}`;
    case 'loc':
      return `established ${name}`;
    default:
      return ac.ilsArmed ? `cleared ${name}` : '';
  }
}

/** Escape closes an open row first, then the draft, then the selection. */
export function escapeStep(rowOpen: boolean, draft: readonly Command[]): 'row' | 'draft' | 'deselect' {
  if (rowOpen) return 'row';
  if (draft.length) return 'draft';
  return 'deselect';
}
