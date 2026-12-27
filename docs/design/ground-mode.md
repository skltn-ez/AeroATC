# Ground mode at Kathmandu: where it stands and what comes next

Written 26 December 2026 as a hand-over for the thread that builds the moving part. The background report is
`reports/Kathmandu ground control mode.md`; choices and sources are in `DECISIONS.md`, "Ground mode at Kathmandu".

## Done (steps 1 to 5: the map)

- Branch `ground-mode`, on top of `kathmandu`. On the owner's public fork since 26 December 2026, with their yes; ask again
  before pushing later work.
- `data/ground/VNKT.json` (from `scripts/build-vnkt-ground.py osm-vnkt-ground-cache.json`; edit the script, never the JSON):
  the airport with its expansion finished. `checkGroundMap` finds no problems.
- `src/core/ground/`: the taxiway graph, routes, holds and stands. `src/render/groundmap.ts`, `groundscene.ts`,
  `planform.ts`: the drawing. `src/ui/GroundMapPage.tsx`, `groundInfo.ts`, `groundRoute.ts`: the page.
- Stand sizes S, M, L, XL (`standSize`). Aircraft shapes for all 16 types, at true size.
- **Point button** (`src/dev/pointAt.ts`, development only): the owner clicks a spot, types a comment and pastes the note.
  Its "m along from 02, m across" are the x and y used in the build script.

## Done (steps 6 and 7: the game, 27 December 2026)

Playable from the menu (Ground, Kathmandu Ground), Beginner without a time limit or Professional for 45 minutes. Runway 02 only.

- `src/core/ground/`: `taxiRoute.ts` turns a clearance `taxi {to, via[], holdShort?}` into a way; `groundSim.ts` moves the
  aircraft (following, giving way, head-on stops, tow-back, pushback); `runwayPaths.ts` has pushbacks, line-ups and exits;
  `groundTraffic.ts` plans the traffic; `groundWorld.ts` adds the automatic Tower, landings, take-offs and go-arounds.
- `src/game/groundSession.ts`: radio, log and score. `groundAdvice.ts`: the Beginner hints. `src/phraseology/ground.ts`: parser,
  readbacks and calls.
- `groundLessons.ts`: five guided lessons. `groundScore.ts`: the one score formula. `src/phraseology/groundReadbackError.ts`:
  readback errors in Professional; only the words are wrong, the aircraft still does the right thing.
- `src/ui/GroundGame.tsx` (voice, keys, sound, debrief) and `GroundPlay.tsx` (the screen); `src/sound/groundSounds.ts`.
- `tests/ground-world.test.ts` plays two hours with a simple player on three seeds; `tests/ground-advice.test.ts` does the same
  with the Beginner hints. Both fail on overlaps, jams or too many go-arounds.

The puzzle is that F, P and H are one lane used both ways. Things worth knowing before changing the simulation:

- A landed aircraft stops 34 m before F's centreline, so others can pass while its tail is still over the hold line. It leaves
  by the first exit from which its stand can be reached; for a Domestic stand that is always B, by its northern branch onto H.
- `GroundWorld.final[].eta` is the sim time of touchdown, known four minutes ahead; subtract `time` for seconds to go.
- Two rules make aircraft wait for each other, following and crossing. They must agree on who goes first, or both stand still
  for good: `goesFirst` and the `following` set see to that. After a change there, run many seeds, not only the five in the tests.
- An aircraft pushing back owns its path until it is done and never counts as head-on.
- `findWay` is the one place that knows how an aircraft leaves its stand; hints and the drawn route use it too.

## Next

- Runway 20, crossing traffic, the hangar areas and stands R1 to R4 and D15 to D17.

## Open question for the owner

- Colour the aircraft by airline, or keep them all yellow?
