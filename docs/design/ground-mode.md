# Ground mode at Kathmandu: where it stands and what comes next

Written 26 December 2026 as a hand-over for the thread that builds the moving part. The background report is
`reports/Kathmandu ground control mode.md`; choices and sources are in `DECISIONS.md`, "Ground mode at Kathmandu".

## Done (steps 1 to 5: the map)

- Branch `ground-mode`, on top of `kathmandu`. **Not pushed**: the owner has not said yes to that.
- `data/ground/VNKT.json` (from `scripts/build-vnkt-ground.py osm-vnkt-ground-cache.json`; edit the script, never the JSON):
  the airport with its expansion finished. `checkGroundMap` finds no problems.
- `src/core/ground/`: the taxiway graph, routes, holds and stands. `src/render/groundmap.ts`, `groundscene.ts`,
  `planform.ts`: the drawing. `src/ui/GroundMapPage.tsx`, `groundInfo.ts`, `groundRoute.ts`: the page.
- Stand sizes S, M, L, XL (`standSize`). Aircraft shapes for all 16 types, at true size.
- **Point button** (`src/dev/pointAt.ts`, development only): the owner clicks a spot, types a comment and pastes the note.
  Its "m along from 02, m across" are the x and y used in the build script.

## Next (steps 6 and 7: aircraft that move)

6. One arrival taxiing to a stand on a typed route; then several (spacing, giving way, head-on stops, a tow-back to clear one).
7. Departures: pushback, taxi to a runway hold, handoff to an automatic Tower.

What the code does today that this has to deal with (line numbers as of commit 7800c64, so search if they moved):

- `sim.ts:166` counts nearly every taxiing aircraft as occupying the runway.
- `sim.ts:278` starts tower-mode arrivals at 3000 ft, below Kathmandu's 4320 ft runway.
- Arrivals are deleted once vacated; departures are created at the hold.
- "point" normalises to "decimal", and "hold position" parses as `cancelTakeoff`.
- Handoff to Tower is refused for departures (`commands/apply.ts:95-99`).
- The tower scenery's `Movement`/`giveWay` is decoration only. Don't port it: write movement in the core, deterministic.

Planned shape: a clearance is one command, `taxi {to, via[], holdShort?}`. Aircraft reserve blocks ahead, follow the one in
front, and F gets a direction lock. A runway hold stays a stop until cleared. Never present the game's own rules as real
Kathmandu procedures.

## Open questions for the owner

- Push `ground-mode` to the public fork? One of the outside agents may only see public code.
- Colour the aircraft by airline, or keep them all yellow?
