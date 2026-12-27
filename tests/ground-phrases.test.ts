import { describe, expect, test } from 'vitest';
import { GROUND_MAPS, VNKT } from '../src/core';
import type { GroundCommand } from '../src/core/ground/types';
import {
  GROUND_RULE_TEXT,
  groundCall,
  groundChip,
  groundPhrase,
  groundReadback,
  parseGround,
  type GroundParseContext,
} from '../src/phraseology/ground';

const map = GROUND_MAPS.VNKT!;
const aircraft = [
  { callsign: 'BHA205', type: 'AT72', kind: 'arrival' as const, stand: '5', destination: 'Delhi' },
  { callsign: 'NYT671', type: 'AT72', kind: 'departure' as const, stand: 'N12', destination: 'Pokhara' },
  { callsign: 'SHA412', type: 'DH8D', kind: 'departure' as const, stand: 'D1', destination: 'Biratnagar' },
  { callsign: 'IGO201', type: 'A320', kind: 'departure' as const, stand: '4', destination: 'Dubai' },
  { callsign: 'QTR648', type: 'A333', kind: 'arrival' as const, stand: '1', destination: 'Doha' },
];
const airlines = VNKT.airlines;

const ctx: GroundParseContext = {
  map,
  airlines,
  aircraft,
  towerName: 'Kathmandu Tower',
  towerMhz: '118.1',
  defaultCallsign: 'BHA205',
};

