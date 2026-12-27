import { describe, expect, test } from 'vitest';
import { GROUND_MAPS, VNKT } from '../src/core';
import { GroundWorld } from '../src/core/ground/groundWorld';
import { GroundSession } from '../src/game/groundSession';
import { GROUND_LESSONS } from '../src/game/groundLessons';

const MAP = GROUND_MAPS.VNKT!;
/** Ten simulated minutes per step. */
const LIMIT_S = 600;

describe('Kathmandu Ground lessons', () => {
  for (const lesson of GROUND_LESSONS) {
    test(`${lesson.id} can be completed by following its steps`, () => {
      const world = new GroundWorld(MAP, VNKT, {
        seed: 1,
        arrivalsPerHour: 0,
        departuresPerHour: 0,
        startParked: 0,
        landing: '02',
      });
      lesson.setup(world);
      const session = new GroundSession({ mode: 'beginner', world, map: MAP, airport: VNKT });
      session.setSpeed(4);
      try {
        for (let i = 0; i < lesson.steps.length; i++) {
          const step = lesson.steps[i]!;
          expect(step.done(session), `step ${i + 1} is done before it is shown`).toBe(false);

          // Answer 15 s after the step appears.
          const appear = world.time;
          while (!step.done(session) && world.time - appear < 15) session.update(250);

          if (!step.done(session)) {
            if (step.say) {
              const before = session.log.length;
              session.transmit(step.say, 'typed');
              const entry = session.log.slice(before).find((e) => e.kind === 'you');
              expect(entry, `step ${i + 1} did not reach the parser`).toBeDefined();
              if (entry?.kind === 'you') {
                expect(entry.understood, `step ${i + 1}: ${step.say}`).toBe(true);
                expect(
                  entry.issues.filter((x) => x.severity === 'warn' || x.severity === 'error'),
                  `step ${i + 1}: ${step.say}`,
                ).toEqual([]);
              }
            } else if (step.callsign) {
              // Tow back is a map action, not a radio phrase.
              session.send(step.callsign, [{ type: 'towBack' }]);
            }
          }

          const start = world.time;
          while (!step.done(session) && world.time - start < LIMIT_S) session.update(250);
          expect(step.done(session), `stuck at step ${i + 1}: ${step.text}`).toBe(true);
          expect(world.time - start).toBeLessThanOrEqual(LIMIT_S);
        }

        if (lesson.id !== 'nose') {
          const bad = session.log.filter((e) => e.kind === 'system' && e.tone === 'bad');
          expect(bad, bad.map((e) => (e.kind === 'system' ? e.text : '')).join(' | ')).toEqual([]);
        }
      } finally {
        session.finish();
      }
    }, 30000);
  }
});
