import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { GROUND_MAPS, VNKT } from '../src/core';
import { GroundWorld } from '../src/core/ground/groundWorld';
import { GroundSession } from '../src/game/groundSession';
import { GROUND_LESSONS } from '../src/game/groundLessons';

const MAP = GROUND_MAPS.VNKT!;
/** Ten simulated minutes per step. */
const LIMIT_S = 600;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('Kathmandu Ground lessons', () => {
  for (const lesson of GROUND_LESSONS) {
    test(`${lesson.id} can be completed by following its steps`, async () => {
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
      // The pilots talk on the real clock: move it along with the game.
      const tick = async () => {
        session.update(250);
        await vi.advanceTimersByTimeAsync(250);
      };
      try {
        for (let i = 0; i < lesson.steps.length; i++) {
          const step = lesson.steps[i]!;
          expect(step.done(session), `step ${i + 1} is done before it is shown`).toBe(false);

          // Answer 15 s after the step appears.
          const appear = world.time;
          while (!step.done(session) && world.time - appear < 15) await tick();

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
          while (!step.done(session) && world.time - start < LIMIT_S) await tick();
          expect(step.done(session), `stuck at step ${i + 1}: ${step.text}`).toBe(true);
          expect(world.time - start).toBeLessThanOrEqual(LIMIT_S);
        }

        await vi.advanceTimersByTimeAsync(20000);
        // The pilots do it: no "unable" to an instruction the lesson gave.
        const spoken = session.log.flatMap((e) => (e.kind === 'pilot' ? [e.text] : []));
        expect(spoken.length).toBeGreaterThan(0);
        expect(spoken.filter((t) => /unable|say again/i.test(t))).toEqual([]);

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

describe('an impatient player', () => {
  // Sends each instruction before the card asks, and again once it does. Tows back whoever ends up nose to nose;
  // in that lesson only one early try, or it would drive back into the other for ever.
  for (const lesson of GROUND_LESSONS) {
    test(`${lesson.id} still finishes`, async () => {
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
      let shown = 0;
      let next = 0;
      const early = new Set<number>();
      try {
        for (let i = 0; shown < lesson.steps.length && world.time < 2400; i++) {
          session.update(250);
          await vi.advanceTimersByTimeAsync(250);
          while (lesson.steps[shown]?.done(session)) shown++;
          if (i % 10) continue;
          // Ahead of the card: on to the next instruction as soon as this one is carried out.
          while (
            next < lesson.steps.length &&
            (!lesson.steps[next]!.say || lesson.steps[next]!.done(session))
          )
            next++;
          // What the card asks now comes first.
          if (lesson.steps[shown]?.say) next = shown;
          const say = lesson.steps[next]?.say;
          if (say && (next <= shown || lesson.id !== 'nose' || !early.has(next))) {
            if (next > shown && world.sim.aircraft.length) early.add(next);
            session.transmit(say, 'typed');
          }
          const stuck = world.sim.aircraft.find((a) => a.kind === 'departure' && a.waiting === 'headOn');
          if (stuck) session.send(stuck.callsign, [{ type: 'towBack' }]);
        }
        expect(shown, `stuck at: ${lesson.steps[shown]?.text}`).toBe(lesson.steps.length);
      } finally {
        session.finish();
      }
    }, 30000);
  }
});

test('the lane lesson also accepts "give way" instead of "hold position"', async () => {
  const lesson = GROUND_LESSONS.find((l) => l.id === 'lane')!;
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
  session.transmit('HIM404 give way to BHA404', 'typed');
  let shown = 0;
  for (let i = 0; shown < lesson.steps.length && world.time < 1200; i++) {
    session.update(250);
    await vi.advanceTimersByTimeAsync(250);
    while (lesson.steps[shown]?.done(session)) shown++;
    const say = lesson.steps[shown]?.say;
    if (say && shown > 0 && i % 20 === 0) session.transmit(say, 'typed');
  }
  session.finish();
  expect(shown, lesson.steps[shown]?.text).toBe(lesson.steps.length);
}, 30000);