describe('ground phrase round trip', () => {
  const cases: { name: string; cmd: GroundCommand; cs?: string }[] = [
    { name: 'clearance', cmd: { type: 'clearance' }, cs: 'IGO201' },
    { name: 'startup', cmd: { type: 'startup' } },
    { name: 'pushback', cmd: { type: 'pushback' } },
    { name: 'pushback facing', cmd: { type: 'pushback', facing: 'south' } },
    { name: 'taxi stand', cmd: { type: 'taxi', to: { kind: 'stand', id: '4' }, via: ['F'] } },
    { name: 'taxi runway hold', cmd: { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'] } },
    {
      name: 'taxi with hold short',
      cmd: { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'], holdShort: 'P2' },
    },
    { name: 'hold short', cmd: { type: 'holdShort', of: 'P2' } },
    { name: 'hold position', cmd: { type: 'holdPosition' } },
    { name: 'continue taxi', cmd: { type: 'continueTaxi' } },
    { name: 'give way type', cmd: { type: 'giveWay', to: 'QTR648' } },
    { name: 'give way callsign', cmd: { type: 'giveWay', to: 'NYT671' } },
    { name: 'contact tower', cmd: { type: 'contactTower' } },
    { name: 'say again', cmd: { type: 'sayAgain' } },
  ];
  for (const c of cases) {
    test(c.name, () => {
      const cs = c.cs ?? 'BHA205';
      const p = groundPhrase(cs, [c.cmd], ctx);
      const r = parseGround(p.text, { ...ctx, defaultCallsign: undefined });
      expect(r.callsign).toBe(cs);
      expect(r.commands).toEqual([c.cmd]);
      expect(r.issues).toEqual([]);
    });
  }
});

describe('ground parsing cases', () => {
  const cases: {
    text: string;
    callsign: string | null;
    commands: GroundCommand[];
    rules?: string[];
    negative?: boolean;
    ambiguous?: boolean;
  }[] = [
    // startup
    { text: 'Buddha Air 205 start up approved', callsign: 'BHA205', commands: [{ type: 'startup' }] },
    { text: 'Buddha Air 205 startup approved', callsign: 'BHA205', commands: [{ type: 'startup' }] },
    {
      text: 'Buddha Air 205 start up cleared',
      callsign: 'BHA205',
      commands: [{ type: 'startup' }],
      rules: ['startupCleared'],
    },

    // clearance
    { text: 'Buddha Air 205 cleared to Delhi', callsign: 'BHA205', commands: [{ type: 'clearance' }] },
    {
      text: 'Buddha Air 205 route clearance to Delhi',
      callsign: 'BHA205',
      commands: [{ type: 'clearance' }],
    },
    {
      text: 'Buddha Air 205 cleared to Delhi departure runway 02',
      callsign: 'BHA205',
      commands: [{ type: 'clearance' }],
    },
    { text: 'IGO201 route clearance Delhi', callsign: 'IGO201', commands: [{ type: 'clearance' }] },

    // pushback
    { text: 'Buddha Air 205 pushback approved', callsign: 'BHA205', commands: [{ type: 'pushback' }] },
    {
      text: 'Buddha Air 205 pushback approved facing south',
      callsign: 'BHA205',
      commands: [{ type: 'pushback', facing: 'south' }],
    },
    {
      text: 'Buddha Air 205 pushback approved face north',
      callsign: 'BHA205',
      commands: [{ type: 'pushback', facing: 'north' }],
    },
    {
      text: 'Buddha Air 205 pushback approved tail north',
      callsign: 'BHA205',
      commands: [{ type: 'pushback', facing: 'south' }],
    },
    {
      text: 'Buddha Air 205 pushback approved tail south',
      callsign: 'BHA205',
      commands: [{ type: 'pushback', facing: 'north' }],
    },
    {
      text: 'Buddha Air 205 pushback cleared',
      callsign: 'BHA205',
      commands: [{ type: 'pushback' }],
      rules: ['pushbackCleared'],
    },

    // taxi basic
    {
      text: 'Buddha Air 205 taxi to stand 4 via Foxtrot',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: '4' }, via: ['F'] }],
    },
    {
      text: 'Buddha Air 205 taxi to stand November one two via Papa',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: 'N12' }, via: ['P'] }],
    },
    {
      text: 'Buddha Air 205 taxi to holding point Echo runway 02 via Foxtrot',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'E' }, via: ['F'] }],
    },
    {
      text: 'Buddha Air 205 taxi holding point K via F P',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'K' }, via: ['F', 'P'] }],
      rules: ['runwayMissing'],
    },
    {
      text: 'Buddha Air 205 taxi via F to stand 5',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: '5' }, via: ['F'] }],
    },
    {
      text: 'Buddha Air 205 taxi to holding point Lima via Foxtrot, Papa, hold short of Papa 2',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'], holdShort: 'P2' }],
      rules: ['runwayMissing'],
    },
    {
      text: 'Buddha Air 205 taxi to holding point Lima runway 02 via Foxtrot, Papa, hold short of Papa 2',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'], holdShort: 'P2' }],
    },

    // taxi variants
    {
      text: 'Buddha Air 205 taxi to stand 11 via Hotel',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: '11' }, via: ['H'] }],
    },
    {
      text: 'Buddha Air 205 taxi to stand D3 via F',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: 'D3' }, via: ['F'] }],
    },
    {
      text: 'Buddha Air 205 taxi to stand Delta 3 via Foxtrot',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: 'D3' }, via: ['F'] }],
    },
    {
      text: 'Buddha Air 205 taxi to stand N 12 via Papa',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: 'N12' }, via: ['P'] }],
    },
    {
      text: 'Buddha Air 205 taxi to holding point S runway 02 via Foxtrot Papa',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'S' }, via: ['F', 'P'] }],
    },
    {
      text: 'Buddha Air 205 taxi to holding point T runway 02 via F H P',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'T' }, via: ['F', 'H', 'P'] }],
    },
    {
      text: 'IGO201 taxi to stand 5 via Foxtrot then Hotel',
      callsign: 'IGO201',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: '5' }, via: ['F', 'H'] }],
    },
    {
      text: 'IGO201 taxi to stand 5 via Foxtrot and Hotel',
      callsign: 'IGO201',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: '5' }, via: ['F', 'H'] }],
    },

    // hold short standalone
    {
      text: 'Buddha Air 205 hold short of Papa 2',
      callsign: 'BHA205',
      commands: [{ type: 'holdShort', of: 'P2' }],
    },
    {
      text: 'Buddha Air 205 holding short of F',
      callsign: 'BHA205',
      commands: [{ type: 'holdShort', of: 'F' }],
    },
    {
      text: 'Buddha Air 205 hold short Papa 2',
      callsign: 'BHA205',
      commands: [{ type: 'holdShort', of: 'P2' }],
    },
    {
      text: 'Buddha Air 205 hold short of P1',
      callsign: 'BHA205',
      commands: [{ type: 'holdShort', of: 'P1' }],
    },
    {
      text: 'Buddha Air 205 hold short of S1',
      callsign: 'BHA205',
      commands: [{ type: 'holdShort', of: 'S1' }],
    },
    {
      text: 'Buddha Air 205 hold short of T1',
      callsign: 'BHA205',
      commands: [{ type: 'holdShort', of: 'T1' }],
    },
    {
      text: 'Buddha Air 205 hold short of Uniform one',
      callsign: 'BHA205',
      commands: [{ type: 'holdShort', of: 'U1' }],
    },

    // hold position / continue
    { text: 'Buddha Air 205 hold position', callsign: 'BHA205', commands: [{ type: 'holdPosition' }] },
    {
      text: 'Buddha Air 205 stop',
      callsign: 'BHA205',
      commands: [{ type: 'holdPosition' }],
      rules: ['stopWord'],
    },
    { text: 'Buddha Air 205 continue taxi', callsign: 'BHA205', commands: [{ type: 'continueTaxi' }] },
    { text: 'Buddha Air 205 continue', callsign: 'BHA205', commands: [{ type: 'continueTaxi' }] },
    { text: 'Buddha Air 205 resume taxi', callsign: 'BHA205', commands: [{ type: 'continueTaxi' }] },

    // give way
    {
      text: 'Buddha Air 205 give way to the A320',
      callsign: 'BHA205',
      commands: [{ type: 'giveWay', to: 'IGO201' }],
    },
    {
      text: 'Buddha Air 205 give way to Ifly 201',
      callsign: 'BHA205',
      commands: [{ type: 'giveWay', to: 'IGO201' }],
    },
    {
      text: 'Buddha Air 205 give way to the ATR',
      callsign: 'BHA205',
      commands: [{ type: 'giveWay', to: 'NYT671' }],
    },
    {
      text: 'Buddha Air 205 give way to the Dash 8 from your right',
      callsign: 'BHA205',
      commands: [{ type: 'giveWay', to: 'SHA412' }],
    },
    {
      text: 'Buddha Air 205 give way to the Q400',
      callsign: 'BHA205',
      commands: [{ type: 'giveWay', to: 'SHA412' }],
    },
    { text: 'Buddha Air 205 give way to the 737', callsign: 'BHA205', commands: [], rules: ['giveWayWho'] },
    {
      text: 'Buddha Air 205 give way to the A330',
      callsign: 'BHA205',
      commands: [{ type: 'giveWay', to: 'QTR648' }],
    },
    { text: 'Ifly 201 give way to the ATR', callsign: 'IGO201', commands: [], rules: ['giveWayWho'] },

    // contact tower
    { text: 'Buddha Air 205 contact Tower 118.1', callsign: 'BHA205', commands: [{ type: 'contactTower' }] },
    {
      text: 'Buddha Air 205 contact Kathmandu Tower 118.1',
      callsign: 'BHA205',
      commands: [{ type: 'contactTower' }],
    },
    {
      text: 'Buddha Air 205 contact tower',
      callsign: 'BHA205',
      commands: [{ type: 'contactTower' }],
      rules: ['frequencyMissing'],
    },
    {
      text: 'Buddha Air 205 contact Kathmandu Tower 118.7',
      callsign: 'BHA205',
      commands: [{ type: 'contactTower' }],
      rules: ['frequencyWrong'],
    },
    {
      text: 'Buddha Air 205 contact ground 121.9',
      callsign: 'BHA205',
      commands: [],
      rules: ['alreadyOnGround'],
    },
    {
      text: 'Buddha Air 205 contact kathmandu ground',
      callsign: 'BHA205',
      commands: [],
      rules: ['alreadyOnGround'],
    },

    // say again
    { text: 'Buddha Air 205 say again', callsign: 'BHA205', commands: [{ type: 'sayAgain' }] },

    // multiple instructions
    {
      text: 'Buddha Air 205 start up approved pushback approved facing south',
      callsign: 'BHA205',
      commands: [{ type: 'startup' }, { type: 'pushback', facing: 'south' }],
    },
    {
      text: 'IGO201 taxi to holding point Echo runway 02 via Foxtrot, hold short of Papa 2, contact Tower 118.1',
      callsign: 'IGO201',
      commands: [
        { type: 'taxi', to: { kind: 'hold', id: 'E' }, via: ['F'], holdShort: 'P2' },
        { type: 'contactTower' },
      ],
    },
    {
      text: 'Buddha Air 205 pushback approved tail north taxi to holding point L runway 02 via F P',
      callsign: 'BHA205',
      commands: [
        { type: 'pushback', facing: 'south' },
        { type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'] },
      ],
    },

    // default callsign
    {
      text: 'taxi to stand 4 via Foxtrot',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: '4' }, via: ['F'] }],
    },
    { text: 'hold position', callsign: 'BHA205', commands: [{ type: 'holdPosition' }] },
    { text: 'continue taxi', callsign: 'BHA205', commands: [{ type: 'continueTaxi' }] },

    // unknown callsign
    { text: 'Speedbird 123 taxi to stand 4 via Foxtrot', callsign: null, commands: [] },

    // negative
    {
      text: 'Buddha Air 205 negative hold position',
      callsign: 'BHA205',
      commands: [{ type: 'holdPosition' }],
      negative: true,
    },
    {
      text: 'Buddha Air 205 correction hold short of Papa 2',
      callsign: 'BHA205',
      commands: [{ type: 'holdShort', of: 'P2' }],
      negative: true,
    },

    // runwayNotYours
    {
      text: 'Buddha Air 205 cleared for takeoff',
      callsign: 'BHA205',
      commands: [],
      rules: ['runwayNotYours'],
    },
    { text: 'Buddha Air 205 cleared to land', callsign: 'BHA205', commands: [], rules: ['runwayNotYours'] },
    {
      text: 'Buddha Air 205 line up and wait runway 02',
      callsign: 'BHA205',
      commands: [],
      rules: ['runwayNotYours'],
    },
    { text: 'Buddha Air 205 cross runway 02', callsign: 'BHA205', commands: [], rules: ['runwayNotYours'] },
    {
      text: 'Buddha Air 205 backtrack runway 02',
      callsign: 'BHA205',
      commands: [],
      rules: ['runwayNotYours'],
    },

    // unknown place
    {
      text: 'Buddha Air 205 taxi to stand 99 via Foxtrot',
      callsign: 'BHA205',
      commands: [],
      rules: ['unknownPlace'],
    },
    {
      text: 'Buddha Air 205 taxi to holding point X-ray runway 02 via Foxtrot',
      callsign: 'BHA205',
      commands: [],
      rules: ['unknownPlace'],
    },
    {
      text: 'Buddha Air 205 taxi to stand 4 via Zulu',
      callsign: 'BHA205',
      commands: [],
      rules: ['unknownPlace'],
    },

    // ASR/voice mistakes
    {
      text: 'Buddha Air 205 taxi to holding point eco runway 02 via Foxtrot',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'E' }, via: ['F'] }],
    },
    {
      text: 'Buddha Air 205 taxi to stand for via Foxtrot',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: '4' }, via: ['F'] }],
    },
    {
      text: 'Buddha Air 205 taxi to holding point Lima runway 02 via Foxtrot, papa, hold short of papa too',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'], holdShort: 'P2' }],
    },
    {
      text: 'Buddha Air 205 hold short of papa too',
      callsign: 'BHA205',
      commands: [{ type: 'holdShort', of: 'P2' }],
    },
    {
      text: 'Buddha Air 205 taxi too stand for via foxtrot',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: '4' }, via: ['F'] }],
    },

    // typed short forms
    {
      text: 'BHA205 taxi to stand 4 via F',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: '4' }, via: ['F'] }],
    },
    {
      text: 'BHA205 taxi to stand N12 via P',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: 'N12' }, via: ['P'] }],
    },
    {
      text: 'BHA205 taxi to holding point L via F P',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'] }],
      rules: ['runwayMissing'],
    },
    { text: 'BHA205 hold short P2', callsign: 'BHA205', commands: [{ type: 'holdShort', of: 'P2' }] },
    { text: 'BHA205 contact tower 118.1', callsign: 'BHA205', commands: [{ type: 'contactTower' }] },
    { text: 'BHA205 startup approved', callsign: 'BHA205', commands: [{ type: 'startup' }] },
    {
      text: 'BHA205 pushback approved facing south',
      callsign: 'BHA205',
      commands: [{ type: 'pushback', facing: 'south' }],
    },

    // intermediate as holding point (warn, still accepted)
    {
      text: 'Buddha Air 205 taxi to holding point Papa 2 via Foxtrot',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'P2' }, via: ['F'] }],
      rules: ['holdingPointIntermediate'],
    },

    // via missing
    {
      text: 'Buddha Air 205 taxi to stand 4',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: '4' }, via: [] }],
      rules: ['viaMissing'],
    },

    // give way ambiguity/no match
    { text: 'Buddha Air 205 give way to the B737', callsign: 'BHA205', commands: [], rules: ['giveWayWho'] },

    // more natural variants
    {
      text: 'Ifly 201 taxi to stand 5 via F H',
      callsign: 'IGO201',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: '5' }, via: ['F', 'H'] }],
    },
    {
      text: 'QTR648 taxi to stand 1 via Foxtrot',
      callsign: 'QTR648',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: '1' }, via: ['F'] }],
    },
    {
      text: 'SHA412 taxi to holding point Echo runway 02 via Foxtrot',
      callsign: 'SHA412',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'E' }, via: ['F'] }],
    },
    {
      text: 'BHA205 taxi to holding point U runway 02 via F H P',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'U' }, via: ['F', 'H', 'P'] }],
    },
    { text: 'Buddha Air 205 cleared to Pokhara', callsign: 'BHA205', commands: [{ type: 'clearance' }] },
    {
      text: 'Buddha Air 205 contact kathmandu tower 118 decimal 1',
      callsign: 'BHA205',
      commands: [{ type: 'contactTower' }],
    },
    {
      text: 'Buddha Air 205 contact kathmandu tower one one eight decimal one',
      callsign: 'BHA205',
      commands: [{ type: 'contactTower' }],
    },
    {
      text: 'Buddha Air 205 contact kathmandu tower one one eight point one',
      callsign: 'BHA205',
      commands: [{ type: 'contactTower' }],
    },
    {
      text: 'Buddha Air 205 taxi via Foxtrot Papa to holding point Lima runway 02',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'] }],
    },
    { text: 'BHA205 continue', callsign: 'BHA205', commands: [{ type: 'continueTaxi' }] },
    { text: 'BHA205 say again', callsign: 'BHA205', commands: [{ type: 'sayAgain' }] },
    { text: 'BHA205 hold short of S1', callsign: 'BHA205', commands: [{ type: 'holdShort', of: 'S1' }] },
    { text: 'BHA205 hold short of T1', callsign: 'BHA205', commands: [{ type: 'holdShort', of: 'T1' }] },
    {
      text: 'Buddha Air 205 give way to the Airbus A330',
      callsign: 'BHA205',
      commands: [{ type: 'giveWay', to: 'QTR648' }],
    },
    {
      text: 'Buddha Air 205 taxi to stand N1 via T P',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: 'N1' }, via: ['T', 'P'] }],
    },
    {
      text: 'Buddha Air 205 taxi to stand N18 via T P',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: 'N18' }, via: ['T', 'P'] }],
    },
    {
      text: 'Buddha Air 205 taxi to stand D7 via F H',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: 'D7' }, via: ['F', 'H'] }],
    },
    {
      text: 'Buddha Air 205 pushback approved, face south',
      callsign: 'BHA205',
      commands: [{ type: 'pushback', facing: 'south' }],
    },
    {
      text: 'Buddha Air 205 taxi to holding point B runway 02 via F',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'B' }, via: ['F'] }],
    },
    {
      text: 'Buddha Air 205 taxi to holding point C runway 02 via F',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'C' }, via: ['F'] }],
    },
    {
      text: 'Buddha Air 205 taxi to holding point D runway 02 via F',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'D' }, via: ['F'] }],
    },

    // point 1: unknown callsign prefix should not use default when not an instruction
    { text: 'Speedbird 123 taxi to stand 4', callsign: null, commands: [] },

    // point 4: short typed bare goals
    {
      text: 'taxi 5 via f',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: '5' }, via: ['F'] }],
    },
    {
      text: 'taxi to 5 via F',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: '5' }, via: ['F'] }],
    },
    {
      text: 'taxi N12 via P',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: 'N12' }, via: ['P'] }],
    },
    {
      text: 'taxi L via F P',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'] }],
      rules: ['runwayMissing'],
    },
    {
      text: 'taxi to K via foxtrot papa',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'K' }, via: ['F', 'P'] }],
      rules: ['runwayMissing'],
    },
    {
      text: 'taxi via F P to L',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'] }],
      rules: ['runwayMissing'],
    },
    {
      text: 'taxi via F to 5',
      callsign: 'BHA205',
      commands: [{ type: 'taxi', to: { kind: 'stand', id: '5' }, via: ['F'] }],
    },

    // point 5: push variants
    { text: 'push approved', callsign: 'BHA205', commands: [{ type: 'pushback' }] },
    {
      text: 'push and start approved',
      callsign: 'BHA205',
      commands: [{ type: 'startup' }, { type: 'pushback' }],
    },
    {
      text: 'pushback and start up approved',
      callsign: 'BHA205',
      commands: [{ type: 'startup' }, { type: 'pushback' }],
    },
    { text: 'push back approved', callsign: 'BHA205', commands: [{ type: 'pushback' }] },

    // point 6: hold short of runway is ignored
    { text: 'hold short of runway 02', callsign: 'BHA205', commands: [] },
  ];

  test('has at least 90 cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(90);
  });

  for (const [idx, c] of cases.entries()) {
    test(`#${idx + 1} ${c.text.slice(0, 60)}`, () => {
      const r = parseGround(c.text, ctx);
      expect(r.callsign).toBe(c.callsign);
      expect(r.commands).toEqual(c.commands);
      if (c.rules) expect(r.issues.map((i) => i.rule)).toEqual(c.rules);
      if (c.negative !== undefined) expect(r.negative).toBe(c.negative);
      if (c.ambiguous !== undefined) expect(r.ambiguous).toBe(c.ambiguous);
    });
  }
});

