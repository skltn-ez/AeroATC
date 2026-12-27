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

/** True when the player's latest transmission was this instruction. */
function lastSaid(s: GroundSessionApi, callsign: string, chip: string): boolean {
  for (let i = s.log.length - 1; i >= 0; i--) {
    const e = s.log[i]!;
    if (e.kind !== 'you') continue;
    return e.callsign === callsign && e.chips.includes(chip);
  }
  return false;
}

/** A point in the middle of a taxiway, facing along it. */
function onTaxiway(
  ref: string,
  direction: 'north' | 'south',
  share: number,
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
    pos: { x: (edge.a.x + edge.b.x) / 2, z: (edge.a.z + edge.b.z) / 2 },
    headingDeg: ((Math.atan2(to.x - from.x, -(to.z - from.z)) * 180) / Math.PI + 360) % 360,
  };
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
        done: (s) => {
          const a = ac(s, 'HIM202');
          return (
            !!a && a.goal?.kind === 'hold' && a.goal.id === 'L' && a.via.includes('F') && a.via.includes('P')
          );
        },
      },
      {
        text: 'It will stop at L and call you. Wait for its call from the holding point.',
        done: (s) => ac(s, 'HIM202')?.waiting === 'runwayHold',
      },
      {
        text: 'It holds short of runway 02. Hand it to Tower so it can line up.',
        say: 'HIM202 contact Kathmandu Tower 118.100',
        done: (s) => ac(s, 'HIM202')?.comms === 'tower',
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
        done: (s) => ac(s, 'BHA555')?.waiting === 'clearance',
      },
      {
        text: 'It is stopped at Bravo with its tail over the runway. Taxi it to stand D2 via B and H.',
        say: 'BHA555 taxi to stand D2 via Bravo, Hotel',
        done: (s) => {
          const a = ac(s, 'BHA555');
          return a?.goal?.kind === 'stand' && a.goal.id === 'D2';
        },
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
      // Arrival: where a real AT72 for D2 stops after landing on 02 and leaving at B.
      const probe = new GroundWorld(MAP, VNKT, {
        seed: 1,
        arrivalsPerHour: 0,
        departuresPerHour: 0,
        startParked: 0,
        landing: '02',
      });
      probe.final.push({ callsign: 'PROBE', type: 'AT72', eta: 1, stand: 'D2' });
      let landed: { pos: P2; headingDeg: number } | null = null;
      for (let i = 0; i < 4000; i++) {
        probe.step();
        const a = probe.sim.aircraft.find((x) => x.callsign === 'PROBE');
        if (a?.waiting === 'clearance') {
          landed = { pos: { ...a.pos }, headingDeg: a.headingDeg };
          break;
        }
      }
      world.sim.add({
        callsign: 'BHA404',
        type: 'AT72',
        kind: 'arrival',
        stand: 'D2',
        at: landed ?? { pos: { x: 23, z: -677 }, headingDeg: 351 },
      });

      // Departure further north on F, going south. It reaches the junction around the same time as the arrival.
      const depStart = onTaxiway('F', 'south', 0.05);
      world.sim.add({
        callsign: 'HIM404',
        type: 'A320',
        kind: 'departure',
        at: { pos: depStart.pos, headingDeg: depStart.headingDeg },
      });
      world.command('HIM404', { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'] });
    },
    steps: [
      {
        text: 'The ATR 72 is waiting on B for stand D2. The A320 is coming south on F to holding point L. Clear the arrival to stand D2 via B and H.',
        say: 'BHA404 taxi to stand D2 via Bravo, Hotel',
        callsign: 'BHA404',
        done: (s) => {
          const a = ac(s, 'BHA404');
          return a?.goal?.kind === 'stand' && a.goal.id === 'D2';
        },
      },
      {
        text: 'They will meet at the junction. Make the departure give way to the arrival.',
        say: 'HIM404 give way to BHA404',
        callsign: 'HIM404',
        done: (s) => lastSaid(s, 'HIM404', 'GIVE WAY BHA404'),
      },
      {
        text: 'The arrival passes the junction first. The departure follows when the lane is clear.',
        done: (s) => ac(s, 'BHA404')?.phase === 'parked' && ac(s, 'HIM404')?.waiting === 'runwayHold',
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
        text: 'Two aircraft are coming towards each other on F. Watch until they are nose to nose.',
        done: (s) => ac(s, 'HIM505')?.waiting === 'headOn' && ac(s, 'BHA505')?.waiting === 'headOn',
      },
      {
        text: 'They cannot pass on F. Select HIM505 and press Tow back to make room.',
        callsign: 'HIM505',
        done: (s) => {
          const a = ac(s, 'HIM505');
          return !!a && a.phase === 'taxi' && a.goal === null;
        },
      },
      {
        text: 'The arrival is free and goes to stand D2. Wait for it to park.',
        done: (s) => ac(s, 'BHA505')?.phase === 'parked',
      },
      {
        text: 'Now clear the departure again. Taxi it to holding point L via F and P.',
        say: 'HIM505 taxi to holding point Lima runway 02 via Foxtrot, Papa',
        done: (s) => ac(s, 'HIM505')?.waiting === 'runwayHold',
      },
    ],
  },
];
