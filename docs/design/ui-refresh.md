# New radar screen, menu, themes and font

From the UI audit of 2026-12-27. Built in four parts, each its own commit, in this order. Wide screens (over 900 px) only: do not change the rules inside the `max-width` media queries, a separate branch builds the phone layout. Prefer new component files over growing `overlays.tsx` and `panels.tsx`. No new dependencies. Reuse the existing CSS variables and `.btn`, `.chip`, `.dialog` classes. Text at least 12.5 px in everything added. Never colour alone: always a word as well. Realistic display: unchanged.

## Part A: the radar shows who needs an answer

1. **Session** (`src/game/session.ts`): `waitingSince(callsign): number | null`, the sim time of the first unanswered check-in or request from an aircraft on the player's frequency. Set when that call is logged, cleared when the player sends it an understood transmission or it leaves the frequency. A repeated call does not restart it.
2. **Strips** (radar `Strips` in `panels.tsx`, and the tower desk in `TowerDesk.tsx`): the grey word "calling" becomes an amber badge `ANSWER` with the wait after it once it is over 30 s (`ANSWER 1:20`), and the strip gets a 4 px amber left edge. An aircraft with a request it has not had an answer to gets the same badge. A selected strip keeps its blue background and still shows the badge.
3. **Priority aircraft** (`ac.priority`): red 2 px border and a dark red background on the strip. While not yet answered it is first in the arrival list and shows `!` instead of its number; once answered it goes back to its normal place (dragged order or ETA). Its first call in the radio log gets a red left edge and dark red background.
4. **Banner** at the top centre of the Modern radar and Modern tower view while a priority aircraft waits: `▲ PAN PAN  JFA5585  medical emergency, asks for priority` or `▲ MINIMUM FUEL  …`, with a button "Show" that selects the aircraft. `role="alert"`. It goes away when the aircraft is answered. Two at once: the longest waiting, plus "+1 more".
5. **Top bar on one row** from 1280 px wide: same treatment as `.topbar-tower` for the approach role (smaller gaps, hide the frequency text when narrow). Wind and QNH stay in the top bar; remove their two chips from `.scope-tools`.
6. **Nothing covers aircraft**: the colour key is hidden behind a "Key" toggle button in `.scope-tools`, closed at first, state kept in settings (`showKey`, default false). On wide screens the radar lesson card moves out of the radar to the top of the left column, above the strips; at 900 px or less it stays where it is now. In a lesson the command box placeholder is the current step's `say` phrase when it has one.
7. The Confidence meter shows only while voice is recording or transcribing, or right after a spoken transmission; never for typing.

Tests: `waitingSince` (check-in, repeat, answered, request, handed off), arrival order with a priority aircraft before and after the answer (pull the ordering into a pure function), banner choice (pure function), all in headless Vitest.

## Part B: command buttons on the radar

A dock below the radar canvas, inside the centre column, Modern display and approach role only, in Beginner and Professional. It has a fixed height, so the radar never jumps when the selection changes. It replaces the floating help card on the radar (the tower keeps its help card).

