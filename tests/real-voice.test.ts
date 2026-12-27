import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { GROUND_MAPS, VNKT } from '../src/core';
import { ALL_DESTINATIONS } from '../src/core/ground/groundTraffic';
import type { GroundAircraft, GroundCommand, GroundEvent } from '../src/core/ground/types';
import { GroundSession } from '../src/game/groundSession';
import { matchCallsign } from '../src/phraseology/callsign';
import { onceOnly, words } from '../src/phraseology/normalize';
import { parseGround, type GroundParseContext } from '../src/phraseology/ground';
import { groundPrompt } from '../src/speech/prompt';

const map = GROUND_MAPS.VNKT!;
const airlines = VNKT.airlines;

const ctx: GroundParseContext = {
  map,
  airlines,
  aircraft: [
    { callsign: 'BHA589', type: 'AT72', kind: 'departure', stand: '5', destination: 'Pokhara' },
    { callsign: 'RNA893', type: 'A320', kind: 'departure', stand: '1', destination: 'Delhi' },
    { callsign: 'RNA824', type: 'A320', kind: 'departure', stand: '2', destination: 'Dubai' },
    { callsign: 'IGO201', type: 'A320', kind: 'departure', stand: '4', destination: 'Sharjah' },
    { callsign: 'SHA412', type: 'DH8D', kind: 'departure', stand: 'D1', destination: 'Bharatpur' },
    { callsign: 'QTR648', type: 'A333', kind: 'arrival', stand: '3', destination: 'Doha' },
  ],
  towerName: 'Kathmandu Tower',
  towerMhz: '118.1',
  defaultCallsign: undefined,
};

describe('real voice: callsign numbers', () => {
  test('at/and inside a number can be eight or a hesitation', () => {
    expect(
      matchCallsign(words('Buddha Air five at nine, hold position'), ['BHA589'], airlines).callsign,
    ).toBe('BHA589');
    expect(
      matchCallsign(words('Buddha Air five and nine, hold position'), ['BHA589'], airlines).callsign,
    ).toBe('BHA589');
  });

  test('or inside a number can be eight or a hesitation', () => {
    expect(matchCallsign(words('Royal Nepal eight nine or three'), ['RNA893'], airlines).callsign).toBe(
      'RNA893',
    );
  });

  test('ambiguous close candidates still stay ambiguous', () => {
    const r = matchCallsign(words('Buddha Air five at nine'), ['BHA589', 'BHA588'], airlines);
    // Close candidates remain ambiguous.
    expect(r.callsign === 'BHA589' || r.ambiguous).toBe(true);
  });
});

describe('real voice: airline aliases', () => {
  test('Nepal Air / Nepal Airlines / Nepal resolve to Royal Nepal', () => {
    expect(matchCallsign(words('Nepal Air eight two four'), ['RNA824'], airlines).callsign).toBe('RNA824');
    expect(matchCallsign(words('Nepal Airlines eight two four'), ['RNA824'], airlines).callsign).toBe(
      'RNA824',
    );
    expect(matchCallsign(words('Nepal eight two four'), ['RNA824'], airlines).callsign).toBe('RNA824');
  });
});

describe('real voice: garbled airline name, clear number', () => {
  test('garbled name accepts the only aircraft with that exact number', () => {
    const r = parseGround('Approved in upon eight nine oh three is spent by Fokusback', ctx);
    expect(r.callsign).toBe('RNA893');
    expect(r.commands).toEqual([{ type: 'standby' }]);
  });

  test('a callsign naming another known airline stays unknown', () => {
    const r = parseGround('Buddha Air 893 hold position', {
      ...ctx,
      aircraft: [{ callsign: 'RNA893', type: 'A320', kind: 'departure', stand: '1', destination: 'Delhi' }],
    });
    expect(r.callsign).toBeNull();
    expect(r.commands).toEqual([]);
  });
});

