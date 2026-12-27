import { GROUND_MAPS, VNKT } from '../core';
import type { P2 } from '../core/ground/graph';
import { GroundWorld } from '../core/ground/groundWorld';
import type { GroundSessionApi } from './groundSessionApi';

export interface GroundLessonStep {
  /** What to do and why. */
  text: string;
  /** Phrase for the Say it button. Every phrase parses cleanly. */
  say?: string;
  /** The aircraft the step is about, for selecting it on the map. */
  callsign?: string;
  done: (s: GroundSessionApi) => boolean;
}

export interface GroundLesson {
  id: string;
  title: string;
  about: string;
  setup: (world: GroundWorld) => void;
  steps: GroundLessonStep[];
}

const MAP = GROUND_MAPS.VNKT!;

const ac = (s: GroundSessionApi, callsign: string) => s.sim.aircraft.find((a) => a.callsign === callsign);

/*
 * A player may act before the card asks for it. So a step is done when its result is there or already behind us:
 * never only while something short-lived is true, or the lesson waits for ever.
 */

/** Cleared to this stand, or parked on it already. */
function toStand(s: GroundSessionApi, callsign: string, stand: string): boolean {
  const a = ac(s, callsign);
  return a?.phase === 'parked' || (a?.goal?.kind === 'stand' && a.goal.id === stand);
}

/** With Tower, or gone. */
function handedOver(s: GroundSessionApi, callsign: string): boolean {
  return (ac(s, callsign)?.comms ?? 'tower') === 'tower';
}

/** At its holding point, or further. */
function atRunway(s: GroundSessionApi, callsign: string): boolean {
  return handedOver(s, callsign) || ac(s, callsign)?.waiting === 'runwayHold';
}

/** A point on a taxiway, facing along it: `share` picks the piece from north to south, `along` the place on it. */
function onTaxiway(
  ref: string,
  direction: 'north' | 'south',
  share: number,
  along = 0.5,
): { pos: P2; headingDeg: number } {
  const edges: { a: P2; b: P2 }[] = [];
  for (let i = 0; i < MAP.graph.nodes.length; i++) {
    for (const e of MAP.graph.adj[i]!) {
      if (e.closed || e.ref !== ref || e.to < i) continue;
      const p = MAP.graph.nodes[i]!;
      const q = MAP.graph.nodes[e.to]!;
      if (Math.hypot(p.x - q.x, p.z - q.z) < 40) continue;
      edges.push(p.z <= q.z ? { a: p, b: q } : { a: q, b: p });
    }
  }
  edges.sort((x, y) => x.a.z + x.b.z - (y.a.z + y.b.z));
  const edge = edges[Math.floor((edges.length - 1) * share)]!;
  const [from, to] = direction === 'south' ? [edge.a, edge.b] : [edge.b, edge.a];
  return {
    pos: { x: from.x + (to.x - from.x) * along, z: from.z + (to.z - from.z) * along },
    headingDeg: ((Math.atan2(to.x - from.x, -(to.z - from.z)) * 180) / Math.PI + 360) % 360,
  };
}

/** Where an arrival for this stand stops after its landing roll. */
function landedAt(type: string, stand: string): { pos: P2; headingDeg: number } {
  const world = new GroundWorld(MAP, VNKT, {
    seed: 1,
    arrivalsPerHour: 0,
    departuresPerHour: 0,
    startParked: 0,
    landing: '02',
  });
  world.final.push({ callsign: 'BHA404', type, eta: 1, stand });
  for (let i = 0; i < 1000; i++) {
    world.step();
    const a = world.sim.aircraft[0];
    if (a?.waiting === 'clearance') return { pos: { ...a.pos }, headingDeg: a.headingDeg };
  }
  throw new Error(`No landing for stand ${stand}`);
}