- Nothing selected: one line, "Click an aircraft or a strip to give it an instruction."
- Selected and on the player's frequency: first line callsign, type and wake, level, speed, and what it is doing (heading, direct, hold, established). In Beginner also the advice sentence from `approachAdvice`, with its suggested phrases as buttons that send at once.
- Second line, buttons: `Identified` (primary while it has not been answered; for a priority aircraft it also acknowledges, `{type:'acknowledge'}`), `Heading`, `Level`, `Speed`, `Direct to`, `Clear ILS` (named by `approachName`, arrivals only), `Hold`, `Hand off` (to Tower for arrivals, Radar for departures, named from the airport's frequencies). `Identified` and `Hand off` send at once.
- `Heading`, `Level`, `Speed`, `Direct to` and `Hold` open a small row in the dock in place of the buttons: Heading has −30 −10 −5 value +5 +10 +30 and Left / Right / Shortest; Level and Speed have one button per sensible value for that aircraft (levels up to `topLevel(AIRPORT)`, below the transition level as altitudes with QNH); Direct to and Hold list the airport's fixes, those on its route first. Choosing a value adds it to a draft. `Clear ILS` adds to the draft too, so "heading 210, cleared ILS" is one transmission.
- The draft is shown as the exact ICAO phrase (`canonicalTransmission`) with `Send` and `Clear`. Changing the selection clears it.
- Selected but not on the player's frequency: say who it is with, no buttons.
- **Sending** goes through `session.transmit(text, 'button')`, the same parser and command layer as typing: same readback, readback errors, radio blocking. Add `'button'` as a source: it behaves like `'typed'`, but does not count in `stats.transmissions`, `phraseSum` or `rules`, because the player did not form the phrase. The log marks these entries with a small "by button". Check all uses of `phraseologyPct` still work when there were no spoken or typed transmissions.
- Everything reachable with Tab and usable with Enter. Space stays push-to-talk. Escape closes an open row first, then clears the draft, then deselects.

Tests: a pure module (`src/ui/commandDock.ts`) for the buttons offered for an aircraft's state, the level and speed choices, and building the draft; every phrase it can build parses back to the same commands with no issues, for EHAM, EGLL and VNKT; `'button'` transmissions act but do not change phraseology statistics.

## Part C: the menu

Same dialog, up to 1080 px wide. On 1440 × 900 the first view (without an opened list) fits without scrolling. From the top:

1. Name and sound button as now. Two boxes side by side: **Continue** (next unfinished lesson for the chosen airport and position, else free play, with the primary button; first focus goes here) and **Voice**: off → "Set up voice" which turns voice on, with the download size said plainly; loading → progress; ready → "Voice is ready. Hold Space to talk."; error → the message and "Try again".
2. **Airport**: three cards from `AIRPORTS` (name, and what it offers: "Radar and 3D tower", "Radar", "Radar and ground"). Choosing another keeps today's behaviour (save, reload) and restores the chosen position after the reload if that airport has it.
3. **Position**: Radar, Tower, Ground cards. One not offered here is shown dimmed with where it is ("At Kathmandu"), and choosing it switches to that airport and position.
4. **How to play**, for that position: Lessons (n of m done), Free play, Professional (number of scenarios), and for radar the Readback drill. Lessons and Professional open their list of cards below, same card content as now (time, best score, ✓). Free play and the drill start at once. For Ground: Beginner, Professional, its five lessons, and "Look around the map"; these start the ground game directly, without passing through the map page.
5. Learn the radio, Settings, About and credits as now.

The lesson texts that say "Hold Space and speak" must fit the voice state: when voice is off, say to press Enter and type.

Replace `menuTabs` with a pure `src/ui/menuModel.ts` (positions per airport, ways to play per position, the Continue target) and move the tests in `tests/menu.test.ts` and `tests/groundmap.test.ts` over to it: they must check at least what they check today. Old saved progress and best scores keep working.

## Part C2: Kathmandu Ground, drawing a route

The owner got stuck here on 2026-12-27: a route via H and P to U was drawn, but nothing said that a holding point was still missing, which one to use, or that U would be refused. Small, built between parts C and D.

1. **Map label** of a departure on its stand: `DEP AT72 at D2`, not `DEP AT72 → D2`. The arrow stays for where an aircraft is going.
2. **While a route is drawn**, the line beside the buttons always says the next step in one sentence, and how the route stands:
   - departure, no holding point yet: "Next: click a holding point (red line)." In Beginner it continues "For runway 02, use L.", taken from the game's own advice, not written into the text
   - arrival, no stand yet: "Next: click stand D2." (its assigned stand)
   - complete: "Ready: press Send, or Enter."
   - no open way: the reason, and "Undo the last taxiway or pick another."
3. **Send** without a goal is not just grey: beside it stands what is missing.
4. **On the map**, the possible goals stand out while no goal is picked: a ring on the holding points this aircraft can use (Beginner: a stronger one on the advised hold, with the word "use this"). The drawn line ends in an open circle until a goal is picked, a filled one after.
5. **A holding point the pilot would refuse** (not enough runway) is dimmed in Beginner, and picking it says why at once ("U: not enough runway for an AT72. Use L."), with Send disabled. Use the check the simulation uses, as an exported function, so the two can't disagree. In Professional the pilot refuses on the radio, as now.
6. In Beginner a button "Use the usual route" fills in the advised route, which can still be changed.

It must work by touch on a phone too. Tests: the next-step text for each state (pure function), the refusal check agrees with the simulation for every hold and aircraft type, the label text.

## Part D: themes and a normal reading font

Asked for by the owner on 2026-12-27. Built last, over the finished radar and menu. To make it easy, parts A to C use only the CSS variables for colours and `var(--mono)` for data text, never a new fixed colour or font.

1. **Font**: Inter (`@fontsource-variable/inter`, SIL OFL 1.1) replaces both Atkinson fonts everywhere except the Realistic display: menu, radar with its data blocks, tower, Kathmandu Ground and its map labels, Learn, debriefs. No monospaced text and no slashed or dotted zeros outside Realistic. Numbers that sit in columns or change live use `font-variant-numeric: tabular-nums`; on a canvas, keep numbers from jittering by drawing each field at a fixed position. Data blocks must stay aligned and not overlap more than before (their widths are measured, not counted in characters). The Realistic display imitates a real radar screen and keeps its monospaced font. This replaces the typography line in `CLAUDE.md` §9: update it, `DECISIONS.md`, the credits in the menu and `THIRD_PARTY.md` (Atkinson Mono stays only for Realistic; remove Atkinson Next).
2. **Themes**, chosen in Settings under Game and from a small button in the menu header, applied at once without a reload and saved (`theme` in settings):
   - `midnight` Midnight: today's dark blue, the default
   - `graphite` Graphite: neutral dark grey, no blue tint
   - `daylight` Daylight: light, cool white
   - `sand` Sand: light, warm paper tone
   - `contrast` High contrast: black, white text, strong borders, text at least 7:1
   - `auto` Match my device: Midnight or Daylight, following `prefers-color-scheme` live
   Each choice shows a small swatch with its name, as radio buttons.
3. **How**: one `src/ui/themes.ts` holds every palette as data, for the CSS variables and for the canvases. `data-theme` on `<html>` sets the CSS; `color-scheme` is set so native controls and scrollbars match; the theme is applied before the first paint. The Modern radar, headings overlay, debrief replay, tower ground radar, Kathmandu map and its traffic read their colours from the active palette instead of constants. Cached map layers are redrawn when the theme changes. Replace the fixed colours in the CSS with variables. The 3D window itself does not change (its labels and buttons keep a dark translucent backing); the desk and panels around it do. Realistic ignores themes.
4. **Meaning stays the same in every theme**: blue selected, green established, amber needs an answer or conflict, red emergency or loss, with darker versions on light backgrounds.

Tests: a contrast test over every palette, for each text and background pair the screens use (4.5:1, High contrast 7:1; 3:1 for lines and symbols that carry meaning), on the CSS and canvas palettes; every palette has every key; old saved settings without `theme` load as Midnight; no fixed colours left in the Modern canvases or in the CSS outside the palettes, the Realistic display and the 3D view.

## Done means

`npm run lint`, typecheck and all tests pass with none skipped or removed; no console errors; axe finds nothing new. `PROGRESS.md` and `DECISIONS.md` updated.