describe('real voice: normalize phrase fixes', () => {
  test('garbled runway becomes runway before 02', () => {
    for (const bad of ['one with', 'one way', 'on new', 'one new', 'run with']) {
      expect(words(`${bad} zero two`).join(' ')).toContain('runway zero two');
      expect(words(`${bad} 02`).join(' ')).toContain('runway 02');
      expect(words(`${bad} 0 2`).join(' ')).toContain('runway 0 2');
    }
  });

  test('garbled give way is normalized', () => {
    expect(words('give go to the a320').join(' ')).toContain('give way');
    expect(words('give weigh to the a320').join(' ')).toContain('give way');
    expect(words('give a way to the a320').join(' ')).toContain('give way');
  });

  test('h330/h320/h321 become a330/a320/a321', () => {
    expect(words('give way to the h330').join(' ')).toContain('a 330');
    expect(words('give way to the h 330').join(' ')).toContain('a 330');
    expect(words('give way to the h320').join(' ')).toContain('a 320');
    expect(words('give way to the h 321').join(' ')).toContain('a 321');
  });

  test('garbled tower frequency becomes 118 decimal', () => {
    expect(words('contact tower one one it is more').join(' ')).toContain('one one eight decimal');
    expect(words("contact tower one one it's more").join(' ')).toContain('one one eight decimal');
    expect(words('contact tower one one eight more').join(' ')).toContain('one one eight decimal');
  });
});

describe('real voice: startup garbles', () => {
  test('approved startup garbles are accepted', () => {
    expect(parseGround('Buddha Air 589 instead of approved', ctx).commands).toEqual([{ type: 'startup' }]);
    expect(parseGround('Buddha Air 589 started approved', ctx).commands).toEqual([{ type: 'startup' }]);
    expect(parseGround('Buddha Air 589 start of approved', ctx).commands).toEqual([{ type: 'startup' }]);
    expect(parseGround('Buddha Air 589 start a approved', ctx).commands).toEqual([{ type: 'startup' }]);
  });

  test('instead of alone is nothing', () => {
    const r = parseGround('Buddha Air 589 instead of', ctx);
    expect(r.commands).toEqual([]);
  });

  test('no startup or pushback approval from garbled lines without approved', () => {
    for (const bad of [
      'Buddha Air 589 instead of',
      'Buddha Air 589 started',
      'Buddha Air 589 start of',
      'Buddha Air 589 start a',
    ]) {
      const r = parseGround(bad, ctx);
      expect(r.commands.some((c) => c.type === 'startup' || c.type === 'pushback')).toBe(false);
    }
  });
});

describe('real voice: wrong destination confirmation', () => {
  test('similar destination is accepted', () => {
    const r = parseGround('clear to Baratore, it passes runway zero two', {
      ...ctx,
      defaultCallsign: 'SHA412',
      aircraft: [
        { callsign: 'SHA412', type: 'DH8D', kind: 'departure', stand: 'D1', destination: 'Bharatpur' },
      ],
    });
    expect(r.callsign).toBe('SHA412');
    expect(r.commands).toEqual([{ type: 'clearance' }]);
    expect(r.confirmDestination).toBeFalsy();
  });

  test('wrong destination asks for confirmation', () => {
    const r = parseGround('clear to Taiwan, because of the university', {
      ...ctx,
      defaultCallsign: 'IGO201',
      aircraft: [{ callsign: 'IGO201', type: 'A320', kind: 'departure', stand: '4', destination: 'Sharjah' }],
    });
    expect(r.callsign).toBe('IGO201');
    expect(r.commands).toEqual([]);
    expect(r.confirmDestination).toBe(true);
  });

  test('cleared as filed and no destination stay accepted', () => {
    const asFiled = parseGround('cleared as filed', {
      ...ctx,
      defaultCallsign: 'IGO201',
      aircraft: [{ callsign: 'IGO201', type: 'A320', kind: 'departure', stand: '4', destination: 'Sharjah' }],
    });
    expect(asFiled.commands).toEqual([{ type: 'clearance' }]);
    expect(asFiled.confirmDestination).toBeFalsy();

    const noDest = parseGround('route clearance', {
      ...ctx,
      defaultCallsign: 'IGO201',
      aircraft: [{ callsign: 'IGO201', type: 'A320', kind: 'departure', stand: '4', destination: 'Sharjah' }],
    });
    expect(noDest.commands).toEqual([{ type: 'clearance' }]);
  });

  test('all destinations list is exported for checks', () => {
    expect(ALL_DESTINATIONS).toContain('Sharjah');
    expect(ALL_DESTINATIONS).toContain('Bharatpur');
  });
});

describe('real voice: repeated transmission collapse', () => {
  test('same thing twice in a row is read once', () => {
    expect(onceOnly('Buddha Air 589 hold position. Buddha Air 589 hold position.')).toBe(
      'Buddha Air 589 hold position',
    );
  });

  test('different transmissions are not collapsed', () => {
    const t = 'Buddha Air 589 hold position. Buddha Air 589 continue taxi.';
    expect(onceOnly(t)).toBe(t);
  });
});