/** Five guided lessons for Kathmandu Ground. */
export const GROUND_LESSONS: GroundLesson[] = [
  {
    id: 'departure',
    title: 'A departure leaves its stand',
    about: 'Clear, start and push an A320 from stand 5.',
    setup(world) {
      world.sim.add({
        callsign: 'HIM101',
        type: 'A320',
        kind: 'departure',
        stand: '5',
        destination: 'Delhi',
      });
    },
    steps: [
      {
        text: 'This A320 on stand 5 is going to Delhi. Give it route clearance so the pilot can plan.',
        say: 'HIM101 cleared to Delhi',
        done: (s) => ac(s, 'HIM101')?.cleared === true,
      },
      {
        text: 'The route is agreed. Approve start up so the engines can run.',
        say: 'HIM101 start up approved',
        done: (s) => ac(s, 'HIM101')?.started === true,
      },
      {
        text: 'The pushback must face south for runway 02. Give the pushback clearance.',
        say: 'HIM101 pushback approved facing south',
        done: (s) => {
          const a = ac(s, 'HIM101');
          return !!a && a.phase !== 'parked';
        },
      },
      {
        text: 'The tug pushes it onto F. Wait until it stands there, ready to taxi.',
        done: (s) => {
          const a = ac(s, 'HIM101');
          return !!a && a.phase === 'taxi' && a.stand === null;
        },
      },
    ],
  },
  {
    id: 'taxi',
    title: 'Taxi to the runway',
    about: 'Take a departure to holding point L and hand it to Tower.',
    setup(world) {
      const start = onTaxiway('F', 'south', 0.5);
      world.sim.add({
        callsign: 'HIM202',
        type: 'A320',
        kind: 'departure',
        at: { pos: start.pos, headingDeg: start.headingDeg },
      });
    },
    steps: [
      {
        text: 'This A320 is on F with its engines running. Clear it to holding point L via F and P.',
        say: 'HIM202 taxi to holding point Lima runway 02 via Foxtrot, Papa',
        done: (s) => atRunway(s, 'HIM202') || ac(s, 'HIM202')?.goal?.id === 'L',
      },
      {
        text: 'It will stop at L and call you. Wait for its call from the holding point.',
        done: (s) => atRunway(s, 'HIM202'),
      },
      {
        text: 'It holds short of runway 02. Hand it to Tower so it can line up.',
        say: 'HIM202 contact Kathmandu Tower 118.100',
        done: (s) => handedOver(s, 'HIM202'),
      },
    ],
  },
  {
    id: 'arrival',
    title: 'An arrival',
    about: 'Land an ATR 72 at Bravo and park it on stand D2.',
    setup(world) {
      world.final.push({ callsign: 'BHA555', type: 'AT72', eta: 40, stand: 'D2' });
    },
    steps: [
      {
        text: 'A Buddha Air ATR 72 lands for stand D2 and leaves runway 02 at Bravo. Its tail still blocks the runway, so wait for its call.',
        done: (s) => ac(s, 'BHA555')?.waiting === 'clearance' || toStand(s, 'BHA555', 'D2'),
      },
      {
        text: 'It is stopped at Bravo with its tail over the runway. Taxi it to stand D2 via B and H.',
        say: 'BHA555 taxi to stand D2 via Bravo, Hotel',
        done: (s) => toStand(s, 'BHA555', 'D2'),
      },
      {
        text: 'Its tail clears the runway as soon as it moves. Watch it park on D2.',
        done: (s) => ac(s, 'BHA555')?.phase === 'parked',
      },
    ],
  },
  {
    id: 'lane',
    title: 'Two aircraft, one lane',
    about: 'Keep a departure and an arrival apart at the junction of F.',
    setup(world) {
      // The arrival stands where an ATR for D2 stops after landing.
      const at = landedAt('AT72', 'D2');
      world.sim.add({ callsign: 'BHA404', type: 'AT72', kind: 'arrival', stand: 'D2', at });
      world.sim.add({
        callsign: 'HIM404',
        type: 'A320',
        kind: 'departure',
        at: onTaxiway('F', 'south', 0, 0.1),
      });
      world.command('HIM404', { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'] });
    },
    steps: [
      {
        text: 'The A320 comes south on F while the ATR 72 waits at Bravo to cross its way. Stop the A320 first.',
        say: 'HIM404 hold position',
        callsign: 'HIM404',
        // Too late to stop it before the junction: at the holding point it is out of the way as well.
        // Giving way to the ATR stops it as well.
        done: (s) => atRunway(s, 'HIM404') || ['told', 'giveWay'].includes(ac(s, 'HIM404')?.waiting ?? ''),
      },
      {
        text: 'Now the junction is free, and the ATR still blocks the runway. Send it to stand D2 via B and H.',
        say: 'BHA404 taxi to stand D2 via Bravo, Hotel',
        callsign: 'BHA404',
        done: (s) => toStand(s, 'BHA404', 'D2'),
      },
      {
        text: 'Let the ATR go through the junction and into its stand.',
        done: (s) => ac(s, 'BHA404')?.phase === 'parked',
      },
      {
        text: 'The lane is clear. Let the A320 go on to holding point L.',
        say: 'HIM404 continue taxi',
        callsign: 'HIM404',
        done: (s) => {
          const a = ac(s, 'HIM404');
          return atRunway(s, 'HIM404') || (a?.waiting === null && a.goal?.id === 'L');
        },
      },
    ],
  },
  {
    id: 'nose',
    title: 'Nose to nose',
    about: 'Untangle two aircraft stuck face to face on F.',
    setup(world) {
      world.sim.add({
        callsign: 'HIM505',
        type: 'A320',
        kind: 'departure',
        at: { pos: { x: 0, z: -670 }, headingDeg: 202 },
      });
      world.sim.add({
        callsign: 'BHA505',
        type: 'AT72',
        kind: 'arrival',
        stand: 'D2',
        at: { pos: { x: -20, z: -595 }, headingDeg: 22 },
      });
      world.command('HIM505', { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'] });
      world.command('BHA505', { type: 'taxi', to: { kind: 'stand', id: 'D2' }, via: ['F', 'H'] });
    },
    steps: [
      {
        text: 'Two aircraft are coming towards each other on F. Let them both roll until they are nose to nose.',
        done: (s) => ac(s, 'HIM505')?.waiting === 'headOn' && ac(s, 'BHA505')?.waiting === 'headOn',
      },
      {
        text: 'They cannot pass on F. Select HIM505 and press Tow back to make room.',
        callsign: 'HIM505',
        done: (s) => {
          // Towing the other one back makes room as well.
          const a = ac(s, 'HIM505');
          return !a || (a.phase !== 'tow' && a.waiting !== 'headOn');
        },
      },
      {
        text: 'The arrival is free and goes to stand D2. Wait for it to park.',
        done: (s) => ac(s, 'BHA505')?.phase === 'parked',
      },
      {
        text: 'Now clear the departure again. Taxi it to holding point L via F and P.',
        say: 'HIM505 taxi to holding point Lima runway 02 via Foxtrot, Papa',
        done: (s) => atRunway(s, 'HIM505') || ac(s, 'HIM505')?.goal?.id === 'L',
      },
      {
        text: 'The lane is free now. Wait until it reaches holding point L.',
        done: (s) => atRunway(s, 'HIM505'),
      },
    ],
  },
];
