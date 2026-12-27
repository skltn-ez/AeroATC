/**
 * Ground traffic plan: which flights come, when, and on which stand. Pure planning, no movement.
 * Times are seconds, stands are map ids, all randomness comes from the Rng given.
 */
import { sizeFor } from '../aircraft/size';
import type { Airport } from '../airport/types';
import type { Rng } from '../rng';
import type { GroundMap, GroundStand } from './map';

export interface GroundTrafficConfig {
  arrivalsPerHour: number;
  departuresPerHour: number;
}

export interface PlannedArrival {
  kind: 'arrival';
  at: number;
  callsign: string;
  type: string;
  stand: string;
}

export interface PlannedDeparture {
  kind: 'departure';
  at: number;
  callsign: string;
  type: string;
  stand: string;
  destination: string;
}

/** Domestic airlines at Kathmandu: they use only the Domestic apron, and no other airline does. */
export const DOMESTIC = new Set(['BHA', 'NYT', 'SHA']);

const NEPAL = ['Pokhara', 'Bharatpur', 'Biratnagar', 'Bhairahawa', 'Nepalgunj', 'Janakpur'];

/** Example destinations for the game, by airline. */
export const DESTINATIONS: Record<string, string[]> = {
  BHA: [...NEPAL],
  NYT: [...NEPAL],
  SHA: [...NEPAL],
  RNA: ['Delhi', 'Dubai', 'Hong Kong'],
  HIM: ['Doha', 'Dammam', 'Kuala Lumpur'],
  IGO: ['Delhi', 'Mumbai'],
  AIC: ['Delhi'],
  QTR: ['Doha'],
  FDB: ['Dubai'],
  ABY: ['Sharjah'],
  CSN: ['Guangzhou'],
  THY: ['Istanbul'],
  SIA: ['Singapore'],
};

export const ALL_DESTINATIONS: string[] = [...new Set(Object.values(DESTINATIONS).flat())];

/** Whether a stand can take this aircraft type and airline. */
export function standFits(stand: GroundStand, type: string, airline: string): boolean {
  if (stand.unused) return false;
  // Nose-in without a pushback or a way through (D15-D17): nobody could leave again.
  if (!stand.pushback && !stand.out.length) return false;
  if (sizeFor(type).span > stand.maxSpan) return false;
  const domestic = DOMESTIC.has(airline);
  if (domestic !== (stand.area === 'Domestic')) return false;
  return true;
}

/**
 * A free stand that fits, keeping wide stands for wide aircraft: among the fitting stands, the smallest
 * maxSpan wins; International bays come before North apron bays of the same size; random within that group.
 */
export function chooseStand(
  map: GroundMap,
  type: string,
  airline: string,
  taken: ReadonlySet<string>,
  rng: Rng,
): string | null {
  const fits = map.stands.filter((s) => !taken.has(s.id) && standFits(s, type, airline));
  if (!fits.length) return null;
  let minSpan = Infinity;
  for (const s of fits) if (s.maxSpan < minSpan) minSpan = s.maxSpan;
  let pool = fits.filter((s) => s.maxSpan === minSpan);
  const international = pool.filter((s) => s.area === 'International');
  if (international.length) pool = international;
  return rng.pick(pool).id;
}

interface Flight {
  callsign: string;
  type: string;
  airline: string;
}

interface PendingArrival extends Flight {
  at: number;
}

interface PendingDeparture extends Flight {
  at: number;
  destination: string;
}

export class GroundTraffic {
  private readonly initial: {
    callsign: string;
    type: string;
    stand: string;
    destination: string;
    readyAt: number;
  }[] = [];
  private readonly used = new Set<string>();
  private readonly usedEnds = new Set<string>();
  private nextArrival = Infinity;
  private nextDeparture = Infinity;
  private readonly pendingArrivals: PendingArrival[] = [];
  private readonly pendingDepartures: PendingDeparture[] = [];

  constructor(
    private readonly map: GroundMap,
    private readonly airport: Airport,
    private readonly rng: Rng,
    private readonly config: GroundTrafficConfig,
    startParked = 6,
  ) {
    if (config.arrivalsPerHour > 0) this.nextArrival = rng.range(40, 90);
    this.seedParked(startParked);
  }

  /** The departures standing at the gates at time 0: first ready after 20 to 60 s, then by the rate. */
  parked(): { callsign: string; type: string; stand: string; destination: string; readyAt: number }[] {
    return this.initial.map((p) => ({ ...p }));
  }