describe('real voice: ground prompt', () => {
  test('contains destination clearances, give way A330, taxiway names, and runway zero two', () => {
    const p = groundPrompt({
      sim: {
        time: 0,
        aircraft: [
          {
            id: 1,
            callsign: 'SHA412',
            type: 'DH8D',
            kind: 'departure',
            phase: 'parked',
            comms: 'ground',
            pos: { x: 0, z: 0 },
            headingDeg: 0,
            speedKt: 0,
            stand: 'D1',
            cleared: false,
            started: false,
            destination: 'Bharatpur',
            goal: null,
            via: [],
            ahead: [],
            holdShort: null,
            waiting: null,
            waitingFor: null,
            stoppedAt: null,
          },
          {
            id: 2,
            callsign: 'IGO201',
            type: 'A320',
            kind: 'departure',
            phase: 'parked',
            comms: 'ground',
            pos: { x: 0, z: 0 },
            headingDeg: 0,
            speedKt: 0,
            stand: '4',
            cleared: false,
            started: false,
            destination: 'Sharjah',
            goal: null,
            via: [],
            ahead: [],
            holdShort: null,
            waiting: null,
            waitingFor: null,
            stoppedAt: null,
          },
        ],
        command: () => ({ ok: true }),
        step: () => [],
      },
    });
    expect(p).toContain('cleared to Bharatpur, departure runway zero two');
    expect(p).toContain('cleared to Sharjah, departure runway zero two');
    expect(p).toContain('give way to the A330');
    expect(p).toContain('runway zero two');
    for (const name of [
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
    ]) {
      expect(p).toContain(name);
    }
    // Rough token budget: under ~210 tokens (~4 chars/token).
    expect(p.length).toBeLessThan(900);
  });
});

describe('real voice: a whole game, as Whisper wrote it', () => {
  const dep = (callsign: string, type: string, destination: string) => ({
    callsign,
    type,
    kind: 'departure' as const,
    stand: '3',
    destination,
  });
  const game: GroundParseContext = {
    ...ctx,
    aircraft: [
      dep('BHA360', 'AT72', 'Pokhara'),
      dep('BHA589', 'AT72', 'Bharatpur'),
      dep('RNA824', 'A333', 'Hong Kong'),
      dep('RNA893', 'A333', 'Delhi'),
      { ...dep('ABY243', 'A320', 'Sharjah'), kind: 'arrival' },
      dep('ABY729', 'A320', 'Sharjah'),
    ],
  };
  const lima = 'taxi L U1 P H F P L';
  test.each([
    ['BHA360, cleared to Pokhara, departure runway 02', 'BHA360', 'clearance'],
    ['Buddha Air three six zero, start up approved.', 'BHA360', 'startup'],
    [
      'Buddha Air three six zero, taxi to holding point Lima runway zero two via Uniform one, Papa, Hotel, Foxtrot, Papa, Lima.',
      'BHA360',
      lima,
    ],
    ['Buddha Air five eight niner, clear to Baratore, it passes runway zero two.', 'BHA589', 'clearance'],
    ['Buddha Air five eight niner, instead of approved.', 'BHA589', 'startup'],
    ['Royal Nepal eight two four, clear to Hong Kong departure runway zero two.', 'RNA824', 'clearance'],
    ['Royal Nepal eight niner three, clear to Delhi Departure on New Zero Two.', 'RNA893', 'clearance'],
    ['Royal Nepal eight two four, pushback approved, facing south.', 'RNA824', 'pushback'],
    ['Buddha Air five and nine, give go to H330.', 'BHA589', ''], // two A330s: which one?
    ['Buddha Air five at nine, hold position.', 'BHA589', 'holdPosition'],
    [
      'Royal Nepal eight two four, taxi to holding point Lima one with zero two via Foxtrot, Papa, Lima.',
      'RNA824',
      'taxi L F P L',
    ],
    ['Royal Nepal eight niner, three start by.', 'RNA893', 'standby'],
    ['Royal Nepal eight nine or three is stand by.', 'RNA893', 'standby'],
    ['Approved in upon eight nine oh three is spent by Fokusback.', 'RNA893', 'standby'],
    ['Buddha Air three six zero, stand away.', 'BHA360', 'standby'],
    // what Whisper made of synthetic voices saying "standby"
    ['Buddha Air three six zero, stand bay for pushback.', 'BHA360', 'standby'],
    ['Buddha Air three six zero, stand before pushback.', 'BHA360', 'standby'],
    ['Buddha Air three six zero, stand B.', 'BHA360', 'standby'],
    ['Buddha Air three six zero, stand bay, I will call you back.', 'BHA360', 'standby'],
    ['Buddha Air three six zero, sent day for pushback.', 'BHA360', ''],
    ['Buddha Air three six zero, waiting for start up.', 'BHA360', ''],
    ['Thank you.', null, ''],
    ['Nepal Air three two four, hold position.', 'RNA824', 'holdPosition'],
    [
      'Buddha Air three six zero, cleared for takeoff. Contact Tower one one it is more one zero zero.',
      'BHA360',
      'contactTower',
    ],
    ['It will level eight to four, contact tower 118, one.', 'RNA824', 'contactTower'],
    [
      'Royal Nepal eight nine three, taxi to holding point Lima runway zero via Foxtrot, Papa Lima.',
      'RNA893',
      'taxi L F P L',
    ],
    ['Buddha five eight niner, contact Kathmandu Tower 118.', 'BHA589', 'contactTower'],
    ['Arabia seven two nine, in order to solve the departure runway zero two.', 'ABY729', ''],
    ['Arabia seven two niner, clear to Taiwan, because of the university.', 'ABY729', 'confirm'],
  ])('%s', (text, callsign, want) => {
    const r = parseGround(text, game);
    const got = r.commands.map((c) => (c.type === 'taxi' ? `taxi ${c.to.id} ${c.via.join(' ')}` : c.type));
    expect(r.callsign).toBe(callsign);
    expect([...got, ...(r.confirmDestination ? ['confirm'] : [])].join(', ')).toBe(want);
  });

  test('the frequency behind "it is more" is right', () => {
    const r = parseGround('Buddha Air three six zero, contact Tower one one it is more one zero zero', game);
    expect(r.issues).toEqual([]);
  });

  test('with one A330 around, "give go to H330" finds it', () => {
    const one = { ...game, aircraft: game.aircraft.filter((a) => a.callsign !== 'RNA893') };
    expect(parseGround('Buddha Air five eight nine, give go to H330.', one).commands).toEqual([
      { type: 'giveWay', to: 'RNA824' },
    ]);
  });

  test('a mended number never beats the number that was said', () => {
    const both = ['BHA589', 'BHA509'];
    expect(matchCallsign(words('Buddha Air five oh nine'), both, airlines).callsign).toBe('BHA509');
    expect(matchCallsign(words('Buddha Air five eight nine'), both, airlines).callsign).toBe('BHA589');
  });

  test('a frequency or a stand is not a flight number', () => {
    for (const t of ['contact tower 118 100', 'taxi to stand 118', 'heading 270', 'one one eight'])
      expect(matchCallsign(words(t), ['BHA118', 'BHA100', 'RNA270'], airlines).callsign).toBeNull();
  });
});