describe('ground chips and calls', () => {
  test('chips', () => {
    expect(groundChip({ type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'] })).toBe(
      'TAXI L via F P',
    );
    expect(groundChip({ type: 'pushback', facing: 'south' })).toBe('PUSH south');
    expect(groundChip({ type: 'holdShort', of: 'P2' })).toBe('HOLD SHORT P2');
    expect(groundChip({ type: 'giveWay', to: 'BHA205' })).toBe('GIVE WAY BHA205');
    expect(groundChip({ type: 'contactTower' })).toBe('TOWER');
    expect(groundChip({ type: 'startup' })).toBe('START UP');
    expect(groundChip({ type: 'clearance' })).toBe('CLEARANCE');
    expect(groundChip({ type: 'holdPosition' })).toBe('HOLD');
    expect(groundChip({ type: 'continueTaxi' })).toBe('CONTINUE');
    expect(groundChip({ type: 'sayAgain' })).toBe('SAY AGAIN');
  });

  test('calls', () => {
    const bha = aircraft[0]!;
    expect(groundCall('vacated', bha, ctx).text).toBe(
      'Kathmandu Ground, BHA205, ATR 72, runway vacated, request taxi',
    );
    expect(groundCall('clearance', { ...bha, stand: '5', destination: 'Delhi' }, ctx).text).toBe(
      'Kathmandu Ground, BHA205, ATR 72, stand 5, request clearance to Delhi',
    );
    expect(groundCall('startup', { ...bha, stand: '5' }, ctx).text).toBe(
      'Kathmandu Ground, BHA205, ATR 72, stand 5, request start up',
    );
    expect(groundCall('pushback', { ...bha, stand: '5' }, ctx).text).toBe(
      'Kathmandu Ground, BHA205, ATR 72, stand 5, request pushback',
    );
    expect(groundCall('taxi', bha, ctx).text).toBe('Kathmandu Ground, BHA205, ATR 72, request taxi');
    expect(groundCall('holding', { ...bha, hold: 'L' }, ctx).text).toBe(
      'Kathmandu Ground, BHA205, ATR 72, holding point Lima',
    );
  });

  test('rule text exists for all rules', () => {
    const rules = [
      'startupCleared',
      'pushbackCleared',
      'holdingPointIntermediate',
      'viaMissing',
      'runwayMissing',
      'stopWord',
      'frequencyMissing',
      'frequencyWrong',
      'runwayNotYours',
      'unknownPlace',
      'giveWayWho',
      'alreadyOnGround',
    ];
    for (const r of rules) expect(GROUND_RULE_TEXT[r]).toBeTruthy();
  });
});

describe('ground readbacks', () => {
  test('basic readbacks', () => {
    expect(
      groundReadback(
        'BHA205',
        [{ type: 'taxi', to: { kind: 'hold', id: 'L' }, via: ['F', 'P'], holdShort: 'P2' }],
        ctx,
      ).text,
    ).toBe('Holding point Lima runway 02 via Foxtrot, Papa, holding short of Papa 2, BHA205');
    expect(groundReadback('BHA205', [{ type: 'holdPosition' }], ctx).text).toBe('Holding position, BHA205');
    expect(groundReadback('BHA205', [{ type: 'giveWay', to: 'IGO201' }], ctx).text).toBe(
      'Giving way to the A320, BHA205',
    );
    expect(groundReadback('BHA205', [{ type: 'giveWay', to: 'SHA412' }], ctx).text).toBe(
      'Giving way to the Dash 8, BHA205',
    );
    expect(groundReadback('BHA205', [{ type: 'contactTower' }], ctx).text).toBe(
      'Kathmandu Tower 118.1, BHA205',
    );
    expect(groundReadback('BHA205', [{ type: 'startup' }], ctx).text).toBe('Start up approved, BHA205');
    expect(groundReadback('BHA205', [{ type: 'pushback', facing: 'south' }], ctx).text).toBe(
      'Pushback approved, facing south, BHA205',
    );
  });
});

describe('ambiguous callsign', () => {
  test('ambiguous when two callsigns match equally', () => {
    const r = parseGround('Buddha Air 202 taxi to stand 4 via F', {
      ...ctx,
      aircraft: [
        { callsign: 'BHA201', type: 'AT72', kind: 'departure' as const, stand: '4', destination: 'Pokhara' },
        { callsign: 'BHA203', type: 'AT72', kind: 'departure' as const, stand: '5', destination: 'Pokhara' },
      ],
      defaultCallsign: undefined,
    });
    expect(r.ambiguous).toBe(true);
    expect(r.callsign).toBeNull();
    expect(r.commands).toEqual([]);
  });
});

test('feedback quotes "holding point", not the normalized "decimal"', () => {
  const r = parseGround('IGO201 taxi to holding point Lima', ctx);
  expect(r.issues.map((i) => i.said).join(' ')).toContain('holding point');
  expect(r.issues.map((i) => i.said).join(' ')).not.toContain('decimal');
});