  /** Flights whose time has come since the last call. */
  due(time: number, taken: ReadonlySet<string>): (PlannedArrival | PlannedDeparture)[] {
    const out: (PlannedArrival | PlannedDeparture)[] = [];
    const occupied = new Set(taken);

    if (this.config.arrivalsPerHour > 0) {
      while (this.nextArrival <= time) {
        const at = this.nextArrival;
        this.pendingArrivals.push({ at, ...this.randomFlight() });
        this.nextArrival = at + this.gap(this.config.arrivalsPerHour, 100);
      }
    }
    while (this.pendingArrivals.length) {
      const p = this.pendingArrivals[0]!;
      const stand = chooseStand(this.map, p.type, p.airline, occupied, this.rng);
      if (!stand) break; // first in line waits; those behind it too
      occupied.add(stand);
      this.pendingArrivals.shift();
      out.push({ kind: 'arrival', at: p.at, callsign: p.callsign, type: p.type, stand });
    }

    if (this.config.departuresPerHour > 0) {
      while (this.nextDeparture - 60 <= time) {
        const f = this.randomFlight();
        this.pendingDepartures.push({
          at: this.nextDeparture,
          ...f,
          destination: this.destinationFor(f.airline),
        });
        this.nextDeparture += this.gap(this.config.departuresPerHour, 0);
      }
    }
    while (this.pendingDepartures.length) {
      const p = this.pendingDepartures[0]!;
      const stand = chooseStand(this.map, p.type, p.airline, occupied, this.rng);
      if (!stand) break;
      occupied.add(stand);
      this.pendingDepartures.shift();
      out.push({
        kind: 'departure',
        at: Math.max(p.at, time + 60),
        callsign: p.callsign,
        type: p.type,
        stand,
        destination: p.destination,
      });
    }
    return out;
  }

  /** An aircraft that parked as an arrival leaves again: same airline, new flight number, ready 8 to 14 min later. */
  turnaround(callsign: string, type: string, stand: string, now: number): PlannedDeparture {
    const airline = callsign.slice(0, 3);
    this.used.add(callsign);
    this.usedEnds.add(callsign.slice(-2));
    return {
      kind: 'departure',
      at: now + this.rng.range(480, 840),
      callsign: this.newCallsign(airline),
      type,
      stand,
      destination: this.destinationFor(airline),
    };
  }

  private seedParked(startParked: number) {
    const rate = this.config.departuresPerHour;
    if (rate <= 0) return;
    const taken = new Set<string>();
    let ready = startParked > 0 ? this.rng.range(20, 60) : 0;
    let made = 0;
    for (let tries = 0; made < startParked && tries < startParked * 20; tries++) {
      const f = this.randomFlight();
      const stand = chooseStand(this.map, f.type, f.airline, taken, this.rng);
      if (!stand) continue;
      taken.add(stand);
      this.initial.push({
        callsign: f.callsign,
        type: f.type,
        stand,
        destination: this.destinationFor(f.airline),
        readyAt: ready,
      });
      ready += this.gap(rate, 0);
      made++;
    }
    this.nextDeparture = this.initial.length > 0 ? Math.max(60, ready) : this.rng.range(60, 120);
  }

  /** Random gap with the given mean (3600 / rate), never below min, in a bounded range. */
  private gap(perHour: number, min: number): number {
    const mean = 3600 / perHour;
    const lo = Math.max(min, mean / 2);
    const hi = Math.max(lo, 2 * mean - lo);
    return this.rng.range(lo, hi);
  }

  private randomFlight(): Flight {
    for (;;) {
      const al = this.rng.weighted(this.airport.airlines);
      if (!al.types.length) continue;
      const type = this.rng.pick(al.types);
      return { callsign: this.newCallsign(al.icao), type, airline: al.icao };
    }
  }

  private newCallsign(icao: string): string {
    for (let tries = 0; tries < 500; tries++) {
      const n = this.rng.int(100, 999);
      const end = String(n).slice(-2);
      if (this.usedEnds.has(end) && tries < 200) continue;
      const callsign = `${icao}${n}`;
      if (this.used.has(callsign)) continue;
      this.used.add(callsign);
      this.usedEnds.add(end);
      return callsign;
    }
    for (let n = 100; n <= 999; n++) {
      const callsign = `${icao}${n}`;
      if (this.used.has(callsign)) continue;
      this.used.add(callsign);
      this.usedEnds.add(String(n).slice(-2));
      return callsign;
    }
    throw new Error(`No flight number left for ${icao}`);
  }

  private destinationFor(airline: string): string {
    const list = DESTINATIONS[airline] ?? DESTINATIONS.RNA ?? ['Delhi'];
    return this.rng.pick(list);
  }
}