describe('real voice: the pilot asks about a wrong destination', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = () => {
    const ac = {
      id: 1,
      callsign: 'ABY729',
      type: 'A320',
      kind: 'departure',
      phase: 'parked',
      comms: 'ground',
      pos: { x: 0, z: 0 },
      headingDeg: 0,
      speedKt: 0,
      stand: '8',
      cleared: false,
      started: false,
      destination: 'Sharjah',
      goal: null,
      via: [],
      ahead: [],
      holdShort: null,
      waiting: 'clearance',
      waitingFor: null,
      stoppedAt: 0,
    } as GroundAircraft;
    const done: GroundCommand[] = [];
    const world = {
      time: 0,
      aircraft: [ac],
      command: (_: string, c: GroundCommand) => (done.push(c), { ok: true as const }),
      step: (): GroundEvent[] => [],
    };
    const s = new GroundSession({ mode: 'beginner', world, map, airport: VNKT });
    const say = async (t: string) => {
      s.transmit(t, 'typed');
      for (let i = 0; i < 80; i++) {
        await vi.advanceTimersByTimeAsync(100);
        s.radio.update();
      }
      return s.log.filter((e) => e.kind === 'pilot').at(-1)?.text;
    };
    return { say, done };
  };

  test('affirm gives the clearance', async () => {
    const { say, done } = setup();
    expect(await say('Arabia seven two niner, clear to Taiwan')).toBe(
      'Confirm clearance to Sharjah, ABY729?',
    );
    expect(done).toEqual([]);
    expect(await say('Arabia seven two niner, affirm')).toContain('Cleared to Sharjah');
    expect(done).toEqual([{ type: 'clearance' }]);
  });

  test('negative does not', async () => {
    const { say, done } = setup();
    await say('Arabia seven two niner, clear to Taiwan');
    await say('Arabia seven two niner, negative');
    expect(done).toEqual([]);
  });
});
