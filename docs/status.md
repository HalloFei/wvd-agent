# Status — WVD World v1

Where the plan stands. The plan file is the specification of the work, not the record of it: this file
is the record, updated at each milestone, and `docs/plans/2026-10-24-wvd-world-v1.md` stays the
authority on *what* each task requires.

Last updated 2026-11-13, on `feat/simple-chest-module` (the fixed opener slot, Tasks 1–2).

## Task table

| # | Task | State | Commit(s) |
| --- | --- | --- | --- |
| 1 | Extension skeleton that loads | done, reviewed clean | `55541d0`, `15bdeb1` |
| 2 | Engine child — capture, foreground guard | done, reviewed clean, validated on the live game | `fcc51d2`, `3649cdd`, `87b69e5`, `68a4886`, `5571ea9` |
| 3 | Frame ring buffer | done, approved | `7bff768` |
| 4 | Map perception | done, approved | `6627242` |
| 5 | Automove command chain | done, approved | `b59275d` |
| 6 | Chest opener and QTE parser | done, approved | `b6a24df` |
| 7 | Route policy | done, reviewed clean | `41f2c56`, `a3f0c28`, `deb11b2` |
| 8 | Session lifecycle and escalation | done | `9392cc2`, `c4960f4` |
| 9 | Replay harness | done, approved | `1c9529e`, `e126d0c` |
| 10 | The loop and the composition root | done, final fix wave reviewed clean | `b7ad52b`, `2cff58c`, `61b341b` |
| 11 | Recognise the 3D view | done, reviewed clean | `2be0357`, `6df13ff` |

862 tests across 65 files, `pnpm typecheck` clean (both gate runs are below).

## What runs

- The package mounts in Coopanion (verified through the host's own loader, `worldId: wvd`, api 6).
- The engine child captures the real game while **occluded** (the 30 fps / 2.5 ms round trip was the
  JPEG-era measurement) and publishes raw BGRA into a shared channel; the World copies the newest slot
  (~2 ms) and encodes nothing per frame. The encoder is off the hot path entirely — see "the encoder
  leaves the loop" below.
- Screen recognition: the dungeon map (floor token, `X/Y`, chests, hazards, stairs), the 3D walking
  view, and the chest QTE bar (199 of 250 recorded frames parsed, the other 51 refused correctly).
  A frame that is on screen but namable by nothing is reported at a low confidence and **escalates**;
  only a uniform or black frame stops the session.
- One command at a time: the loop opens the map, walks to a chest or the exit, waits for arrival by
  scene stillness, and does not re-press keys while a walk is in flight.
- Escalation to Coo: a `wvd.stuck` event with a JPEG, one question open at a time, a 90 s wait, a late
  answer named as expired, and an hourly budget that stops the session.
- Stopping: engine failure, dead child, stop hotkey, stall, spent budget — each ends the session with a
  reason and exactly one `wvd.stopped`. A held key cannot outlive the process: the hold ceiling and the
  teardown grace are declared side by side in `src/contracts.ts`.

## Farm tasks as data (2026-10-24, after v1)

`tasks/ffxi-4f.json` now declares a location's entry script, the floor to verify and the exit
script; `src/tasks/` parses, runs and decorates it. Contracts §10 has the declarations, and
`Intent.run-script` is the policy's only new word. The World runs `enter` before the first tick,
`exit` when the policy says leave, and re-enters for `cfg.cycles` cycles.

Measured live the same day, and binding for the next attempt:

- **`MapState.titleKey`** (R27a): the FFXI floors print a Chinese title where the Latin slots
  expect `B1F`; `readMap` refused the whole map. The 32-hex fingerprint makes it readable —
  `000000007f3ffe007f7efe00220ba600` on `第四区-城内2F深处-`, stable across four frames.
- **The FFXI map's icons are not the B1F icons.** On `第四区` the map parses (title, player,
  `X:11 Y:23`) but yields **zero icons**; `L` (移动至宝箱) is inert on both FFXI floors. The route
  policy therefore sees "no chests" and would leave, so a task session cannot farm there yet.
- **`第三区-城内2F-` now parses, with three chests.** Its readout band carries the panel's
  scrollbar and the frame has single-digit coordinates; R28 (chrome columns), R28a (one or two
  digits), R28b (the scrollbar's glow on the last glyph) and R28c (a colon touching its label) are
  the four fixes, plus one extracted glyph for `5`. Fixtures:
  `testdata/nav-2026-10-24-ffxi4f/{third-floor,third-floor-glow}.jpg`.
- **The map is translucent over the 3D view**, so a lit background raises the lattice residual to
  ~5.8 and R29 raises its ceiling to 6.5. The same glow moves the title fingerprint by 2 of 128
  bits, so the floor gate compares with a tolerance (R27b).
- **The harken menu is the zone teleporter**: `第一区` / `第二区` / `第三区` / `第四区` (the zones
  that are not current), `归还` (town), `什么也不做`; it opens on *arrival* at the sparkle, not on
  `F`. `层数` switches which zone's map is drawn.
- **The harken is the white sparkle** (wvd's `harken.png` matches it), and the altar's `移动` menu
  (`第一区` / `第二区` / `第三区` / `归还` / `什么也不做`) is its teleporter. Standing on the
  sparkle does not open it; arriving by 自动移动 does.
- **The stairs were not triggered.** 自动移动 walks to the tile under the map's arch and stops; a
  forward key press and the map's `G` (移动至目的地) do nothing there. How the party climbs on the
  PC build is open.

## Round 3 — the chest path, measured

- **The farm path exists without `L`.** Pointer mode plus a click on a walkable tile shows
  `自动移动`; the party walks there and, standing next to a chest, the game offers `打开` /
  `什么也不做` (`testdata/chest/2026-10-24-opener/prompt-ffxi.jpg`). `L` (移动至宝箱) stays inert on
  these floors, so the loop needs the pointer command.
- **The 由谁打开? panel on FFXI is the same panel** (`panel-ffxi.jpg`); the opener parser reads it
  through jpeg-js. Through GDI+ — the decoder the live World uses — a numeral's right edge lands one
  pixel over and the whole panel was refused. R30 walks the numeral's edges (0–6 left, 0–2 right)
  before refusing, which fixes the fixture panel and leaves one live card (爱丽丝, `90`) unreadable:
  its warm heart fringe fuses with the digits into a single 17-px run. `parseOpener` still refuses
  the whole panel when any heart is unreadable, so the live chest is not openable yet.
- The chest prompt screen (`打开` / `什么也不做`) is **not** in `ScreenId`; the perceiver reports
  `unknown` for it, so the loop cannot yet act on it.

### What the perceivers make of the FFXI screens (measured 2026-10-24)

| Frame | Composite verdict |
| --- | --- |
| 由谁打开? panel (`panel-ffxi.jpg`) | `chest-open` 1.00 — the chest module's own screen |
| dungeon map, third floor | `dungeonmap` (after R27a–R29) with three chests |
| combat (`combat.jpg`, auto + 倍速 on) | **unknown 0.20** — no recogniser names a battle |
| chest prompt 打开 (`prompt-ffxi.jpg`) | **unknown 0.20** — not in `ScreenId` |
| 3D view walking | `dungeon` (HUD) |

So two of the five screens a farm cycle needs are unnamed on these floors: **combat** and the
**chest prompt**. The loop classifies an unknown screen at positive confidence as an escalation, so
a session on this floor would escalate the moment a battle starts — which it did, twice, during
this survey.

## Round 4 — the walk to a tile (2026-10-24)

- **`L` is inert on the FFXI floors**, including 第三区 whose map reads three chests. It is not the
  focus problem §3d of the guide settled: the key reaches the game and the map stays put, so no
  route that presses `L` can move the party on the floor this World farms.
- **Pointer mode is the movement command**: `R` (切换指针模式), a click on a walkable black tile, and
  a click on the `自动移动` element that click raises. Measured 2026-10-24: the element sits
  **79–84 px above the tile** (three instances), and clicking it closes the map and walks the party.
- **`MapState.origin`** (contracts §3) publishes the chevron's screen point, and `tileOnScreen`
  (`src/perception/map.ts`) is the grid→screen transform the icon reader already used, inverted.
  The route still speaks grid cells; the loop converts once, in `#execute`, and the canvas is never
  re-derived.
- **`automoveToTile`** replaces `automoveToChest` in `src/actions/automove.ts`: `R`, the tile, the
  element. The element is *assumed* at the measured rise, not detected — a tile that is not walkable
  raises nothing, the confirming tap lands on the map and is ignored, and the walk simply does not
  start. The in-flight rules already treat that as "changed nothing" and do not retry until the farm
  advances. A detector is the upgrade if that ever costs a session.
- The route policy is unchanged: it already named the nearest chest's cell, which is now the tile a
  walk is aimed at rather than an advisory value nothing read.
- **A QTE sample decodes in a fifth of a full frame.** Measured on `frame-3.jpg` with GDI+ — the
  decoder the World uses — the fixture's 1920×1080 JPEG takes **27.5 ms** (median of 3) and the same
  still cropped to `qteWindow` (631×699, 21.3 % of the pixels) and re-encoded at the engine's q75
  takes **5.0 ms** (minimum of 5): **1/5.5**, inside the design's 1/4 bound with margin
  (`tests/qte-band.test.ts`). Add the parser's measured 0.8 ms band-and-button read (chest spec §8a)
  and the 2.5 ms capture round trip, and a sample lands in **≈ 8 ms**; three of them (~25 ms) fit
  inside one 33 ms bar pass — the "three-in-one-pass" the design was after. The same claim holds at
  scale: all **199** parsed frames of the 250-frame recording were cropped to `qteWindow` and
  re-parsed, and every one agreed with the full frame's `QteState` (**199 band frames, 0
  mismatches**, `tests/replay.test.ts`).
- **The 60 fps experiment is still unmeasured.** None of the above says a faster game helps: the
  sub-loop was limited by the decode, and at 30 fps a sample now costs a fifth of a frame, so 60 fps
  stays an experiment to run against the 33 ms cadence, not a decision. `qteMinWindowMs` stays
  **150 ms** until #18 has measured the planned-instant → `SendInput` distribution.
- **The planning model is checked against the recording** — design acceptance 5, delivered by
  `planCheck` in `scripts/replay.ts`: each of the recording's `chest-qte` observations, at its own
  timestamp, feeds the last three readings through `qteVelocity` and `planTap`, and every returned
  plan is judged against what the recording actually shows. Plans are therefore produced from
  recorded marker motion; each target must lie inside a zone `measurements.json` recorded; none may
  cross the planner's own reversal points (656.5 / 1261.5, not the 694 / 1224 zone edges); and the
  marker position a plan predicts at the reading nearest its press instant,
  `x0 + v·(next.atMs − reading.atMs)`, must agree with that reading within **12 px**. The
  prediction is evaluated at the reading's own time, not at the press instant: that reading can sit
  up to one frame (33.3 ms, 20.4 px of travel at 610 px/s) from the instant, and predicting at the
  instant spends the allowance on the lookup's own offset. At the reading's own time the residual
  measures only the velocity estimate's error; over the **38** compared plans it is **0.05 px min,
  2.09 px median, 5.98 px p90, 8.25 px max** (the worst is ~3 % velocity error over a 452 ms plan),
  so 12 px leaves ~45 % headroom while staying under the ~27 px a 10 % speed error leaves on a
  450 ms plan. The recording yields **51 plans, 38 press positions, 0 violations**: 44 plans have a
  reading within one frame of their press instant, but six of them (frames 15, 30, 45, 60, 75 and 90;
  press delays 8–16 ms) name an instant after their own reading, so the nearest reading *is* that
  reading — predicting its position from itself is a tautology (residual 0), and at those delays a
  10 % speed error moves the marker 0.5–1 px, so they cannot discriminate it and are counted as
  unchecked, not as passing. The other seven name instants after the recording's own press (~3.3 s),
  when the operator has braked the marker to rest, so there is no straight line the recording can
  compare them with. Triples that straddle a bounce refuse legitimately, so `tests/replay.test.ts`
  pins ≥ 25 plans, 38 press positions and 0 violations rather than the plan count alone. **The
  press-position check is what catches a wrong sign or a wrong speed**: a sign error moves the
  prediction by `2·v·d`, hundreds of px on the long plans, and a 10 % speed error by ~27 px on a
  450 ms plan, both outside the 12 px tolerance. The zone and reversal branches cannot fire on this
  recording — `planTap` already refuses those targets — so `tests/replay-plan.test.ts` proves they
  fire with synthetic inputs instead of implying coverage from the recording.

## Round 5 — the floor-transition markers (2026-10-24)

The map now names its own crossing markers. Which of them cross is the operator's account: **the
harken and the entries/exits cross; the orchid ring only moves the party within a floor.**

- **`harken`** (哈肯, the white 4-point sparkle) is read on every floor — B1F (20,21), 第三区 (6,24),
  第四区 (10,23). The game draws it at two sizes (16 px, 12 px) and one scale cannot carry it: at
  16 px it scores 0.84 on the hole glyph and 0.78 on a B1F background cell that outranks that floor's
  own sparkle. Matching both scales behind an ink gate gives 0.72 / 1.00 / 0.72 against a 0.63 best
  impostor — and it is what finally reads 第四区 and the glow frames, which parsed as *zero icons*.
- **`teleport`** — the orchid ring. Five on 第四区, matched as a colour rule (R≈148 G≈50 B≈188) with
  no false pixel on any other committed frame. It is an intra-floor marker: no route may cross on it.
- **`hole`** — the white down-arrow over an oval, two on 第三区 at NCC 1.00 / 0.98 vs 0.65 elsewhere.
  **`stairs`** is unchanged (B1F only); no direction is published, because no fixture carries the
  mirrored `stair_down` orientation.

Identification and initiation meet at one cell: `tileOnScreen` maps the published cell to the screen
point `automoveToTile` clicks, pinned by a test against 第四区's ring (12,18) → (925,446) and its
measured centre (923.5,449). Navigation design §6 is the record; which entry/exit a floor crosses at
is left to the live pairing the p0 FFXI session owes.
## World-map entry (2026-10-24)

Implemented on `feat/worldmap-entry` (`8be41cb`, `713568e`, `87def23`, `b8b1a91`, `75fb3e1`);
460 tests, typecheck clean. The design is
[`2026-10-24-worldmap-entry-design.md`](specs/2026-10-24-worldmap-entry-design.md); the plan is
[`2026-10-24-worldmap-entry.md`](plans/2026-10-24-worldmap-entry.md).

- **Drag** is in the engine protocol and the gesture rules (contracts §4/§5): press, linear moves,
  release, 500 ms ceiling, inside the teardown grace.
- **The legacy location art matches the PC UI at 0.675.** Scaled by the matcher: world-map icon 0.975
  @0.66, panel chevron 0.955 @0.68, 诺森霍洛村 0.955 @0.66, 北穿幽冥城 0.989 @0.68. The icon scores
  0.475 with the party panel up, and a clipped 北穿幽冥城 0.555 — both refused. `wvd/AGENTS.md`'s
  "useless against 1920×1080" is false as written.
- **`TownPerceiver`** names the five town fixtures and the panel-down capture; 16 ms on the live
  frame. **`WorldMapPerceiver`** uses the black letterbox pillars (0.0 / 1.5 mean luma against
  ≥20.5 on every other committed screen).
- **`openWorldMap` / `travelTo`**: icon at its hit point (the template centre is 17 px off) → node;
  then three zoom-outs, eight 400-px drags and two zoom-ins; a score below 0.80 is not a node, and the
  action never falls back to a coordinate. A stale capture is retried three times.
- **`travel`** is a task step; `tasks/ffxi-4f.json` now starts `expect town` → `travel ffxi-gcn`
  and gates on the measured 第三区 key.

Live run 2026-10-24 23:33, from the town to the floor:

- **`focus` works**: a lone Alt tap + `SetForegroundWindow` brought the game foreground (the
  technique Coopanion's computer use uses); the session now does it at start.
- **The world-map entry works**: the town named at 0.95, the parchment icon matched at 0.98 and
  opened the map at its hit point (1177,1012 — the template centre, 1194,1024, does nothing);
  北穿幽冥城 matched; Dungeon Select's row at (1082,535) loaded 第三区; the dungeon map's key
  `0c0280000deff8000d7ffc0008c37000` matches the task's key within the 8-bit tolerance. **The floor
  gate passes.** The live minimap centre is (1787,96).
- **The 3D view is named by its minimap.** The operator's rule — a minimap in the top-right corner
  means the dungeon — is now the Hud's fallback: the saturated yellow player arrow measures **35 px**
  in both 3D views and **0** on every other committed screen. The live view named `dungeon` 0.8; the
  minimap tap at (1787,96) opened the map; the floor key matched again. The replay tally moves with
  it: **48 unknown + 3 dungeon** (was 51 unknown) — see the screen table below.
- A stale capture during the first travel is now retried three times; the action also zooms in (E)
  after the drags, per 诺村/北穿.
- **The Dungeon Select row is matched by its label**, not clicked at a coordinate: the catalog's
  `ffxi-zone1/2/3` entries are `dungeon-select` destinations, and `travel` to one taps the row its
  template matches (第三区 0.781 at scale 0.70, centre (1098,534)). `ffxi-4f.json` uses
  `travel ffxi-zone3`; a frame without the row is `location-not-found` and taps nothing.

The rest town is 诺森霍洛村 (`vnh`), chosen by the operator.

## Screen classification (2026-10-25)

Every screen now has a **standing** on every frame: the frame's cheap facts (`facts.ts` — the
minimap's arrow, the centred title band's ink, the two battle-button windows) either support the
screen or rule it out, and a recogniser cannot win a screen the frame rules out
(`CompositePerceiver.classify` returns the standings with its answer, and the live CLI prints them).

- **The zeros are the measured part**, over 1920×1080 frames: a battle carries 0–1 px of title ink
  and 0 arrow px; every map 759–1 824 title px; the 3D view 35 arrow px and no title; the town,
  Dungeon Select, the opener panel and the chest QTE 865–5 251 title px.
- **What it changed.** The B1F map `nav-1024-0213/popup.jpg` fills both battle windows (0.0355 /
  0.0212) and was fought on whenever the map parser refused the frame; its title band now rules
  `combat` out before the windows are read. The chest recording's light burst (frames 124–127,
  title 6 400–7 075 px) was named `dungeon` by the arrow alone and is now `unknown` at 0.8: the
  frame is drawn, the screen is not the walking view.
- **What it does not do.** The standings are ordinal, not calibrated — the labelled corpus is about
  twenty screens — and the recognisers are still tried in an order, because scoring every
  recogniser on every frame would not fit the 50 ms half-tick. The table decides what is impossible;
  the order only decides what to materialise first.

## The lattice gate is a support count (2026-10-25)

The live 第三区 capture the farm owed was refused as `unknown` while the party stood at the harken:
`X: 7 Y: 24` on screen and every gate but one readable. The gate was G6's residual ceiling — 7.86 px
against R29's 6.5 — and the residual was not measuring the lattice. The harken's light column is
white and unsaturated, so it counts as map ink and lights long runs of the row profile (52, 4 and 20
rows where the committed glow capture has one 82-row band); `lineCentres` centres each run, so that
band contributed three off-grid points instead of one, and a least-squares fit followed them.

G6's quality test is now **support**: how many of the frame's own line centres lie within 2 px of the
fitted 36-px grid, on the X axis only. Measured over every committed 1920×1080 frame: maps 9–19 (B1F
15, popup 19, 第四区 12, 第三区 10, its glow capture 9, the live capture 9); non-maps at most 3 (the
town HUDs 0–2, Dungeon Select 2, the rest fewer than eight detected lines). The floor is 6. The Y
axis is still fitted for its phase — the icon rows and the chevron's cell — but it cannot carry a
quality test on these floors: the glow crosses its rows, and its support reads 1–2 there.

The fit itself is unchanged (it still minimises the residual: the phase is geometry, not quality), so
no accepted frame moved — `third-floor.jpg` still reads 13,23 at chevron (959.5, 264.7), the B1F and
第四区 fixtures are unchanged, and no refused frame became a map. The live capture is committed as
`testdata/nav-2026-10-25-ffxi4f/third-floor-harken.jpg` and pinned in `tests/map.test.ts`; the
composite names it `dungeonmap` 0.8, reading the party at 7,24 with the harken at 6,24 and the two
holes at 1,17 / 20,8 — the clean capture's own cells. 482 tests, typecheck clean.

## Focus is a retry, not one check (2026-10-25)

The 2026-10-24 run put the cause of the chest QTE's failed Space presses outside the QTE. The World
that pressed them started at 20:31, the game was launched at 20:37, and the one focus attempt at
20:31 could not find a window. The log then names the cost: the 20:40 `open-map` was refused
`not-foreground`, and keys only worked after the World restart at 21:51 (`open-map` at 22:03 / 22:05
/ 22:28, and the 22:04:55 Space press that answered the bar). The sixteen 21:30 presses were the
pre-restart engine instance, not the QTE and not the key.

`focusGame` now gives the focus a buffer instead of believing one immediate check: four attempts
200 ms apart, and 200 ms after the window takes the foreground before the first input ([win32.ts](../src/engine/win32.ts)).
The child also looks again 120 ms after a refused `SetForegroundWindow` before reporting it
([child.mjs](../src/engine/child.mjs)). An input whose foreground check fails now asks for the focus
and only then refuses — so the first command after the operator launches the game can heal a session
the World started before it.

`tests/engine.test.ts` pins the retry, the settle and the no-input-on-refusal. 484 tests, typecheck
clean. The live half is the operator's: one Space press on an unpressed bar in a fresh session.

## Round 6 — the 4F stair and the way back (2026-10-31, live)

The operator's decision: farm **第四区** by taking the 第三区 stair up and back down; the QTE planner
defaults to **no brake term** (`worlds.wvd.qteBrakeEnabled = false`) until a probe says otherwise.

Measured live with the game open (1920×1080):

- **The stair up works.** On the 3F map (player 7,24, origin 744.7,230), `R` then tap **(960,158)**
  selects the door; the 自动移动 element is at **(960,236)** (not the usual 81 px above the tile).
  Confirming it walks the party to 第四区 and lands at a chest prompt.
- **The live 4F key is `000000007f3ffe007ffeff00220bb600`** (fixture `…7efe…`; 2-4 bits apart,
  inside the 8-bit gate). The 4F map shows the two chest icons and a harken, but `readMap` returns
  only six teleports — the chest/harken detectors miss them at this scroll. Pinned as a p0 board card.
- **The stair down works.** On the 4F map, `F` (移动至出口) walks the party to 第三区. On the 3F map,
  `F` walks to the harken altar; its menu opens on arrival.
- **The harken menu's 归还 is at (960,714), not (955,822).** It returns to **Dungeon Select**, not the
  rest town. The p0 card's coordinate is wrong for this menu.
- **The way home.** The Dungeon Select `打开世界地图` row matches the legacy `openworldmap` control at
  0.946 @ 0.68 (template centre (1028,650), hit (1100,666)); `src/actions/worldmap.ts` now has that
  branch. But `travel vnh` from the world map opened there still misses 诺森霍洛村 after 3 zoom-outs,
  44 serpentine drags and 2 zoom-ins; the town-to-map path is not yet proven. Pinned as a p1 board card.

## Round 7 — the entry hands the party to the loop (2026-11-01)

The 2026-10-31 entry could not satisfy its own 4F gate: `expectFloor` only matches while the map is
open (`src/tasks/steps.ts`), and the stair's `自动移动` lands the party in the 3-D view — the live
frames for that leg also show the 打开 prompt and a battle. A blind script cannot wait out a
game-driven walk, fight, or dismiss a farm prompt, and the map is opened by the loop after it. So the
gate moved to where the floor is read:

- `createTaskPolicy` checks **every** `dungeonmap` read against `task.floor.titleKey` (8-bit
  tolerance) and returns a `stop` intent naming both keys before the route can move from that map.
- The World's `#handOffEntry` seeds the existing in-flight arrival bookkeeping with the walk the
  entry's last step started (`walking: true`), so the loop's first command waits for stillness
  exactly as it does after its own `move`; the entry is progress, so the stall clock restarts there.
- `tasks/ffxi-4f.json` no longer ends with the 4F `expectFloor`; the entry ends where the stair walk
  begins. No contract changed (`Intent.stop.reason` was already a string; the task schema is
  unchanged).

Tests: the decorator's mismatch/tolerance cases and the loop's hold-until-arrival case
(`tests/task-run.test.ts`, `tests/world.test.ts`); the committed task file still parses
(`tests/task-schema.test.ts`). 103 targeted tests, typecheck clean. Live session: pending — start in
诺森霍洛村 with `worlds.wvd.taskFile = tasks/ffxi-4f.json`, `cycles = 3`.

## The world map, stored (2026-11-01)

The world map is now a stored artefact with measured geometry, and travel uses it before the
template spiral. Everything below was measured on the live 1920x1080 window.

**The engine bug behind "panning does not work".** The guide's §4.1 open item was real, and its
cause was ours: `moveToClient` moved the pointer with `SetCursorPos`, which relocates the cursor
without producing a pointer-motion event, so a drag built from it never panned — 20+ such drags
moved nothing. A drag that injects `MOUSEEVENTF_MOVE` (absolute, virtual-desktop normalised) moves
the map. `src/engine/win32-native.mjs` now injects the move; the measured pan gain is **2.05**
(100 px drag, label-anchored) to **2.48** (a run whose first drag had 2.48), so the navigator treats
it as nominal and corrects closed-loop. 53 engine tests, typecheck clean.

**Geometry, measured.**

- The map is drawn in a **960x1080 strip** at x=480; black pillars either side, the 放大/缩小 legend on
  the right pillar, −/+/关闭 inside the strip's bottom band.
- Zoom is discrete: **max zoom-out .. 3 steps .. max zoom-in**, measured **≈1.34x** content per step
  (max-out → 2 steps = 1.79x, max-out → 1 step = 1.30x, both by NCC on terrain).
- At max zoom-out the whole map is **1360x1496** atlas pixels: it pans ~400 px horizontally and
  ~416 px vertically. The vertical span was missed on the first pass because the capture's drag
  out-of-bounds clamp (a negative client y) silently refused every southward drag; the corrected
  capture reads the map's own clamp in both axes. Tiles are placed by the label offsets they report
  (five anchors agreeing to within 6 px), not by assuming the pan distance.
- **Labels scale with the zoom** (about 2.4x at max zoom-in), unlike the earlier note in
  `locations.ts`; at max zoom-out they are the size the templates were cropped at.
- At max zoom-out the game **culls colliding labels** — 北穿幽冥城 is culled — while every icon is
  still drawn, at **~0.45** of the legacy art's size (ffxi-gcn matched the atlas at 0.986, city-royal
  0.957, vnh 0.893).
- Clicking a **labelled** node's icon at max zoom-out travels (王都卢库纳里亚 validated live: the tap
  left the map at `town` 0.95). Clicking **北穿幽冥城's** icon at max zoom-out does nothing — the node
  needs the zoom level at which its label is drawn; that is the remaining work (pinned on the board).

**What is stored.**

- `testdata/worldmap/2026-11-01/overview.jpg` — the stitched max-zoom-out atlas, 1469x1080, from five
  pan positions whose offsets were measured by label displacement (0, -468, -209, -23, +41), plus the
  ladder frames (`max-out.jpg`, `level-in-1.jpg`, `max-in.jpg`, …) as the zoom fixture.
- `src/perception/worldmap-labels.ts` — generated by `scripts/extract-worldmap-labels.mjs`: seven
  label banners cropped from the atlas, in grayscale, with their atlas rectangles.
- `src/perception/worldmap-atlas.ts` — the geometry (map size, strip, zoom ladder, icon scale, the
  label rise, the safe tap area, the pan gain), the **site table** with eight nodes and their atlas
  coordinates and relative positions, and the pure geometry a navigator needs (offset from one
  matched label, screen point of any site, the safe-area test, the pan drag).
- `src/actions/worldmap.ts` — `travelViaAtlas`: open the map, press Q until the clamp (the clamp is
  the zoom state), match one label banner for the view offset, pan the target into the safe area
  (closed-loop, re-measured each pass), **confirm the node's own icon template at the projected
  point**, then tap. `travelTo` tries it first when `env.atlas` is set (the World's task travel and
  the live CLI set it); the template spiral remains the fallback.

Live validation of the pieces: the atlas located the live view exactly (vnh 0.975 at offset 510,0;
ancient-shrine 0.978; guard-fortress 0.972; red-sand-bastion 0.968), the navigator panned
510 → 210 → 55 → 0 to bring 北穿 into the safe area, and its icon confirmation first failed only
because the pointer sat on the icon — the pointer is now parked on the inert black pillar before each
measurement. 23 world-map action tests + dungeon-select tests, typecheck clean.

## The orientation — resuming from any screen (2026-11-02)

**The gap that made a farm session brittle:** the task file's `entry` was a blind script whose first
step was `expect town`. A stop or a crash that left the party inside the dungeon refused the next
session at step 0 (`expect-timeout: screen stayed dungeon`), and recovery was the operator's manual
`G` → `F` → `归还` → `travel vnh`. There were state *checks* but no state *machine*.

**The seam:** the task now declares where the farm is instead of how to drive there —
`goal: { site, zone?, climb? }` — and the World orients toward it one command per tick from
whatever screen the session started on. `src/policy/orient.ts` is the decision table: the map read
says `arrived` (on the farm floor), `climb` (on the measured stair floor) or `stop` (any floor with
no measured way off); `dungeon` opens the map; `dungeon-select` travels to the zone; town and world
map travel to the site; a chest, a bar, the loot card or a battle **yields to the farm route** so
nothing the party is doing is abandoned.

The measured stair-up (第三区, `R` then the door at **960,158** and the 自动移动 element at
**960,236**) moved from the entry script into the task file as `goal.climb`, gated on its own floor
key; the runner runs it as `runScript('climb')`. Any other floor is a stop before those taps.

**The loop the operator asked for:** after the exit script, the next cycle re-orients instead of
running an entry — farm, leave, come back, from wherever the exit left the party. Retries are bounded
(one travel, one climb) and each failure stops the session with its reason.

`tasks/ffxi-4f.json` is now a goal task (no entry, the climb inline, the exit unchanged). 607 tests
(`tests/orient.test.ts`, the schema's goal cases, the runner's climb gate, nine world cases) and
`tsc --noEmit` clean. Design: `docs/specs/2026-11-02-orient-goal-design.md`.

**Live, 2026-11-02 (two runs, both started with the party inside the dungeon):**

1. From a leftover loot banner (00:29): the World dismissed it, opened the map through the
   escalation fallback, read the farm floor and said "on the farm floor; the farm takes over" — the
   first time a session started inside the dungeon and reached the farm without a manual step. It
   then exited (the map showed no chest) and the exit script refused on one `stale-frame` capture;
   that probe now retries.
2. From the open 4F map (00:37): `on the farm floor` within the first second, and `chestsLeft: 1`.
   The farm's own walk then missed — the chest cell converted to a tap on the panel's top border and
   the party never moved, so the loop escalated at 30 s and stopped at 120 s with a clear reason.

Two board items carry what the runs found: `t-mvm2kfvh-d9kc0s` (the 自動移動 element — the tap 81 px
above a chest near the panel's top edge lands on the title bar, and a tile that raises no element is
indistinguishable from one that does; fixture `testdata/nav-2026-11-02-4f-top-edge/`) and
`t-mvy23qe2-nszsfl` (the G-menu view is `unknown`, costing the full 90 s escalation).

**The same-floor key measurement that the gate needed:** the live 4F map, re-opened from the menu,
read `600004007f3ffe007ffefe0002032200` against the task's `000000007f3ffe007ffeff00220bb600` —
9 bits, outside R27b's 8; the two collab floors read 30 and 31 bits apart the same day, so the
tolerance is 16 now. Without that, the orientation would have refused the floor it was standing on.

## Unreachable chests are skipped (2026-11-02)

The operator's rule, after the live walk missed on 第四区: a chest whose walk never starts — the tap
raises no 自動移動 element and the party does not move — has no path to it, so the farm skips it and
loots another; when none is left it takes its next stage (the exit script leaves the dungeon and
returns to the rest town), and the next cycle tries the chest again.

`RouteState.unreachable` (contracts §6) carries the cells so the route stays pure: it never aims at
one again, and answers `exit` when a floor's chests are all on the list. `world.ts` records the cell
when a `move` is given up (`#gaveUp`) instead of marking the command failed — which is what used to
wedge the farm: one miss, and the loop refused to move until the farm advanced, and it never did.

612 tests (`tests/route.test.ts` skip cases, `tests/world.test.ts` the skip-then-next-chest sequence,
and the earlier "sends one command" test now ends at the exit instead of at silence), tsc clean.
## The 自動移動 element is found, not assumed (2026-11-02)

The walk tapped a fixed 81 px above the clicked cell. On 第四区 that was wrong twice over: a tile near
the panel's top edge put the tap on the title bar, and a cell the game has no path to raises no
element at all. Both looked the same to the loop — the command "changed nothing" — which is what
stalled every live run tonight.

Measured with a new burst probe (`scripts/automove-burst.ts`: one process, tap, then six frames at
~120 ms, which the per-command CLI could never do): tapping the cell north of the party at (1248,766)
raised the pill over (1182,672)-(1322,706), its glyph 36 px left and 78 px above the tap at
(1212,690), and clicking the glyph walked the party. Tapping the chest cell at (924,154) raised
**nothing**.

`perception/automove.ts` matches that glyph — 28x28, generated from the frame by
`scripts/extract-automove-template.ts`, scoring 1.0 with the pill and at most 0.28 without, floor 0.7 —
in a band around the clicked tile. `automoveToTile` taps the element where the game drew it (the 81 px
rise stays as the fallback for a caller with no frame source) and returns a typed failure when none
appears. The World turns that failure into the same skip the 2026-11-02 rule uses, so an unreachable
chest costs one tick instead of a stalled session. 615 tests, tsc clean.

**Live, same night.** The World skipped the chest at 12,19 twice —
`the chest at 12,19 cannot be walked to (the tile raised no 自動移動 element); skipping it this cycle`
— and went to the exit. The harken's 归还 needed a **second tap** (the first only focused the row),
so `tasks/ffxi-4f.json` now taps it, waits 800 ms and taps again; after that the party reached
Dungeon Select and `travel vnh` returned it to the rest town.

Two perception gaps met on the way and are pinned separately: the G-menu 3-D view is `unknown`
(`t-mvy23qe2-nszsfl`) and the rest town's arrival dialogue is named `loot` (`t-mvy4482...`).
## The cycle pipeline, and the first live chest (2026-11-02)

The operator set the cycle's priorities: **1. healed before and after a battle, 2. claim every chest
available, 3. skip the ones that are not, 4. return to town and rest at the end of each cycle.** The
order was already the tick's (in-flight -> heal -> route) and the route's, so it is pinned rather than
rewritten: a world test proves the heal preempts the route's next command, and the chest-policy design
records the four steps and where each is enforced. One rule was added to serve 2 and 3 together: a
refused walk is **retried once** on the settled map, and only a second refusal marks the cell
unreachable — the first refusal is often the map's own fade, and a chest that is available must not be
dropped for it.

**Live, 02:35 — the first run to claim a chest end to end:**

```
18:35:45 open-map -> climbing (attempt 1)                    <- the goal form's climb, from 第三区
18:35:56 climb script finished (7 steps, 11036 ms)
18:36:02 on the farm floor; the farm takes over
18:36:03 move took effect: the party is moving on the map   <- the element detector's walk
18:36:10 move arrived: the screen is chest-prompt
18:36:11 opening the chest with #4 (陷阱解除 114) at the bottom-left card
18:36:14 chest QTE pressed: v=564 delayMs=77 target=1111     <- the first live QTE press
18:36:18 collected the loot card
18:36:24 unknown -> escalate
```

Fixed on the way (committed): the exit script's map-close settle, the harken's second 归还 tap,
`selectDungeon` waiting for its row's effect (it was tapped three times in a row), and the load window
that ended on the old screen still showing.

**What stopped this one:** the frame after the loot — the encounter intro (camera on the opened chest,
enemy names and an HP bar, no HUD, a ✕ at the bottom right) is named by nothing, so the loop escalated
after 5 s and paused for its 90 s question. Pinned as `t-mvy4p2vz-...`; the party stands at that chest.
## The battle opener's name read (2026-11-02)

The opener filter (contracts §11) was complete except for the name: `BattleMemberReader` answered
`null`, so every battle fell through to auto. The operator supplied the party's names — six members,
in the panel's own card order — and the read is now realised off the battle party panel:

- The command phase draws six member cards; **the turn card is tinted gold across its face** (mean
  `min(r,g) - b` of 53.7 and 33.9 on the two recorded command phases, against ≤ 3.5 on the others).
- `src/perception/party.ts` reads that card and answers the roster name (艾莉赛, 本杰明, 拉纳维尔,
  DragonSlayer, 爱丽丝, 薇薇安娜DEX6); `main.ts` hands it to the World as the `BattleMemberReader`.
- The ACTIVE band's glyph was measured and rejected: the band draws the name at a different size from
  the panel, and normalised cross-correlation against all six panel templates scored 0.25–0.37 for
  every candidate — no discrimination at all.
- Guards: the battle HUD's own evidence first (`battleHudUp`, the same facts `CombatPerceiver` uses),
  then the gold floor 20 and a 2.5× lead over the runner-up. Anything else is `null` — a miss, no
  slot tap. The design record is `docs/specs/2026-11-02-battle-member-read-design.md`.
- 635 tests, tsc clean.

**Live, 22:14 — the first cast.** A farm cycle reached the floor, claimed the chest, and a battle
followed the loot. The reader named the member and the filter cast:

```
22:14:48 open-map was overtaken: the screen is now combat
22:14:49 cast 爱丽丝's 右上 opener at party-front
```

The heal resolved (爱丽丝's MP 161 -> 152 = the skill's 9 MP cost; 拉纳维尔 256 -> 497 HP), and the
next command phase drew DragonSlayer's card gold — the member after Alice in the speed order, and
not on the list.

**Revised 2026-11-03 — the operator's call.** Alice's opener is now the **bottom-left slot**: 拉巴迪奥
斯的秘术, whose 攻击范围 is 全体, aimed at an **enemy** — any enemy tap resolves the whole group.
`BATTLE_OPENERS` is `{ name: '爱丽丝', slot: '左下', target: 'enemy' }`. The party-target form
(`PARTY_FRONT_AT`) stays in the contract for a skill that covers one row; no configured member uses it
today. This does not settle `t-mvzds4ku-efhjkd`: the live cast's *target tap* selected nothing, and the
enemy side is a new point that needs the same measurement.

## A title is characters: the 3-D view with its menu legend is `dungeon` again (2026-11-03)

The operator asked why the frame with the menu legend
(`testdata/screens/2026-11-03-gmenu/gmenu-3d-view.jpg`) is not `dungeon` although the minimap is
drawn — and set the rule: **a title bar needs a title, characters and words; with nothing there it is
not a title bar, so it is the dungeon. Whenever a minimap, it is the dungeon.**

The measured cause: the band's 5 119 bright pixels were the room's glowing wall, not text. The raw ink
count treated any bright pixel as a title, ruled `dungeon` out, and left the frame unnamed — the same
bright-frame case the map parser met on 2026-11-01.

`titleBarInk` now counts **text ink**: a bright pixel within 2 px of a pixel below luma 90 — a stroke
carrying its own dark gap. Calibrated over the 1 080p corpus (`map.ts` carries the table): real titles
1 159–1 854 px, the world map 306, the chest QTE and opener panels 31–56 (above the floor, so their
corner gold still rules the 3-D view out), **the menu frame 0**, the rest town 0, battles 0–1. Floor
20. The menu frame now reads **`dungeon` 0.96** and no recogniser changed.

`dungeonLike` and the map press before the question stay: a 3-D-like frame that no recogniser names (a
genuinely new overlay) is still recovered by asking the game's own map, and only a frame still unnamed
afterwards is the unnamed policy's business.

**The cast exposed two things.**

1. **The auto press is now a fallback** (operator rule, same evening). The loop presses 倍速 + 自動
   again while the battle is still on screen — paced at 1.5 s and capped by
   `autoBattleEnableAttempts` (contracts §8.5, the key the config declared and the loop had never
   used), re-armed when the battle leaves (`#track`). A press swallowed while a skill resolves no
   longer leaves the fight to the stall clock. Four world tests pin the retry, the cap, the re-arm and
   the once-per-battle cast; 639 tests, tsc clean.
2. **The cast did not reach its target** (pinned `t-mvzds4ku-efhjkd`). Four minutes after the two
   taps the panel still showed the skill's *preview* (MP 161 > 152, target rows up) and the heal only
   landed later, on the game's idle timeout — so the slot tap opens the panel and the target tap at
   (787,939) selects nothing. Candidate causes: the 700 ms settle, or the panel layout's row geometry
   (with the panel up the party grid moves up ~84 px). One live battle with the cast measured decides
   it; that is the operator's call to start.
## Readers, and the harken's floor menu (2026-11-03)

The operator's rule: *a reader is a primitive module — similar readers can all inherit a basic reader
class, similar attributes.* `perception/reader.ts` is that base: `FrameReader<T>` (a region of a frame
in, `{ value, confidence }` or null out, never a throw), the region/scaling helpers, and
`StripLibraryReader` — a fixed band whose label is matched against a **measured library** (labels are
learned patches, not decoded text). The design record, with the survey of the readers that already
exist (findTemplate, parseMap, the per-screen measures) and how each becomes a subclass, is
`2026-11-03-readers-design.md`.

The first new consumer is the harken's floor menu (`perception/harken.ts`, fixture
`testdata/screens/2026-11-03-harken-menu/harken-2f.jpg`): rows found by their text lines in the centre
band, each label matched against `harken-library.ts` (第一区-城外-, 第二区-城内1F-, 第四区-城内2F深处-,
归还). **The list is not fixed** — a harken offers a floor only once that floor's harken is reconstructed,
so a new harken may draw nothing but 归还 — and the reader says `null` for a label it has never measured.
The World taps the row the climb names (`goal.climb.destination`); when the menu does not offer it, it
taps 归还 and the stair icon is the way up. Because a script owns the loop while it runs, the climb also
gets a step of its own — `{ "op": "harken", "destination": "第四区-城内2F深处-" }` polls for the menu and
taps the named row (or 归还) — so the climb is now `expectFloor → F → wait → harken → wait → expect
dungeon`, with no measured tile anywhere.

## The character page is a screen now, and the loop closes it (2026-11-03)

The one-key heal opens a party member's page; twice tonight (03:18, 03:39) the close tap was swallowed
and the page — named by nothing — held the loop: a 90 s question, then a stall. The frame is saved as
`testdata/screens/2026-11-03-character-page/page-1920.jpg` and its **X 关闭 tile** (61×67 at (683,983))
is the evidence: template-matched in the bottom band it scores **1.000** on the page and **at most 0.357**
on every other 1920×1080 frame recorded (battle command phases, the 3-D view with its menu legend, a
dungeon map, the town, the opener panel, the revive QTE). `character-page` is a `ScreenId` now, with a
perceiver of its own.

The World *finishes* the page: one tap on the close per tick (capped at three, warned once), and the
next frame proves it left. The close was measured live: one tap at (699,1012) drops the page and the
frame answers `dungeon` 0.88; a second tap at the same point on the 3-D view opens *another* member's
page, so the close is never doubled blindly. The heal waits `HEAL_CLOSE_SETTLE_MS = 1.5 s` after 恢复
before its close — the 03:18 failure was that window.

661 tests, tsc clean.

## The battle order: speed → opener → auto → finish (2026-11-03)

The operator's rule: *1. check multi speed on, 2. team member open skill cast if set, 3. auto battle
on, 4. finish combat.* Both battle buttons are **toggles**, so the order needs their state, not just
presses. The `combat` observation now carries `speedOn`/`autoOn` (contracts §2): a toggle that is on is
drawn gold, one that is off white/grey — measured over the same 60×60 windows the facts count, warm
**39.5–56.4** when on against **1.0–2.3** when off (`alice-command-phase.jpg`: both off;
`command-phase.jpg`: 倍速 on, 自動 off).

The World's fight branch follows the order literally:

1. `倍速` — pressed only when the frame says it is off; then return, and the next frame says whether it
   took.
2. **The opener** — read and cast (the 3 s read window still applies, and 自動 waits while the read is
   owed: auto would take the command phase the cast needs).
3. `自動` — again only when the frame says it is off.
4. **Finish** — both on and the opener decided: nothing is pressed; the mode holds until the battle
   ends and `#track` re-arms the counts for the next one.

Both presses are paced by `AUTO_PRESS_RETRY_MS` against `#togglePressAtMs` and capped by
`autoBattleEnableAttempts`, with one warning when a cap is spent. The commands split into
`battleSpeed`/`battleAuto` (`enableBattleAuto` stays for one-off scripts and measurements).

658 tests, tsc clean.

## The battle's operations are a sequence (2026-11-04)

The operator's rule: *a battle is turn-based, not real time, so one decision can be made slowly. Do
the operations in order but not at the same time: wait for a stable frame, and pace them in units of
1 s, at least 700 ms. The timings are configurable from the start.*

The cause is measured in the code, not the live game: the pacing primitive keys its stability on the
**screen**, and inside a battle that key is `combat` for the whole fight — so "two stable frames" is
satisfied ~200 ms after the battle appears, while the party panel is still drawing (live 02:07: the
first combat frame read no gold card). And the World stamped the pace with the frame an operation
*started* on, so the opener's two taps and the 自動 press after them could be ~100 ms apart, inside
the skill's resolution.

`src/policy/battle-sequence.ts` now owns the battle's operations: settle → 倍速 → 自動 off (when
the cast is owed) → opener slot → opener confirm → 自動 → hold. One tap per tick, in that order, the
next step no sooner than `battleStepMs` after the previous tap returned. Three keys are the field knobs (contracts §8.5): `battleStepMs`
(1000, minimum 700 — the pacing primitive's floor), `battleSettleMs` (1000) and
`battleOpenerTimeoutMs` (10000, which replaces the old `OPENER_READ_WINDOW_MS` constant and the fixed
3 s window). The turn card is **confirmed** across frames, not read once: the same ACTIVE member on
two consecutive frames is the state (`BATTLE_STABLE_READS = 2`), and the loop keeps checking every
frame until the timeout rather than giving up after a short window. The sequence is created on the battle
**mode**'s first frame and dropped when the mode leaves, so an unnamed frame inside a battle can no
longer re-arm it (and a cast can no longer be sent twice).

**自動 is disengaged for the cast, in the first battle only (operator rule, later on 2026-11-04).**
*When starting a new farm task, at the first cycle when entering a battle, turn off auto battle if on,
then use the opener skill once, then turn on auto battle* — and, refined the same evening, *only the
first battle in the first cycle; in the following battles and cycles, only keep auto battle on.* So
the World hands the sequence its opener list for exactly that battle (`#cyclesDone === 0 &&
#battlesEntered === 0`, once per session); that battle, entered with 自動 on, is disengaged — 自動
off, the opener cast once, 自動 back on — because an auto battle draws no command phase. Every later
battle gets an empty list: the sequence only keeps 自動 on (presses it when the frame says it is off),
never casts and never reads a turn card. If 自動 will not come off within `autoBattleEnableAttempts`
tries the cast is given up and the battle plays itself.

`tests/battle-sequence.test.ts` pins the order, the one-per-pace rule, the pace measured from the
tap's return, the unreadable-panel wait, the not-listed fallthrough, the disengage sequence, the
no-toggle-evidence wait, the refused-tap rule and the attempt cap. `tests/world.test.ts` pins the
02:07 replay, the settle window, the fallback and the re-arm. The full suite is green (the change is a
timing seam, so it was run before and after, AGENTS.md §5).

**OWED:** the live battle — one session with the window untouched, the log's presses `battleStepMs`
apart and the battle reaching 自動 without a stall. Not run: it spends the operator's machine.

## The opener's 确认 is measured (2026-11-05)

The 2026-11-05 run cast the opener for the first time with the sequence in place
(`16:42:23 cast 爱丽丝's 左下 opener at enemy`), and then stalled on the **skill detail panel**: the
slot tap opened 拉巴迪奥斯的秘术 (取消 / 确定, MP 128 ▸ 103), the panel stayed up, the battle's HUD was
behind it and the loop read the frame as unknown. The enemy-side tap does not resolve this panel — the
operator's 2026-11-03 correction was right and the `confirm` point had never been configured.

Measured live on the stuck panel (`.tmp/panel-stuck.jpg`, 1920×1080): 取消 spans x 781–946 and 确定
x 971–1135 at y 975–1035; **确定 = (1053,1005)**. Pressing it resolved the panel and spent the skill's
25 MP (爱丽丝 128 → 103). `BATTLE_OPENERS` now carries `confirm: PANEL_CONFIRM_AT`, and the cast's
second tap is that button. `tests/battle-opener.test.ts` keeps the enemy-side form for an opener with
no confirm point.

**Superseded 2026-11-07** (the section *The skill panel's 確定 is located on the frame*): that constant
is gone from the contract. The panel is not drawn at one place — the same panel sat at y 975–1035 on
this frame and y 976–1037 on the 2026-11-07 one — so the button is located on the frame and the press
goes to the located centre.

## Stages are ticks, and a death is Coo's decision (2026-11-05)

The 2026-11-05 runs exposed two things the loop could not do. First, a task **stage** blocked the
World: `task.runScript('exit')` ran all 15 exit steps in one tick (48.7 s), so a battle that started
mid-exit was never dispatched — the script's `expect` timed out and the session ended
(`exit script stopped at step 1 (expect-timeout: screen stayed combat)`). Second, the death scene was
named but nothing acted on it.

Now `src/tasks/steps.ts`'s `advanceSteps` runs **one operation per tick** with a `StepCursor`
(next step, wait clock, expect deadline). The World hands it the frame it just observed:
`runScript(name, observation)`. A screen the loop owns — `combat`, any `chest-*`, `drop-item-claim`,
`main-character-dead` (`WORLD_SCREENS`) — yields `{ ok:false, reason:'interrupted' }` with the cursor
untouched; the next tick dispatches the plug-in by screen (the battle sequence, the chest pipeline),
and the stage resumes once its own screen is back. `enter` and `climb` still run blocking (they are
called outside the dispatch). A completed stage is `complete: true`; a per-tick partial is
`complete: false`; neither ends the session.

The death is escalated, not automated: `main-character-dead` → one `wvd.stuck` question to Coo with
the frame (the fallback is a **wait** — a death cutscene is not a screen to press into), and Coo
decides whether to close the game and the PC. `#deathEscalated` makes it one question per death.

`tests/task-run.test.ts` pins one-operation-per-tick, the yield-and-resume, and the wait clock;
`tests/world.test.ts` pins the interrupted stage's survival and the death question.

## The QTE press uses the measured carry, with a 95 % band (2026-11-05)

The chest path feeds its own measurements back into the plan (operator rule 2026-11-05). Each press
yields an input leg (the round trip, split by the child's `inputMs`) and, on a settled park, the
bar's carry time (`(restX − tapX)/v − delayActual − L`). The World keeps both for the bar on screen
and passes them to the next `timeQte`/`planTap`; `qteLatencyMs` and the brake model become the prior
for a bar nobody has measured yet. The plan now also returns a **stop band**: `Δ = |v|·ΔL + Δcarry +
T·Δv` (Δv = 5.8 % of v, ΔL = 15 ms, Δcarry = 20 px — chosen bounds, documented), and a plan is only
returned when that band lies inside a zone to **95 %** (`minOverlap`). A band that does not fit is
no press, not a gamble.

The measured evidence: carries 0.042 s at 457 px/s and 0.089 s at 558 px/s (both hits) on 2026-11-05,
0.044/0.069 s on the 2026-10-31 recordings, and 0.26–0.31 s on the 12:14 stuck bar (224 presses, all
misses) — a 7× spread that the fixed 0.1017 s model cannot cover. The input leg is stable at 62–76 ms.

`tests/qte.test.ts` pins the carry aim and the band refusal; `tests/qte-loop.test.ts` pins the plan
using a measured carry; `tests/world.test.ts` pins the feedback into the next call.

**OWED:** the first press of a bar still uses the config prior (no carry measured yet) — the
bootstrap; a bar whose prior band cannot fit the zone will not be pressed until it is measured, which
is the open policy question.

## The chest QTE measures its own timing (2026-11-05)

The chest path now measures the three terms the band model needs, on the run that produces them — no
new capture and no new request (operator rule 2026-11-05):

- `delayActualMs = pressAtMs − reading.atMs` — the delay actually waited, on the frame's own clock;
- `L ≈ ackAtMs − pressAtMs` — the press's round trip (IPC + the child's `inputMs` + the reply): an
  upper bound of the input leg, at most one game frame short of the registration;
- `tau = (restX − tapX)/v − delayActual − L` — the bar's carry, from a **settled** park only.

Two clock reads around the existing press are the whole cost; the child's `inputMs` splits the round
trip and the park is the rest read the loop already took. The QTE log line carries all three, and
`WVD_RECORD_QTE=1` writes them as JSONL (`.tmp/record/qte-<stamp>/qte.jsonl`: reading, plan, press,
rest, outcome) through `src/actions/qte-record.ts` — the sink is wired in `main.ts`, so the chest path
itself owns no file I/O.

What the five measured presses say: the carry is real on both days — 42.1 px at 953 px/s and 31.4 px
at 458 px/s on the 2026-10-31 recordings, 129.5 / 144 / 137.5 px at 439.5 / 550.8 / 449.5 px/s on
2026-11-05 — so the current no-brake plan is systematically short. Its coefficient is not a constant
(tau 0.044–0.306 s, 7×), so it must be measured per bar, which this change makes possible.

`tests/qte-loop.test.ts` pins the timing fields, the carry algebra and the refusal on an unsettled bar;
`tests/qte-record.test.ts` pins the sink.

**OWED:** the 95 % band gate (`stop ± Δ`, press only when the band overlaps the zone by ≥ 95 %),
which waits on recorded bars — the model is accepted, the data is now collected.

## The main character's death is a named screen (2026-11-05)

The 2026-11-04 run stalled at 16:06:57 on a frame the loop could not name — the camera fallen onto the
character's own gauntlets, no HUD — and the operator identified it as the **main character's death**
(traps, a chest's trap, or a battle). It is `main-character-dead` now (contracts §2), named by the
game's own treatment: the scene is rendered in **greyscale**. Measured on the live frame
(`testdata/screens/2026-11-05-main-character-death/death.jpeg`, a 1280×720 escalation snapshot): mean
saturation **0.000**, saturated pixels **0.00 %**, against 0.058–0.148 and 5.8–33.4 % on every other
recorded screen (battle command phase, revive QTE, dungeon map, chest prompt, character page). Black
transitions are excluded by luma (< 20). The rule is a fraction, not a rectangle, so it holds at 1280
and 1920.

The name is all there is (operator: *just name it*): the route **waits** on it and the game's own
revive changes the screen — no revive module, no recovery policy. `tests/death.test.ts` pins the
positive and the negatives.

## A party member's death is the revive QTE, and a stop is a stop (2026-11-05)

The second death the operator named (*a party member died during battle — like revive screen*) was
still an unnamed frame inside the battle **mode**: `testdata/battle-2026-11-02/revive-qte.jpg` at
`unknown` 0.80. It is `revive-qte` now (contracts §2), named by two facts of its own UI — the modal
close X in the bottom-right window (0.065 at 1920, 0.080 at 1280; 0.000 on every other recorded
screen) and the pale-violet revive ring in the centre band (3.4 % against at most 0.73 % elsewhere).
The recogniser runs **last** in the chain, so a chest, a list or the dungeon that a bigger recogniser
already named never reaches it; `tests/revive-qte.test.ts` pins the positive at both widths and ten
negatives.

The World's question was still a question, though: `main-character-dead` asked Coo and waited, and
nobody answers an unattended run. `worlds.wvd.stopOnDeath` (default false) now ends the session on
either death — the main character's scene or a member's revive QTE — with the frame pushed as
evidence. `scripts/world-run.ts` sets it for farm runs, writes `.tmp/runs/<stamp>/report.json`
(task, cycles, stop reason, final status, every pushed frame) and exits `0` only when the World
reports `task-complete`, `2` on any stop condition, `1` when the session never started. Its own
bounds are env-configured: `WVD_CYCLES`, `WVD_WALL_MS`, `WVD_SESSION_MINUTES`,
`WVD_STALL_SECONDS`, `WVD_ESCALATE_TIMEOUT_MS`, `WVD_REPORT_DIR`. The stop conditions an unattended
run must leave a record of — a death, a stall, a lost process — are exactly the three ways that exit
code becomes 2.

## The inn is a rest plug-in (2026-11-06)

The 2026-11-06 run ended stuck on the rest town's inn: the exit's town arrival escalated on a named
town frame, the question's map fallback opened the 旅店 dialog, and no recogniser could name it — the
loop asked about it every ~4 s until the run was killed. The dialog is a screen now (`inn`, contracts
§2), and the rest is a module of its own: `perception/inn.ts` reads the rows, `policy/inn.ts` chooses
one, `actions/inn.ts` taps it — the composition root binds the module's one command.

The operator's rule is the evidence: **the room options identify the inn** — a dialog offering rooms
(or 住宿, the row that leads to them) is the inn whatever the room types are. The rows are the game's
fixed UI, so they are measured positions rather than a text scan (the labels' dark outlines split a
scan into fragments on the live frame); each row's label is matched against
`perception/inn-library.ts`, generated by `scripts/extract-inn-labels.ts` from the two recordings
(`testdata/screens/2026-11-06-inn/`: the room list at 1280, the service menu at 1920). Two known rows
are the floor, so a stray match never turns a screen into the inn.

The choice is the operator's order: `worlds.wvd.innRoom` (default 标准房) when the inn offers it,
标准房 when it does not, the first room the dialog offers when neither is there (the "other room
types" case), 住宿 from the service menu, and 返回 / 离开 out of a list with no usable room. One tap
per pace; the rest scene and the healing are the game's, and the town it leaves the party in is the
orientation's business. Live check 2026-11-06: the probe answers `inn` at 1.00 on the service menu.

`tests/inn.test.ts` pins both recordings, the choice order and the negatives; `tests/world.test.ts`
pins the one tap the World sends.

### The claim tap is the reward, never a control (2026-11-06)

The operator's rule, as they put it: *in the chest claim scene a tap anywhere on the screen claims the
item and moves to the next item or scene; only the bottom controls — AUTO and the others — cannot
resolve the claim.* The banner's tap was (1203,1040), a point in the bottom strip: the 2026-11-01
note read it as "the continue arrow", but it was empty screen at the bottom — one layout away from
the AUTO control the operator has since named. It is now **(960, 880)**: the caption's own line
(`获得了…！！`), measured on two live frames the same night — the caption's ink band sits at y 871–888
at 1920×1080, and at y 581–591 in the 1280-wide escalation snapshot (586 → 879 at the client scale).

The card's collect stays the reward rectangle's centre, (960, 510), and the rule is the same for both
halves of `drop-item-claim`: the reward area claims, the bottom controls do not.

### The message box, and the inn's visit state (2026-11-06)

The 01:53 live run rested (住宿 → 标准房 → 确定) and the game answered **背包已补充完毕。** — a centred
panel with a caption and a yellow continue mark. No recogniser named it: the loop escalated on it
every ~4 s, and when the chest's loot recogniser happened to claim it, it was dismissed as a loot card
by accident (that accident is why earlier runs looked like they handled it). It is `message` now: the
panel's border runs, the caption's ink and the yellow arrow (0.0031–0.0040 of its band, 0.0000 on every
other recorded screen) name it, and the World advances it one tap per pace.

The same run exposed the inn's missing **visit state**: after the rest the innkeeper's menu reappeared
and the module rested again, five times in 25 s. The room tap (or its confirmation) is now the visit's
commitment; after it the dialogs are backed out of (返回 / 離開 / 取消) instead of re-entered, and the
state resets once the party is back on the town's own screen.

**The confirmation is not one of the dialogs that follow (live 2026-11-06 02:03).** The room tap
committed the rest, the 确定 / 取消 confirmation came up, and the rested branch backed out of it with
**取消** — the module left all three dialogs cleanly and the party never slept. The confirmation belongs
to the rest the visit already committed, so the policy answers it even when the visit has rested; only
the dialogs after it (the room list, the service menu) are left.

`tests/message.test.ts` pins both sizes and ten negatives; `tests/inn.test.ts` the rested order;
`tests/world.test.ts` the box's one tap and the inn's leave-after-rest behaviour.

## The QTE model, calibrated on the press corpus (2026-11-06)

The chest path's priors were the last unmeasured part of the timing model. The corpus — 257 presses
across the recorded runs (17 rerolls, 246 refusals, 22 settled parks, 8 presses carrying the child's
own `inputMs`) — gives the numbers the plan needs:

- **the input leg**: 61–76 ms, median 63.5 → `qteLatencyMs` **64** (was 75).
- **the carry is real**: the ten normal parks implied 0.04–0.10 s of slide past the press (two more
  implied −0.07…−0.05), so a plan without it schedules the press too late and parks past the target.
  The prior slide is **0.05 s** (`qtePriorCarryTauS`, the corpus median; the 2026-10-24 stop's
  0.1017 s was an outlier against it). **There is no brake switch and no deceleration constant any
  more** (2026-11-06): the plan's one slide term is a measured time — the bar's own park once it has
  one, else the prior — so the model the World runs is `qteLatencyMs` + `qtePriorCarryTauS` + the
  stop band, and nothing else.
- **the window floor is gone**: the hard `qteMinWindowMs` 150 ms test was a second opinion beside the
  stop band and blocked the fast bars (the 2026-11-06 run rerolled 113–150 ms passes five times and
  lost the chest). The band's 95 % overlap is the one "can this pass succeed" test; a pass the band
  refuses for a whole sub-loop is `no-reachable-zone`, and the World cancels the bar (a free cancel)
  up to `maxRerolls` to try another opener, then leaves it to the stall clock.
- **the band**: before a bar has a park its carry is uncertain by ±0.08 s → `QTE_CARRY_SPREAD_PX`
  **45** (was 20); after the park the bar's own slide is stable (±0.02 s on the stuck bar) →
  `QTE_MEASURED_CARRY_SPREAD_PX` **12**; the input leg's own spread is **12 ms** (was 15).

The 2026-10-31 bar that would not resolve (224 presses in 4.5 min, every press a refusal) is bounded
now: one bar may consume `QTE_MAX_TRIES_PER_BAR` = 6 sub-loops, after which the loop stops pressing it
and the stall clock owns the stop.

`tests/qte.test.ts` pins the prior's slide (0.05 s, 30.5 px at 610 px/s), `tests/world.test.ts` the
spread the World hands the timing call (45 px before a park, 12 px after) and the spin guard. The
corpus is the `.tmp` logs and `qte.jsonl` files (not committed); the fit is a one-off extraction over
them, and the numbers above are its output.

## The walk is aimed where the map draws the marker, at tap time (2026-11-06)

The 02:05 cycle left two chests behind and the operator asked why. The map showed three chests on
第四区-城内2F深处-, the farm opened one, then called the other two **unreachable** twice each and left:
`the chest at 21,4 cannot be walked to (the tile raised no 自動移動 element); skipping it this cycle`.

**The probe was not the fault.** Live, same map, same order the World uses (read the map, press `R`,
tap the cell), the pill was found at 0.87-0.91 in the first frame 120-150 ms after the tap, for both
chests: `21,4` at tap (1248,694) -> pill (1212,618), `19,5` at tap (1176,770) -> pill (1141,695). The
template, its two bands and its 0.7 floor are healthy.

**The aim was the fault.** `tileOnScreen` bakes the chevron `origin` of *the frame the decision came
from* into the tap point, and the map's canvas is not fixed: two reads of the same party cell
(`X:21 Y:1`) put the chevron at y 802 and y 914 — **112 px, 3.1 cells** apart — and the chest glyphs
moved with it. A tap aimed from the 802 pose lands three cells north on the 914 pose, on a wall, and
the game answers a wall with no element at all. Reproduced: three taps aimed from the stale pose
(both chest cells and the walkable cell north of the party) raised nothing; the same cells aimed from
a fresh frame raised pills every time. The retry could never save it: it re-tapped the *same* point.

The fix is the seam, not the timing. The World now hands `automoveToTile` the **grid cell** and no
point; the composition root binds `AutoMoveAim.locate`, which captures a frame *now*, reads the map
and returns the marker's point from it; the one retry re-locates instead of re-tapping. Two answers
are now kept apart that used to be one: a walk that raised **no element** is a cell with no path
(`timeout`, skipped as before), and a walk that could not be **aimed** — the map unreadable, or no
frame at all — is `unavailable`, which the World logs and re-tries, never skips: live 2026-11-06 also
logged four `capture timeout: stale-frame` failures in that same window, and "nothing was looked at"
must not become "no path". The orientation's 楼梯-门 command carries its cell for the same reason.

`tests/automove.test.ts` pins the re-located retry, the unaimable refusal and the no-frame answer;
`tests/world.test.ts` pins that an unaimed walk skips nothing; `tests/orient.test.ts` the cell.

## A cycle ends asleep at the inn (2026-11-06)

The operator's rule: **the full cycle ends with the rest at the inn.** The 02:36 and 02:40 cycles
both ended standing in the rest town — the exit script's last step is `expect town` and nothing
after it — so the farm had never slept on its own. The inn module was not the gap: the live dialog
is read at confidence 1.00 (rows 住宿/对话/离开 at 1114,488 · 578 · 641), the room list and the
confirmation likewise. The gap was the **entry**: the party has to be taken to the inn.

Measured live 2026-11-06 02:47-02:52 on the rest town's view, which is a row of facility icons
(旅店 (916,488), 酒馆 (712,635), 交易商 (1034,498), 道具店 (1195,574), 偏僻的打铁铺 (1143,415),
寺院 (806,399)): **one tap on 旅店 opens the dialog**, and the whole visit — 住宿 → 标准房 → 确定 →
13 s of frames nothing names → the `背包已补充完毕。` box → the menu → 离开 — takes **23 s**. The
guide (live control, §4.1) records the points and the shape.

So the task file grew a `rest` block (`{"at": [916, 488], "timeoutMs": 90000}`, contracts §10)
and the World grows a **gate**: when the exit script finishes, the World taps `rest.at`, the inn
plug-in rests the party, and the cycle counts once the party is back on the town's own screen — not
when the script ends. While the gate is armed it owns the tick (the route must not aim at the town)
and it holds the nothing-perceived stop, because the rest's own scene is ~13 s of unnamed frames: a
slow rest must not end an unattended run. A visit that has not taken the party within
`rest.timeoutMs` is given up on **with a warning** and the cycle ends unrested, so one missed tap
cannot wedge the 99-cycle run.

`tests/world.test.ts` pins the tap, the wait for the visit, the town that ends the cycle and the
unrested timeout; `tests/task-schema.test.ts` the rest block and its refusals. A task whose floor
cycle has no inn simply carries no `rest` and behaves as before.

## A cycle ends at the Dungeon Select page unless a rest is due (2026-11-14)

The rule above is now the every-cycle case of a cadence (operator, 2026-11-14). A cycle finishes at
the **Dungeon Select** page the harken's 归还 opened, and walks out to the town to rest only when a
rest is due. `rest.every` decides — default 1 (every cycle, the 2026-11-06 rule), `tasks/ffxi-4f.json`
sets 3 — and the cycle now ending is `#cyclesDone + 1`, so with `every: 3` the rests fall on cycles
3, 6 and 9.

Three exits, named: **exit-to-harken** is the shared leg (the E check 移動至宝箱, F 移動至出口, the walk, the map
re-read, F again on the entry floor, the matched 归还 row); **exit-to-floor-select** ends a non-rest cycle on the select page, whose count
is taken there and whose re-entry is the orientation travelling the zone row back in — no town walk,
no inn; **exit-to-town** is the rest cycle's, whose leave continues to the town site and taps
`rest.at`. A task with no `rest` block has no cadence and ends as it always has.

The scripted `exit` form makes the same decision, but its steps end where they were written, so it
cannot stop at the select page: a cycle whose rest is not due ends in the town without the inn, never
a rest the cycle did not earn.

`tests/world.test.ts` pins the three-cycle boundary (`every: 3`: cycles 1 and 2 end at the select and
re-enter, the third travels to `vnh` and taps the inn) and the scripted form's cadence;
`tests/leave.test.ts` the policy's `arrivedAt`; `tests/task-schema.test.ts` the `every` field.


## The battle read: the frame colour, and the first frame is too early (2026-11-03)

The 02:07 live cycle reached its first battle with 爱丽丝 ACTIVE — and the opener did not cast. The
saved frame explains both halves:

- **The active card is told apart by its frame.** The operator's reading: *the active icon is yellow to
  orange, while inactive is white*. The reader now measures `max(r, g) - b` over a 3 px ring inside each
  card's edge — 68.8 / 98.9 / 63.2 on the turn card across the three command-phase frames, 32.9 at most
  on the others (the red-marked card); floor 40 and a 1.5× lead. The face tint it used before separates
  more, but the frame is the marker the game draws.
- **The battle's first combat frame is not the read.** The party panel is drawn a beat after the battle
  screen: at 02:07 the read answered nothing on the first frame, and the same panel 30 s later scores
  68.8 on 爱丽丝's frame. The World now retries the read for `OPENER_READ_WINDOW_MS = 3 s` and does
  **not** press 倍速/自動 while the read is owed — auto would take the command phase the cast needs. The
  one shot is spent only by a readable window.

656 tests, tsc clean; the frame numbers are in `2026-11-02-battle-member-read-design.md`.

## The game's mode: a pipeline per state (2026-11-03)

The operator's rule: *a state machine for the game's states — in battle, in dungeon, chest open — so
each state triggers its own module or pipeline.* The reason is measured: the loop perceived only
**screens**, so a battle's own moments (a skill's resolution, a fade, the **revive QTE** on
`testdata/battle-2026-11-02/revive-qte.jpg`, `unknown` 0.80) each became an unnamed frame — a 5 s
settle, a 90 s question, a fallback that does not fit the battle it was already in.

`src/policy/mode.ts` holds the mode: `modeOf` reads the named screens into `battle`, `chest`,
`dungeon`, `travel`, `town` (or none), and `advanceMode` holds it through every unnamed or loading
frame. `battle` and `chest` are **modal**: two named frames of another mode are needed to leave them,
so a battle's fade cannot end the battle and a chest's bar may vanish between passes. `RouteState.mode`
carries it (contracts §6), the World does not ask about unnamed frames inside a mode, and the console
status prints `mode battle`.

The revive QTE is now *held* rather than questioned; its ring timing is the next card (`t-mvy6dvsw`).
The design record is `2026-11-03-game-mode-design.md`.

## The UI knowledge base (2026-11-06)

A probe session with the operator turned the game's menus into a directed graph: pages are nodes,
buttons are edges of three kinds — enter, exit, other — and every named page knows the measured tap
that leaves it. `src/ui/catalog.ts` fixes the shape, `src/ui/pages.ts` holds what has been probed,
`src/ui/graph.ts` answers `exitOf`, `rootOf` and `routeToRoot` (advisory: the World re-reads the frame
after every command, which is what makes a non-tree safe).

Fourteen pages were measured live, every exit seen to work, with stills under
`testdata/screens/2026-11-06-ui/`: the dungeon's HUD pages (选项, 记录, 每日任务, 道具一览, 角色页) and
the rest town's (旅店's three dialogs, 寺院, 道具店, 交易商, 祝福之日). The 记录 menu that stopped the
99-cycle run is now a named page with a measured close (960, 870). `tests/ui-graph.test.ts` proves the
catalog is sound: unique ids, one exit per non-root, every exit chain ending at a section root, every
page reachable, and no route that would pass through a purchase.

The knowledge base is read at runtime now (2026-11-06): `src/ui/menu.ts` matches a frame against each
page's **title band** (`src/ui/library.ts`, sampled from the stills into a fixed grid, so one entry
reads any 16:9 frame) and answers a new `ui-menu` screen carrying the catalog's exit. The World's
branch sends exactly that one tap and re-reads the frame; the branch runs before the rest gate, so a
menu over the town can no longer hold the cycle's rest open. `ui-menu` is a `WORLD_SCREENS` member, so
a running stage yields to the loop instead of pressing into the page.

Measured: every page answers its own still at 1.000, the closest cross-match (记录 against 选项) is
0.540, and the floor is 0.800. On the live client, a 1920 frame of 祝福之日 over the town was named at
0.921 and its close returned `town 0.944`; the town frame itself answers null. 祝福之日 is also what the
point beside 打铁铺 opens, and the town's bottom-row icon at (1092,1023) opens it too — both recorded
as town edges.

Still open: 打铁铺 and 酒馆 were never opened, the options/records children are placed but not probed,
and the reader knows only the pages whose title was recorded. The probe workflow is the `wvd-ui-probe`
skill. Design record: `2026-11-06-ui-knowledge-base.md`.

## Drops are named from the game's own line (2026-11-06)

The chest's result banner was the other unnamed screen of the 03:13 run: `获得了10,000拜恩纸币！！` over
the opened chest, named `chest-opening` 0.60 for 1 091 ticks because the AUTO box that gated the banner
read 6.3 % over luma 40 (the opened chest lights the floor) against a 2.5 % bound. The operator's solve
is the simplest one: **name the drop after the line the game draws, and record it.**

The banner is now read as one caption line (ink 395–1 232, 13–20 ink rows) over the yellow continue
mark (23–68 px; 10 on one popup, 0 elsewhere) — measured against the battle frames that once fooled
the loot gate, which carry a screen of text (35+ rows) or no mark at all. `src/perception/drops.ts`
records the drops by caption, generated from the frames by `scripts/extract-drop-items.ts`; the
observation carries the name (floor 0.8: the same currency 0.996–1.000, the nearest different drop
0.594), and the World logs what it claimed. An unfamiliar drop still names the screen — it is the
claim screen whatever the line says — so a new item costs a recorded frame and a line in the table, not
a stalled run.
## The inn's rest scene, and what separates it (2026-11-07)

The three-cycle test stopped because the loop could not tell the inn's rest scene from a chest
opening. Measured, the dominant separator is **blur**: on a fixed 480×270 grid the rest scene's mean
edge energy is **2.6**, the eight chest-opening frames are **17.5–18.8**, the loot banner and card
12.5–13.1 — a 4× gap, and the rest scene is the only full-screen moment the game defocuses. Two more
facts settle the blurred lookalikes: the caption share (rest 0.034 against the item detail 0.008 and
the records menu 0.007) and the yellow continue mark (0.0030 against 0).

`perception/inn-rest.ts` now names it `inn-rest` and carries the mark's own centroid as the tap; the
World advances it with one paced tap, and the rest gate counts the screen as the visit. Before this the
chest-opening perceiver named the scene `chest-opening` 0.60 (a blurred inn draws no HUD text, and its
warm interior passes the chest's warm-mass gate), so two cycles each burned 90 s at the inn, called
themselves unrested, and the scene then blocked the next orientation for 45 s until the stall stopped
the run. Live: the scene on screen at 00:55 answers `inn-rest` 0.75 with the tap at (1192,1008).
## The readout's numbers are OCR'd, not templated (2026-11-07)

A coordinate can be any number, so a committed 8x12 glyph per digit is not a reader — it only knows the
digits somebody already met (`X: 16` stalled a run because no `6` had been committed). Two readers now
exist: the loop's own rule-based classifier (`src/perception/number.ts`: holes, their placement, ink
distribution) as the fast path, and an **OCR escalation** for the readouts it refuses — the band is
written as a PPM and read by RapidOCR (`scripts/ocr-readout.py`, `pip install rapidocr-onnxruntime`, no
key, no network at runtime after the models land). Its two integers are fed back into the same map
parse. Measured on the four committed readouts: 16/4, 13/25, 19/2, 20/14 — all correct, including a
frame whose OCR boxes came back out of label order. The escalation is off unless the harness sets
`WVD_OCR_PYTHON` and `WVD_OCR_SCRIPT`, so the loop's behaviour is unchanged without them.
## The encoder leaves the loop (2026-11-07, `feat/vision-module`)

The three runs that ended on 2026-11-07 were not the game. The child's GDI+ encoder read a stream's
COM vtable by hand and called slot 5 (`Seek`) through koffi after every save; at the end of long runs
that took a napi fatal, no new JPEG arrived, and the World saw only `capture timeout: stale-frame`.
The encoder was the failing part, so it leaves the hot path (spec
`docs/specs/2026-11-07-vision-module-design.md`, plan `docs/plans/2026-11-07-vision-module-plan.md`):

- **Frames travel through a versioned shared-memory channel** (`src/engine/vision/`): a 64-byte header
  and two 1920x1080 slots with a seqlock, named `wvd-frame-<pid>-<n>`. The child opens it with
  `--channel`/`--channel-bytes` and publishes raw BGRA; the `capture` reply carries
  `{ seq, width, height, ageMs }` only. The World copies the newest slot (~2 ms) and `toRgba()` swaps
  BGRA to RGBA — **no decode in the loop**, and the native decoder fallback is gone with it.
- **The QTE band is a raw rectangle**: the World crops it out of the copied slot with `cropBgra`; the
  sampler is unchanged. The 27.5 ms band decode recorded above is therefore an artifact-path number
  now, not a per-sample cost.
- **JPEG exists only for escalation snapshots**, encoded in the World with jpeg-js (downscaled with
  `scaleBgra` to `escalationImageWidth`): the one path that needs bytes to leave the machine.
- **The child is supervised** (`src/engine/vision/capture-host.ts`): an exit, or a channel heartbeat
  older than 1 s, restarts it once per session and reports `engineProblem: capture-restarted`
  (`capture-unavailable` past the cap). A capture is held through the restart until the new child
  publishes a frame newer than the dead child's last one, so a restart costs frames, not the session.
- **Deleted**: `src/engine/jpeg-worker.mjs`, the GDI+ encoder (the decoder stays for recorded
  artifacts and the native test), `src/engine/snapshot.mjs` (the child's one-frame variant queue),
  the `--quality` option, and the protocol's `jpeg`/`crop`/`maxWidth`. The child's input commands are
  unchanged.

## The channel, proved live (2026-11-07 04:16)

`.tmp/runs/2026-11-07-3-cycles-10` is the vision module's first live run and its evidence: the farm
oriented, read the map, walked to a chest and opened it — **chests 1 (avg 51.6 s), zero `stale-frame`
lines, no encoder anywhere** — which is the channel working end to end. It also caught the module's
first live defect: the render loop stops 300 ms after the last demand, and the child answered a new
capture with the frame that demand had left behind (3.5 s old at the reply), so every tick refused
`stale-frame` despite a healthy channel. `9593ae8` fixes it — a capture posts its demand and waits for
a publish stamped at or after the request (`CAPTURE_WAIT_MS = 1 s`); the old "refuses a frame older
than the stale window" test pinned the stale serve and now asserts the fresh one.

The run then stopped on the **opener panel** (`由谁打开?`): the sequence's click never answered and the
panel stayed unnamed for 46 s (`wvd.stuck`; snapshot
`testdata/screens/2026-11-07-opener-stuck/opener-panel-1280.jpeg`). That is the battle/opener area, not
the vision module; the three-cycle live acceptance is still owed, as is the live kill of the child with
the restart observed.

## The numerals corpus, and the suite's OCR bound (2026-11-07, `feat/readers`)

The readers seam's durability is now committed: `testdata/readers/trap-numbers/` holds the opener
fixture's twelve 陷阱 fields — six cards × 陷阱发现 / 陷阱解除 — each as the exact crop the opener hands
its reader (numeral band ∪ label, so the OCR tier has its context), in **both** forms: the decoded
`panel-00.jpg` crop and the sharpened proxy's (`img + (img − boxBlur)`, 4-neighbour box blur, amount
1 — ruling R3's raw-capture stand-in until the game is launched). The 24 crops are binary PPM (P6,
161–164 × 30 px, lossless; Node has no PNG codec) with a `manifest.json` (card, field, form, reader
region, hint label, expected value) and a README, recorded by `scripts/record-readers-corpus.ts`.
`tests/readers-corpus.test.ts` runs the rule, template and OCR tiers over every crop: the template
tier reads all twelve decoded values and eleven of the twelve proxy crops (refusing card 1's
陷阱解除 49 — the field the live panel escalated — rather than naming a different number), and no
tier ever answers outside the field's plausible range (1–999).

The **heart field is on the record too** (review F5): `testdata/readers/heart/` holds every card's
heart window of the same frame — 12 crops (six cards × two forms), 40,476 B — read by the opener's
own matcher through `readHeartCrop`, not by a copy. Decoded: `100 100 100 absent 90 100` — card 4,
the main character, draws no heart, and its empty window proves `absent` rather than `unreadable`.
Sharpened proxy: `100 unreadable 100 absent 90 100`. **One correction to R5's prose, recorded as
measured**: R5 says "card 1" is the one the opener's matcher refuses on the proxy, and the refused
numeral is the **second** card (index 1; the panel test and the corpus pin the same order). R5's
value (100) and score (0.871 against the 0.95 identity floor) stand; only the attribution moves.
R5's "3 of 5 hearts refuse" is the **template tier's** answer on a numeral-tight crop, not this
matcher's on the field window, so the record and the ruling do not conflict.

**The corpus is cut by the parser's own geometry** (review F4): `opener.ts` exports
`OPENER_FIELD_GEOMETRY` (bands, left, right inset, heart left, label above/height), the recorder
imports it, and `tests/readers-corpus.test.ts` recomputes every manifest region and label from it.
Moving a band in the parser now turns the corpus red until it is re-recorded, instead of leaving the
fixture green against a geometry nothing reads. The recorder also writes each corpus **atomically**
(review F8): it stages every crop, manifest and README in a sibling `.recording-*` directory and moves
it into place, so an interrupted run cannot leave a half-deleted corpus.

The corpus recorded the tiers' measured defeats instead of hiding them; **none is fixed here** (this
task is testdata, a script, tests and docs — no `src/` change):

- **The rule tier is wrong on more of this font than its 4-as-3.** Board card
  `t-mw65nlh4-lfoik7` pins the 4/3; the corpus measured 2 named 3, 7 named 3, 0 named 4, and on the
  proxy 6 named 5, plus four refusals (105 twice, 77 once, 50 once). All its wrong answers are
  plausible numbers, so only the per-field pins catch them. The tier stays out of the opener's chain
  (R4/R9), so nothing live depends on it.
- **The OCR tier refuses two corpus crops whose answer RapidOCR splits into two boxes**
  (`["陷阱解除1", "105"]` on the decoded card 4, `["陷阱发现9", "92"]` on its proxy; `numeralOf`
  refuses two runs by design) **and names the sharpened card 6's 77 as 177** — inside the plausible
  range, so only the field pin catches it. The full panel never escalates those fields (the template
  tier answers them), so the live acceptance is unaffected.

Pinned answers mean a fix is a deliberate re-record, not a silent pass. **The repo's gate is the
plain command:** `pnpm test` (`vitest run`) is green on this host with **no hand-set environment and
no extra flag** — **851 passed, 11 skipped, 0 failed (862 tests, 65 files, 202 s)**, with
`npx tsc --noEmit` clean. The 11 skips are the OCR proofs and nothing else, because the OCR-dependent
blocks are gated on the **environment** (review F3): `WVD_OCR_PYTHON` and `WVD_OCR_SCRIPT` must name
the runtime. The gate used to be `existsSync` of this host's gitignored `.tmp/ocr-venv` path, which
is not a fact about the code.

**The proving run is the proof.** Exporting the pair **and** `WVD_OCR_REQUIRED=1` runs the same
blocks instead of skipping them, and turns a missing runtime into a **failure** with a named error —
a skipped proof is a green run that proved nothing:

```
WVD_OCR_PYTHON=.../.tmp/ocr-venv/Scripts/python.exe WVD_OCR_SCRIPT=.../scripts/ocr-readout.py \
WVD_OCR_REQUIRED=1 node ../Coopanion/node_modules/vitest/vitest.mjs run
```

→ **861 passed, 1 skipped, 0 failed (862 tests, 65 files, 397 s)**. The one skip is not a gate: it is
the amount-2 measured read (readers-opener.test.ts), which skips itself when one OCR call exceeds its
5 000 ms headroom gate, printing `wvd: the amount-2 measured read is skipped — one OCR call took
N ms` before the skip (vitest 2.1.9's `context.skip()` carries no note). Its always-run invariant
beside it covers the same panel and the 92 assertion is not weakened — but it is a skip a green run
can hide, so it is named here with **both** observed outcomes: on the recorded proving run it skipped
(one call **5 479 ms** > 5 000 ms), and an earlier proving run of the same tree ran it and reported
**862 passed, 0 skipped, 0 failed (387 s)**. Both runs are green; every OCR assertion ran in the
0-skip one, and the skip's reason is printed, never silent.

Two configurations make the gate true without weakening an assertion. Each OCR-dependent test file
stubs its own `WVD_OCR_TIMEOUT_MS=20000` (ruling R7; unset, production keeps the committed 8 s
default), and `vitest.config.ts` sets `fileParallelism: false`, so files run one at a time. The
reason is load, measured 2026-11-07: under the default parallel forks the corpus's 24 real OCR reads
pushed the suite's two pre-existing load-sensitive timing files (`engine-child-snapshot`'s capture
aged under 200 ms, `qte-band`'s decode-time ratio) over their assertions, and stretched single OCR
calls from ~2.5–5 s to 10–13 s. Serialising changes no assertion; its cost is wall time.

**The deployment switch is deferred (R12, review F2).** `worlds.wvd.readers.numerals`, its schema,
`createNumeralsReaderFromConfig` and their test were removed from this branch: the key was read by
tests only (the opener hard-codes its chain, R4/R9), and an unread config key is a lie (AGENTS §2).
The seam is switchable through `createNumeralsReader({ strategy })`; the row returns with the seam's
first real consumer, the map readout migration, pinned on the board as `t-mw6chgus-eybna8`.
`tests/readers-wiring.test.ts` keeps R9's half — the composition root still hands `ChestPerceiver` the
OCR tier and the tier log.

## The battle panel's confirm is dispatched without a frame (2026-11-07)

The first acceptance run that started on the **town** page (`.tmp/runs/2026-11-07-3-cycles-12`) got
all the way in: town → panel collapse → world map → atlas travel → the 4F floor at 21:59:47 → a walk
→ a battle at 22:00:01 → 爱丽丝's opener cast at 22:00:11. Then 拉巴迪奥斯的秘术's skill panel came up
(取消 / 確定, MP 161 ▸ 136) and the run sat on it for 482 ticks. The frame reads `unknown` 0.20, and
**the confirm was never sent**.

The sequence was not at fault: `BattleSequence.next` answers the panel's frame with
`{kind:'confirm'}`, and the 01:05 fix that made that the first branch is still tested and passing.
The tick never asked it. `world.ts`'s fight branch is written to own unnamed frames, but the branch
is only entered when the route's `Intent` is `fight`, and `policy/route.ts` answers an unnamed screen
with `wait` — *a screen we did not identify is a wait, never a click*. The panel is unnamed, so every
tick was a wait: the owed operation had no dispatcher above it.

Fix: `BattleSequence.pendingConfirm()` states the owed press without a frame, and `#decide` turns a
route `wait` into `fight` when the mode is `battle` and that press is owed — narrow on purpose (any
other unnamed frame still waits; the fight branch still refuses a named non-combat screen). The
confirm logs its press, because its silence was unreadable in the 22:00 log. Proved red-first in
`tests/world.test.ts` (the panel's frame presses it; a panel with nothing owed presses nothing) and
`tests/battle-sequence.test.ts`; the amendment is in
`docs/specs/2026-11-04-battle-sequencing-design.md`.
## The skill panel's 確定 is located on the frame (2026-11-07)

Two live runs stopped on 拉巴迪奥斯的秘术's skill panel — 22:00 (482 ticks) and 22:13 (451 ticks) —
and the 22:14 press that finally went out (`pressed the skill panel's 確定 …`) did **not** resolve it:
at 22:16 the panel was still up, and the game's own frame at `testdata/screens/2026-11-07-battle-panel/`
shows why. The panel moves between draws. On the 2026-11-05 frame its buttons sat at y 975–1035 (the
measured `(1053,1005)`); on the 2026-11-07 frame they sit at y 976–1037, so the constant pressed the
panel's body — a press that changes nothing, which is indistinguishable from a press that never went.

The operator's rule (2026-11-07): *read the panel and tap the confirmation once you see it* — the
chest path's "locate, then press", not a fixed point. So `perception/battle-panel.ts` now **locates**
the button: a 57×33 luma sample of the live 確定 (generated from the frame by
`scripts/extract-battle-panel-template.ts`), matched at scale 1 in a band that is the frame's lower
middle by proportion. Measured: 1.000 and 0.99994 on two live panel frames at (1053,1006); 0.475
(battle command phase), 0.465 (the battle's own stall frame, 1280) and 0.520 (town) elsewhere, so the
floor is 0.85. `BattleOpener` loses `confirm`, `battleConfirm` takes the located point, and
`world.ts` presses only what the locator answers on that frame — a frame without the panel presses
nothing and the confirm stays owed (warned once per battle).

**Live proof, 2026-11-07 22:21:** a fresh capture located the button at (1053,1006) @ 0.99994, one
tap there resolved the panel, and the next frame is the battle's command phase with 爱丽丝 at
MP 136/161 — the skill was cast and its 25 MP spent. That press is the acceptance for the module; the
three-cycle run is still owed.
## The readout's chrome-bright column (2026-11-08)

The run of 2026-11-08 12:01 stalled 5.5 min on a map a human reads instantly (第四区-城内2F深处,
`X: 13 Y: 2`, the chest at (12,2)), every tick `unknown 0.20`: the raw frame's map parser refused at
`readout-runs` — 1 770 ticks, no progress, then the stall stop.

**Cause.** G1 counts ink per column of the readout band and drops a column lit through most of the band
(`READOUT_CHROME_ROWS` 13 of 16) as UI chrome. The live frame draws the digit `3`'s fourth column
**13** rows deep, so the filter cut the glyph in two: the band produced `1`, `3`'s left half,
`3`'s right half where two digits belong, G1 counted three, and refused.

**Why it never reproduced.** The escalation snapshots are JPEG. A q75 re-encode of the same pixels
smoothed that column to 12 rows, so the saved stall frame parsed at 0.85 — the evidence was cleaned by
the encoder. The failing bytes were only recoverable from a *fresh raw capture*, and it was
deterministic (10/10 frames, same gate).

**Fix.** A hidden column is not a separator: when it is the only column between two runs, the runs are
stitched into one glyph (`map.ts` R30). Regression test:
`testdata/screens/2026-11-08-readout-split/band-130x16.rgba` — that live frame's band, lossless, byte
for byte — pasted onto a committed map frame; it fails at `readout-runs` without the stitch and reads
`X: 13 Y: 2` with it.

**Live proof.** The fixed reader on fresh captures: `dungeonmap 0.85`, `player {13,2}`, `titleKey
000000007f3ffe007ffeff00220bb600` (the farm floor), one chest at (12,2) — the same frame that was
`unknown 0.20` three minutes earlier.

**Two follow-ups this cost.** (1) The scratch cleaner now keeps any `.tmp` file that `src`, `tests` or
`scripts` names, and stamps its report to the minute so a dry run cannot overwrite the record a delete
was made from — the 2026-11-08 clean had deleted `.tmp/map-live2.jpg`, the only frame behind a map test
(task t-mw7bd15m-jnzs3k). (2) A stall snapshot should be lossless, or the refusal it documents is not
reproducible from it.

## One `G`, not two — the map opener's second press was a walk order (2026-11-08)

`openMap` pressed `G` twice: the reading was "G opens the menu, G again opens the map" (2026-10-24,
the JPEG-capture era), and the second press waited `MENU_SETTLE_MS`.

Measured live 2026-11-08, eight trials from the walking view: **one `G` opens the map every time**,
every frame reading `dungeonmap 0.85`. And the second press is not free: on the open map `G` is
移動至目的地, so it orders a walk to the cursor and the frame then carries the destination marker
instead of the party's chevron. Live 12:12 the exit script's pair did exactly that, the map stopped
reading (`no-chevron`) for the whole 8 s the step waited, and the run stopped at exit step 2 with
`expect-timeout` — 15 s into a three-cycle run whose map had just been made readable.

**Fix.** `openMap` is one press, and the task file's two exit openers are one `G` each (`MENU_SETTLE_MS`
is gone). Proved by `tests/automove.test.ts` (17), `tests/world.test.ts` + `tests/console.test.ts` +
`tests/tasks.test.ts` + `tests/task-run.test.ts` (188) and the full suite.

## The raw frame against a JPEG-era atlas — 由谁打开 (2026-11-08)

The run of 12:29 farmed a chest, the exit, a re-entry and a battle, then sat on the **由谁打开?** opener
panel with `unknown 0.30` for seven minutes. The log line that names it: `opener panel: 0 fields on the
template tier, 0 escalated`.

**Measured, same frame, three ways** (`parseOpenerDetailed` on a fresh 1920 capture):

| input | template | escalated | answer |
| --- | --- | --- | --- |
| the raw frame | 0 | 0 | `unreadable` |
| the same frame re-encoded q75 | 12 | 0 | **6 members**, the screen's own numbers |
| the same frame re-encoded q90 / q100 | 0 | 0 | `unreadable` |
| the raw frame, OCR tier configured | 11 | 1 | **6 members**, correct |

All six cards were present at the measured rects (borders 160–164 columns, floor 120), so this is not
geometry: the **陷阱 numeral atlas was recorded through the old JPEG decode** (2026-10-24, q75
fixtures), and the vision module now hands the readers **raw** frames whose crisper glyphs miss it.
`perception/opener.ts` already says so in prose — *"a raw capture does exactly that to an atlas
recorded through the old JPEG decode"* — and names the escalation that answers it. What was missing
was the escalation: no `WVD_OCR_PYTHON` / `WVD_OCR_SCRIPT` in the run's environment, so the tier had
nothing to call and the panel refused every field.

**Fix, immediate.** `scripts/world-run.ts` wires the OCR tier from the documented venv
(`.tmp/ocr-venv/Scripts/python.exe` + `scripts/ocr-readout.py`) when the operator has not, and prints
which tier the run has at start. Live proof at 12:40: the panel it had been stuck on read
`11 fields on the template tier, 1 escalated`, the loop chose card #4 (陷阱解除 114) at 786,908, the
chest opened, the QTE fired and the farm went on.

**Fix, durable.** The template tier should answer on its own — an OCR round trip per panel is latency
the fast loop should not carry. The atlas needs re-recording from a **lossless raw** capture (board
t-mw7cj4ex-y6g0q4); the JPEG fixtures must keep parsing when it lands.

## The raw era's opener atlas (2026-11-08)

`perception/opener.ts` now carries the 陷阱 digit templates for **both** codecs: the q75-era means
recorded 2026-10-24 (unchanged) and every instance observed through the **raw** capture the vision
module delivers — kept apart per instance, because the raw glyph's sub-pixel phase differs card by
card and a mean blurs the detail that makes it match.

Measured on one live panel frame, raw pixels: the JPEG atlas answered **0 of 12** fields (`unreadable`,
with no OCR tier configured the loop then sat on 由谁打开 for seven minutes); the same frame re-encoded
q75 answered 12/12, q90 0/12. With the raw templates: **12/12 on the template tier, zero escalation** —
and the 2026-10-24 JPEG fixtures still read 12/12 with their own means.

Regression: `tests/opener.test.ts > the raw capture of 2026-11-08` reads the committed crop
(`testdata/screens/2026-11-08-opener-raw/panel-crop-680-590-1240-1000.rgba`, that frame's panel region,
lossless) and requires the panel's own values and `{ template: 12, ocr: 0 }` — the tier that answers in
milliseconds, which is what keeps the page inside the operator's 4 s.

To extend the atlas after a UI or capture change:
`node scripts/extract-opener-raw-atlas.mjs --crop <crop.rgba> --rect x0,y0,x1,y1 --values <values.json>`.

## A failed command no longer freezes the loop (2026-11-08)

Live 13:30, after a battle and with the game drawing at **21 FPS** (the 30 FPS cap is the client's,
not the capture's): `open-map` was given up at a **4 667 ms** wait — longer than `mapOpenTimeoutMs`
(3 000) — and the map then opened *after* the give-up. The give-up marked `open-map` failed, the route
re-derived the same intent from the frames after it, and the guard refused it "until the farm
advances". Nothing else could advance the farm: the loop sat **53 s** (534 ticks) on a legible frame
with one chest left, until the stall clock escalated it.

The guard's rule is right for a *blind* retry and wrong as a life sentence. A refusal now **expires**
(`COMMAND_REARM_MS`, 8 s — the measured 4.7 s open plus margin, and still well inside the 45 s the
stall clock allows): after it the route may ask again, and the ask is a fresh decision because the
intent was re-derived from the frame in hand. Proved by `tests/world.test.ts` (142, including
"re-arms a command that changed nothing after the window").

**Evidence now outlives the run.** The harness appends its console trail to
`.tmp/runs/<stamp>/console.log` beside the report. Two stalls today cost their diagnosis because the
only copy was the harness's stdout and a `job_output` read consumes it.

## The heal is a sequence now (2026-11-08)

The operator's report: *"the world was trying to heal, yet a battle happened and interrupted the heal,
and the world gets stall for a while after battle."* The code said why: the loop still sent the heal as
one **blind composite** (`actions/heal.ts`: card → sparkle → 恢复 → close with fixed settles), so the
taps after an interruption landed on the battle screen, and the verify then held the tick — live 13:07,
**11 s** between `healed the party` and the verify seeing `combat`.

`policy/heal-sequence.ts` had been written and tested for exactly this and never wired. It is now the
loop's heal: **one step per tick**, each sent only from a frame that names what it acts on (the card
from the walking view, the sparkle, 恢复 and the close from the **page**), the close verified by the
page leaving, one `Esc` if it will not, and a **total deadline** (`deadlineMs`, 12 s — the four taps
plus their ~4.5 s of settles with two chances at each step) so a page that never appears cannot hang
the loop.

A frame the loop owns **abandons** the heal rather than waiting it out: a battle that takes the frame
mid-heal drops the sequence and that same tick is the battle's (the operator's rule — the frame in hand
is the order). `RouteCommands.healParty()` became `healStep(kind)`; `main.ts` maps each step to the
measured tap in `actions/heal.ts`.

Proved by `tests/heal-sequence.test.ts` (the deadline: a swallowed card gives up at its bound) and
`tests/world.test.ts` (165 with the console and heal suites: the four steps in order, the heal
abandoned on a battle frame with no further step, the battle acting from its own settle).

## 第二区's canvas refused the map gate (2026-11-08)

The run of 13:58 was paused on a frame the loop could not name. The frame is kept:
`testdata/screens/2026-11-08-second-2f/map-1920.jpg` (the World's own 1920 snapshot) — the
**第二区-城内1F** map, party at 5,1, legible to a human.

The referee is G3, the panel's white ink: **13 047 px**, against a floor of **15 000** that the
research's 第三区/第四区 captures set (they draw 17 003 and 20 597; the dungeon-select map draws
39 466). The live raw frame refused exactly there (`map-ink`); the saved JPEG refuses one gate
earlier at `readout-digit-unmatched` — the usual encode asymmetry, and the reason the snapshot alone
cannot prove the live read.

The floor is now **10 500**, measured across the corpus the same day: maps **13 047–39 466**, non-maps
**72–7 158** (a battle's command phase 4 509, the 3-D view after a chest 7 158, the opener panel 4 754,
a QTE still 72). `panelInk()` is exported so the numbers are pinned by a test rather than by prose:
`tests/map.test.ts` measures the frame (13 047) and the control (1 330).

**Not yet proven:** with the gate moved the raw frame would reach the gates after it (title, lattice,
chevron, icons), which it had never been tried on. One live run on that floor settles it.

## Graded evidence, the site descriptor, and a lossless ledger (2026-11-08)

The first three steps of the robustness change, in the order the operator asked for.

**1. Graded evidence (`e91fc00`).** `perception/evidence.ts` is the one place a frame's facts become a
decision: **anchors veto, metrics weigh**, and the product of the weights is the confidence the composite
acts on. `map.ts` is the first reader migrated — its structural facts are named anchors (size, uniform,
readout, title-bar, title, lattice, lattice-support, chevron) and the panel ink is a metric with the
measured band `[15 000, 200 000]` and a 6 000 soft margin. The 第二区-城内1F canvas (13 047 px) now reads
`0.85 × 0.6745 = 0.57` instead of being refused; the good fixtures keep their 0.85 because their ink is
inside the band, and the negative controls are still vetoed by their anchors before any metric is weighed.

**2. The site descriptor (`340013f`).** `perception/site.ts` + `sites/ffxi-gcn.ts`: the per-site numbers
leave the readers — the floors (the farm's `第三区-城内2F-` and the `第四区-城内2F深处-` the harken reached),
the screen floors, and band overrides. `metricFor`/`floorFor` fall back to the reader's own measured
default, so a partial descriptor degrades to today's behaviour instead of inventing a number.

**3. The refusal ledger (`<this commit>`).** `perception/ledger.ts` files a refusal as a **lossless PNG**
plus a JSON of the screen, the gate, the confidence and every measured value — and the escalation event
now carries that PNG beside the JPEG the model reads, through `SnapshotSource.capturePng`, so the
evidence that outlives a run is the bytes the reader refused. The harness writes both images.

Proved by: `tests/evidence.test.ts`, `tests/site-schema.test.ts`, `tests/ledger.test.ts`,
`tests/map.test.ts` (46) and `tests/world.test.ts` + `tests/console.test.ts` (162), `tsc` clean.

**Next in the order:** verification-by-action (trust), probes for unnamed frames, the escalation payload
+ availability line, the margins tool, then the fan-out to opener/harken/inn/location/battle-panel/chest,
and finally the live 3-cycle and 99-cycle acceptance.

## The robustness change, finished (2026-11-08)

What landed, in the order the operator asked for.

| piece | commit | what it does |
| --- | --- | --- |
| graded evidence | `e91fc00` | `perception/evidence.ts`: **anchors veto, metrics weigh**; `map.ts` migrated (ink is a metric, band 15 000…200 000, soft 6 000). The 第二区 canvas reads 0.57 instead of being refused. |
| site descriptor | `340013f` | `perception/site.ts` + `sites/ffxi-gcn.ts`: the per-site numbers (floors, title keys, bands, screen floors) leave the readers; `metricFor`/`floorFor` fall back to the reader's measured default. |
| refusal ledger | `7f2c109` | lossless PNG + JSON per refusal, wired through `SnapshotSource.capturePng` into the escalation event and the run's frames. |
| verification by action | `6eba7ae` | `policy/trust.ts`: a screen confirmed three times may act from a 15 % weaker read; one contradiction demands 25 % more. The composite's floor is scaled per screen. |
| probe evidence + margins | `fd08df5` | the Esc that clears an unnamed frame now logs **what the frame was**; the harness says whether an escalation endpoint exists; `scripts/margins.ts` prints every frame's verdict and metric margins (`--check`). |
| refusal triage | `<this commit>` | `scripts/triage-refusals.ts`: list the ledger, promote one record to `testdata/refusals/<stamp>-<gate>/` and print the test stub that pins it. |

**The fan-out's honest boundary.** The gate surface that mattered was the map's (19 metric gates, now one
metric + 8 anchors). The other readers' refusal sites are **structural** (a panel is not drawn, a bar is
not there, a card border is missing) or **content** (a numeral that cannot be read, and the roster must
not be ranked on a guess) — vetoes are the correct behaviour there, and those readers already return
graded confidences (harken/inn/location/combat/hud score their matches and let the composite's floor
decide). Migrating them would mean acting on a guess, which is the one rule this design keeps.

**Not done:** `policy/probe.ts` as a separate module — deliberate: `policy/recover.ts` already *is* the
probe catalogue (one `Esc`, the page's exit, the party-panel collapse) and the World now owns the episode
and records the outcome; a second table would have been a parallel abstraction.

**Still owed:** the live acceptance — one orient probe on a refused floor, then 3 cycles, then 99. The
game is closed, so every claim above is proved by fixtures and bounded tests only.

## Open work — the task board is the authority

This file records what landed and what was measured. **Open work lives on the task board and only
there**: pinned items carry the reproduction, the fixtures and the acceptance test, and a gap that is
not on the board is not being tracked. The board is the operator's list; a duplicate list here went
stale the moment the work moved (2026-10-24), which is why this section is now a pointer.

Specs (`docs/specs/`) and guides (`docs/guides/`) still record decisions and measured procedure —
they are the record of *why* and *how*, not a backlog.

## The standing instruction

The operator's goal for this session, recorded verbatim on 2026-10-24:

> after finishing all tasks and implementation, shutdown the pc. if there's hard blocker that need my
> decision, then pause, save the status and also shutdown the pc.

The implementation is finished and the tree is green. Two of the gaps above need the operator — a
captured opener panel and a live multimodal run — so they are recorded here rather than guessed at.

## The exit is a goal, and 归还 is a matched row (2026-11-09)

The operator's rule, from the 03:39 live run: *the stage must judge from the current frame and state;
an interrupted stage never assumes its action executed.* The exit was a cursor script, and the run
proved the cost: step 6's `open-map` pressed G into the unnamed leave cutscene (a dropped press, the
map never opened, `expect dungeonmap` timed out at 12 s), and the old blind taps at (960,714) were
35 px past 归还's row — the live menu draws it at (960,679), reader `harken-menu 0.947`.

- **contracts §10**: `TaskLeave` / `TaskLeaveRoute`; a task carries an `exit` script **or** a
  `leave` goal. `tasks/ffxi-4f.json` is goal + `leave: { to: 'vnh' }`.
- **`policy/leave.ts`**: the exit's decision table, pure and total — farm floor → F; another site
  floor → F; harken page → tap the **matched** 归还 row (the farm floor backs out instead); a map off
  the site's floors → stop; town → arrived; `loading`/`unknown` → wait; every other screen → yield.
  There is no cursor: an interrupted leave re-enters at whatever frame the game is actually on.
- **`world.ts`**: the leave pump replaces the exit script for a leave task. The World's harken branch
  yields while the leave owns the page (one owner), and backs out of the harken page on the farm floor
  when the orientation sees one. The leave's commands mark their own progress, so a leave waiting on an
  unnamed frame still reaches the stall clock. The rest gate is one helper for both exit forms.
- **`steps.ts`**: `open-map` presses G only from a **named** screen (both runners), waiting on an
  unnamed frame within the step's own deadline. This is the step that ended the 03:39 run.
- The harken's 归还 is the row `HarkenMenuPerceiver` matched, never a coordinate (operator point 1).

Proved by `tests/leave.test.ts` (11) and `tests/task-schema.test.ts` (leave parse, exclusivity, the
committed task), `tsc` clean. **Owed:** the live acceptance (3 cycles); the floor-key settle (two
agreeing map frames) and the site descriptor's swapped floor labels are pinned on the board.

## How the work is tracked

- `docs/status.md` (this file) — the committed record.
- The SDD ledger, `wvd-agent/.superpowers/sdd/2026-11-09-loop-ownership/progress.md` — working
  state, rulings, deferred minors, and the pre-flight scan. Git-ignored: it is scratch, and the
  rulings that matter are written into the specs instead.
- The task board — the user-visible list of what is open.
## The loop's stages have an arbiter, and three live cycles completed (2026-11-09)

The operator's question after the heal landed was *what didn't we consider* — and the honest answer was
**liveness**. The exit was a pure goal whose only pump sat inside the policy's `run-script` intent, so on
any screen where the route said `wait` it owned the loop while nothing drove it: run 7 deadlocked on a
harken page for 150 s, and the stall clock ended the session, which made a missing caller look like a stop
condition. The orientation also re-armed on the same exit path — two owners, one tick.

- `policy/stage-registry.ts` (new): one owner at a time (`claim` refused with the holder, `release`/`pump`
  by a non-owner no-ops, `overdue` measured from the claim). Pure of the clock, total, no screen or
  command knowledge.
- `world.ts`: one pump point (where the scripted stage's pump already was), after the verdict and before
  the route: release overdue → pump the owner (`exit` → the leave, `stage` → the script, `orient` → the
  orientation). `#leaving`/`#orienting` are now derived getters over the registry. The harken branch falls
  through to the owner instead of returning.
- Deadlines: exit 110 s (below the shipped 120 s stall stop), orient 180 s, script 300 s; a release is one
  warn, never a session stop. `docs/specs/2026-11-09-stage-ownership-design.md` is the record.
- The heal, the rest gate and the chest probe stay outside the registry: they already pump from their own
  branches every tick and pre-empt the pump.

Three live runs then paid for the rest of the truth:

- **Run 8 (0 cycles):** the party reached the farm floor and the map reader refused the frame at
  `lattice-support`. `fitLattice` selected the grid by **lowest rms**, then counted support; a lit,
  structured wall behind the translucent map dragged the least-squares fit (5 of 16 lines explained) while
  a support-best grid explained 11. Fixed to select by support (X; Y stays least squares for a measured
  chevron reason) and refine on inliers; the confidence penalty reads the canvas's best-case residual, the
  number its 2 px constant was calibrated on. Corpus: 19 maps read, 120 refusals, no read moved; the
  frame is the fixture `testdata/screens/2026-11-09-map-lit-wall/`.
- **Run 9 (0 cycles):** the heal episode's `suspended` fact knew only battle/QTE/death, so a `chest-prompt`
  that appeared beside the party was never accepted for 90 s, and the escalation's fallback blind-pressed
  G on the chest. Fixed: the chest flow suspends the episode, and the fallback waits on every screen the
  route owns (only the walk view and a loading fade still get G).
- **Run 10 — the acceptance:** 2026-11-09 08:53-09:27, `WVD_CYCLES=3`, exit 0,
  `task-complete: 3 of 3 cycles`, **chests 14 (avg 37.5 s), battles 3 (avg 35.0 s)**, four escalations,
  no deaths. All three cycle boundaries ran live: the goal-task orientation from town (world-map pans,
  travel, Dungeon Select, the climb), the farm, the heal, the E check and the matched 归还 row, the inn
  rest. The arbiter's exclusivity appears in the log as `the orientation asked for the loop while exit
  owns it`, twice.

**Owed and pinned (not hidden):** both stage deadlines fire on *working* stages, because the world-map
panning makes an exit 146 s and a re-entry 183-190 s, and the blocking travel defers the check to the
travel's return — card `t-mw8k2hjp-3bh4ld`; the fallback's route-owned
set is a hand-maintained literal — card `t-mw8kpw5q-ianmlc`; a town-side frame read as `chest-opening`
during the inn — card `t-mw8k2hk7-v3ypnh`; the site descriptor's labels now follow the visible titles
(`fba4ff4`), and the step-by-step record is the SDD ledger under `.superpowers/sdd/2026-11-09-loop-ownership/`,
which is git-ignored scratch.

## The five-cycle attempt stopped at two, on the world-map travel (2026-11-09)

`WVD_CYCLES=5`, 09:59:03-10:30:38, exit 2, **2 of 5 cycles: chests 14 (avg 39.0 s), battles 3 (avg 41.0 s)**, four
escalations, no deaths. Report `.tmp/runs/2026-11-09-5-cycles-11/report.json`.

Cycles 1 and 2 ran the whole cycle again (farm, heal, exit, matched 归还, inn, and the first re-entry's
travel and climb). Cycle 3 never started: the re-entry's world-map travel to `ffxi-gcn` could not place
its node — `the atlas could not place 北穿幽冥城 (location-not-found); falling back to the template
search`, three zoom-outs, an 80 s pan search — and the retry then lost the race with the stall clock:
`the world-map travel to ffxi-gcn failed (location-not-found (the map closed (dungeon-select))); trying
once more` at 10:30:30, `nothing changed for 150 s` at 10:30:38, the final state `dungeon-select`,
`intent run-script`, intent age 264 s.

**The defect this exposes is structural, not a flaky map.** The travel is one blocking call: while it pans
and zooms, no tick runs, so nothing marks progress — and its failure path (169 s this time) is longer than
the 150 s stall stop, so the retry cannot get a tick before the session ends. This is the same shape as
the walk card `t-mw56hzi2-2z8qca` (a blocking composite instead of ordered operations). It is pinned; a
five-cycle night run needs it fixed, because five cycles need five travels and the re-entry travel is the
leg that fails when the atlas misses.

The travel's blocking shape and the atlas miss are card `t-mw8na6h4-425t94`; the first travel and the
first re-entry both worked, so the atlas miss is state-dependent, not a constant.## The world map, localised by registration (2026-11-09)

The atlas travel had three blind steps: a banner search that needs a banner in view (else eight
verifications-free clamp drags), a zoom clamp that reads a swallowed press as 'already at max-out',
and a zoom ladder of 1.34 per step that the game does not use. `map-localiser.ts` measures the pose
instead: the live strip is placed in the stored atlas image by normalised cross-correlation on a
pyramid (16 down to 2 atlas px per cell), the zoom level is a hypothesis scored from the same fit, and
the winning factor is refined by +-4%. The model is `screen = factor * (atlas - origin)`; no centre
term, no banner required. Design: `docs/specs/2026-11-09-registration-localiser-design.md`.

The ladder is a **measurement**, and the measurement is visible in the frames: the label banners are
fixed-size screen art, so two banners' screen distance over their atlas distance is the zoom factor —
1.0 on `max-out.jpg`, 1.48-1.55 on `level-in-1.jpg`, 1.86-2.04 on `center-in-2.jpg`, 2.4 on `max-in`.
`ZOOM_LADDER = [1, 1.52, 1.96, 2.4]` records that; `MAP_ZOOM.stepScale`'s 1.34 stays only so the
legacy path's arithmetic is unchanged. The old confirmation always matched the node icon at 0.69 —
0.45 x 1.5 — which is that ladder, read from the wrong place.

Proven: a frame rendered from the atlas recovers its origin exactly at all four levels (0.988-1.000);
the recorded frames read at level 0 / 2 / 3 (0.81 / 0.76 / 0.74); and the live game, twice —
`ffxi-gcn` located 230,0 at 0.591, re-read level 1 / factor 1.49 (0.452), tapped at 957,278 (icon
0.987 @ 0.67); `vnh` located 230,0, panned 71,0 (gain 1.52), the zoomed frame did not register so the
pose carried forward, tapped 1052,341 (icon 0.981 @ 0.68). Both taps matched the icon at 0.45 x the
live factor.

Two live failures shaped the motion plan, both kept as measurements: a travel that started at max
zoom-in had its pan read as a click and opened the inn (the registration read the level correctly —
level 3, factor 2.35 — it was the *pan* that could not happen there), so the registration now clamps
the zoom out first, re-reading the level after every press; and the stitched atlas matches a zoomed
frame only at 0.45-0.49, so a failed re-read after the zoom-in carries the pose forward and the
confirmation is the check.

Owed and pinned: the atlas stitch is now the weak link (0.59 at max-out, 0.45-0.49 at zoom) and a
lossless re-capture would raise every score — card `t-mw9aqpya-ogv9kf`; the registration path is
selectable but not the default until a 3-5 cycle harness run proves it; and the legacy path still
plans on the 1.34 ladder — card `t-mw9aqpy0-tfzxh7`.

## The centre atlas crop, and why an atlas must be consistent (2026-11-10)

The operator recorded a 1000x1080 live crop of the world map's centre:
`testdata/worldmap/2026-11-10-atlas-center/center.png` (sha256 f1a6db62...). It calibrates against
the stored atlas from its four shared banners alone — they are fixed-size screen art, so their
spacing measures the zoom: **factor 1.535** (the measured ladder's level 1), origin **(338,295)** in
atlas pixels, the four labels agreeing within **10.3 px**. It covers 651x703 atlas px, 22% of the
map.

**Why a rigid insert fails, and what that does not mean.** Measured 2026-11-10: pasting it into
`overview-full.jpg` (masked clear of the HUD and the vignette) lowers every recorded frame — max-out
0.813 to 0.575, level-in-2 0.787 to 0.720, max-in 0.764 to 0.681. The first reading of this — "the
atlas is per zoom" — was wrong (operator, 2026-11-10): the zoom is *handled*, because the localiser
resamples the probe by the hypothesis factor and a template or feature matcher is scale-invariant by
construction. The measured cause is **consistency**: the 2026-11-01 stitch is locally warped — its own
four labels disagree by **10.3 px** — so a rigid insert cannot align anywhere, and that misalignment
alone accounts for the correlation lost. A same-zoom atlas is still the better instrument, but as a
**resolution** optimisation (a level-2 probe resampled by 1.96 to meet a max-out atlas is blurred), not
as a requirement.

So the crop **supports** rather than replaces the stored atlas: it is the first level-1 tile (and the
source that names nine sites the table still lacks), and `overview-full.jpg` stays the max-out atlas.
What an atlas must be is *consistent* with the probe's render and at least as sharp; per-zoom atlases
are the cheap way to guarantee both.

The video reconstruction was attempted in parallel and **dropped** the same night (operator, 2026-11-10:
"we drop the video branch, it is not successful"): the branch `atlas-build-from-video` (three commits,
tip `56a12d8`) carried a 2807x2808 level-2 mosaic built from an 80 s recording, and its own spec recorded
that "the terrain is complete, the registration is not yet exact". The lesson kept: a mosaic has to be
warp-free and its level measured, which is the same requirement the stitch fails and the crops meet
locally.

**A second crop, at level 2 (2026-11-10, not yet committed).** The operator sent an 860x1014 crop of the
same region one zoom in: its two shared banners measure **factor 2.006** (the ladder's 1.96, 2.3% off)
with a 1.4 px perpendicular residual over 594 px (no rotation), origin **(453,279)**, covering 430x507
atlas px. One full strip view at that zoom is 490x551 atlas px, so the crop is slightly smaller than a
view: a tile for a cropped probe, not a standalone atlas. Calibration: `scripts/calibrate-atlas-center.ts` (ffmpeg decode, banner matching via
`findTemplate`); pin: `tests/atlas-center-calibration.test.ts` (the asset's sha256, the transform
against all four banners, and the coverage that says it is not a replacement).

## Run 9 cycles stopped at 0, on the opener, the chest QTE and the heal (2026-11-10)

`WVD_CYCLES=9`, 01:20:19-01:34:41, exit 2, **0 cycles: chests 5 (avg 33.6 s), battles 2 (avg 108.3 s)**, six
escalations (console only, every one timed out at 20 s). Report
`.tmp/runs/2026-11-10-9-cycles/report.json`.

The registration travel did its job, first try: located 160,0 (level 0, 0.561), panned, re-read level 1 /
factor 1.49 (0.457), tapped ffxi-gcn (icon 0.989 @ 0.67), the Dungeon Select row opened, 第三区 was
selected, and the farm floor was reached at 01:22:54. The entry leg is now reliable.

What stopped the farm is downstream of navigation:

- **01:23:53, the battle opener.** `cast 爱丽丝's 左下 opener`, then "the skill panel is not on this frame
  yet; the confirm stays owed"; the screen went **unnamed (confidence 0.20) for 418 ticks** and the first
  escalation fired. One Esc cleared it and the screen was combat (01:24:18) - the confirm never resolved.
- **01:25:23-01:27:52, the chest QTE.** "the chest QTE was not pressed: resolved" fourteen times, then
  "**the chest QTE has had 6 passes on one bar; leaving it to the stall clock**" - card `t-mw8lgbg4-qma2qd`.
- **01:26:10, the heal.** character-page -> quick-heal -> character-page; it **completed** at 01:26:40
  (four verified steps). The 455-tick stall at 01:26:45 is the other half of the problem: no part of a heal
  changes a progress fact, so its minutes count against the loop, and the escalation's fallback opened the
  map. (Corrected 2026-11-10: the earlier line here said the heal left a page open - it did not.)
- **01:27:08, an unreachable chest.** "the chest at 20,4 cannot be walked to (the selection raised no
  自動移動 element); trying once more" - card `t-mw8lgbgo-xdblbn`.
- **01:32-01:34, the cascade.** The exit ran while the farm was still owed chests; "the exit held the loop
  for 110 s; releasing it"; "the harken does not offer the farm floor; backing out with 归还"; Dungeon
  Select; six stuck events in total; the last escalation timed out; `nothing changed for 150 s`. The party
  was left on Dungeon Select.

So the navigation half held and the farm half did not: three separate loops (opener confirm, chest QTE,
heal page) each spend 20 s on an unanswerable question and hand the loop a screen it cannot name, and the
exit then acts on that state. Nothing here is a new defect - the QTE, the unreachable chest and the
harken/归还 walk-out were all pinned - but this is the first run where they compound into a zero-cycle
night, and it puts the order of work in view: the chest QTE and the heal page before any more nav work.

## Run 9 answered, question by question: the opener off, the heal's clock, the chest budget (2026-11-10)

Five operator questions, answered from the run's own log (`.tmp/runs/2026-11-10-9-cycles/console.log`, 231
lines), the six stuck stills and the code. Nothing was re-run to answer them.

**1. The opener is off, and its list is a file.** Which member opens a battle is configuration, not
code (operator rule 2026-11-10): it lives in `config/battle-openers.json`, read by
`src/config/battle-openers.ts`, and `src/actions/battle.ts` no longer carries a member's name — the
legacy autoscript keeps the same setting as data. The switch is `WVD_BATTLE_OPENERS`: `default` loads
the shipped file, any other value is a path, unset/`off` loads none (the default). It ships empty
because run 9 cast 爱丽丝's 左下 opener at a turn whose command phase her row had not reached - the fastest
member is not the configured opener - so the cast was sent into a phase that never opened, its 確定
stayed owed, and the frame went unnamed (0.20) for 418 ticks. With no entry the battle sequence is
untouched and casts nothing (no 自動 off, no slot, no confirm; `policy/battle-sequence.ts` step 2). A
file the operator asked for and the reader cannot use is a refusal (path + reason, printed once) and the
World runs with no cast, never with a half-loaded list. Re-enable by naming the member the measured
order puts first; card `t-mw9jlglv-5pivpl`.

**2. The QTE was never recorded.** `WVD_RECORD_QTE` was off (no `.tmp/record/` exists), so the bar has no
JSONL and no video - only the log's press lines and 14 refusals. What they say: the first bar
(01:25:23-01:25:31) took two presses (790.0 px/s, a probe; then -749.4 px/s - 1 px/s under the 750 probe
gate - planned with delay 98.8 ms, landed `settled=true`, tau 0.0608 s) and four `resolved`; the second
(01:27:29-01:28:04) took ten `resolved` and tripped the six-pass guard twice. `resolved` is the 解除
button reading **dimmed** (`actions/qte.ts`, `if (!reading.enabled) return ... 'resolved'`): the loop
decided every pass was already answered, pressed nothing, and re-entered a bar that was still up. **The
recorder is on by default from today** (`WVD_RECORD_QTE=0` disables; the old `=1` still means on), so
the next chest's bar is on tape whether or not anyone remembers the switch —
`testdata/chest/2026-10-31-loot/qte-run.jsonl` is the shape.

The guard that finished the bar is `QTE_MAX_TRIES_PER_BAR = 6` (`world.ts:419`): `#qteTries` counts
calls to `#timeQte` — one per tick while the chest-qte screen is up — and at six the World stops timing
and hands the bar to the stall clock. A bar that resolves takes one pass, so the cap is right; but a
`resolved` refusal spends a pass too, so six *refusals* exhaust it without a single real press. That is
how run 9's second bar died: ten refusals, two guard trips, one press by luck at 01:28:04.

**3. The heal.** The sequence worked twice (01:25:50-01:26:40 and 01:30:43-01:31:38, four verified steps
each), so the failure is around it, and it is arithmetic:

- the first attempt tapped its card at 01:25:54 and the chest's own `chest-opening` took the next frame;
  the episode suspended correctly, the tap did not land;
- the second attempt (01:28:27) **started while the exit owned the loop**. The leave opened the map at
  01:28:30 (`leaving: opening the map to read this floor`); the card step needs a settled 3D view, nothing
  ever closes the map for a heal, and the map stayed open until 01:30:24. The step waited 90 s and the
  episode died on `deadline` (01:29:57) - not on a missing page. Its clock counts time it cannot act on;
  the battle sequence already excludes blank frames from its own clock (`#visible`), the heal does not;
- the stall that fired at 01:26:45 (455 ticks, 5 s after `healed the party`) shows the other half: no part
  of the heal changes a progress fact (position, floor, chest count), so its minutes accumulate against
  the loop.

The debt re-armed once (`maxAttempts` 2) and the third attempt paid it - which is why the run ended
healed and on Dungeon Select rather than stranded mid-heal.

**4. Chest finding is one frame's word, and the frame can be wrong.** A chest is a 23x22 white line-art
glyph (`CHEST_TEMPLATE`) matched by NCC >= 0.90 at **cell centres on a lattice anchored at the party
chevron** (`findIcons`: `TILE_PX` steps from the chevron, inside a fixed 460..1710 / 140..920 region,
after a "20 lit px" prefilter), and each match becomes `chest@cell` through the readout origin. Two
consequences, both measured today:

- **The same reader, two frames.** On the run's last map
  (`.tmp/runs/2026-11-10-9-cycles/frames/003-wvd-stuck.jpeg`) it returns **six teleports and not one
  template icon**; on the committed FFXI fixture (`testdata/screens/2026-11-03-ffxi-map/map-1920.jpg`) it
  returns two chests plus a stair-door and a harken. Teleport and hazard are **colour blobs** (orchid
  ring, red blob) and never touch the lattice, so they survive exactly the failure that removes every
  chest. The title key drifted on the same frame too: `600004007f3ffe007ffefe0002032200` against the
  site's `000000007f3ffe007ffeff00220bb600` for 第四区-城内2F深处 — about 15 bits of 128, past the 9-bit
  tolerance `isExpectedFloor` allows, so such a frame can also be refused as "not the farm floor" (and
  the E check would skip itself, since it gates on that test).
- **Nothing votes across frames.** `#chestsRemaining` (`world.ts:2152`), `MapRead.chests` (the status
  `chestsLeft`) and the E probe's `chestsShown` all ride one frame's matches, and a frame that misses
  is indistinguishable from an empty floor. On the same open map the parties read a chest at 20,4
  (01:27:07, the move was sent), no chest 1.5 s later (01:27:09, budget 0, the route said exit), and 3
  chests on the read the run ended with (`chestsLeft: 3`).

The E check is the fallback that works: one press (移動至寶箱) reached the chest the tap could not, and the
farm continued. But its "found" is not fed back into the budget, and it is asked once per floor visit
(`#chestProbeDone`), so it cannot find the next chest either.

**5. "The exit ran while chests were still owed."** What that line meant: the exit walked the party out
with `chestsLeft: 3`, i.e. the last map read the loop kept still showed three chests. The chain: a frame
read no chest -> budget 0 -> the route's `dungeon` branch says `exit` -> the arbiter's exit stage claims
the loop -> the E check finds one chest, but the budget stays 0, so the next `dungeon` frame claims the
exit again (01:28:22) -> the exit opens the map and holds the loop 110 s (starving the heal) -> the
escalation's fallback presses F -> out. Once the exit stage is claimed, nothing on the farm side can
cancel it: a chest the exit's own map read shows is not a reason to stop leaving. That is the same
single-frame budget, one level up.

The order of work the run now points at: the QTE's dimmed-button read and its pass accounting, the
heal's deadline (count only frames it can act on, and do not start into another stage's claim), and the
chest observation - then the opener back, on the fastest member.

**The rule the chest work inherits (operator, 2026-11-10).** An action is chosen from the current
observation, and when the observation changes the action changes - **no derived number may outlive the
frame that produced it.** The loop already tries to do that (the route re-decides every tick, the leave
has no cursor), and run 9 broke it in three places: the exit stage keeps the order it claimed, so a chest
read on its own map cannot cancel it; the chest budget survives the map frame that set it, so the 3D view
acts on a number no frame supports; and the E walk's answer never updates the estimate it just disproved.
The fix is not a ledger or a history - it is a trustworthy per-frame read and an owner that yields the
moment the frame contradicts its order.

## P1: the heal owns the frame it acts on, and the exit yields to the debt (2026-11-10)

Branch `feat/heal-owns-the-frame`; the design record is
`docs/specs/2026-11-10-heal-owns-the-frame-design.md`. This is the first piece of the ownership direction
the operator picked after run 9.

The 01:28 window of run 9 is the case it answers. The exit had held a claim since 01:27:09 and opened
the map at 01:28:22; the heal episode started at 01:28:27 on a `dungeon` frame, its card step needed a
settled view, nothing closes a map for a heal, and its wall-clock deadline (90 s) fired one second
before the exit's own 110 s bound released the claim. The heal was not losing a claim fight - it could
not produce the frame it acts on, and its clock counted frames it could never use.

Three changes, one rule each:

- **The map is a frame, not a step.** The episode closes it itself (`mapOpen` → `uncover`: the loop's
  own map toggle, one Esc as the fallback) whatever its cursor holds, with its own waits and retries
  (2 × 2.5 s, then `the map would not close`). The heal may start on the map for the same reason.
- **The deadline is progress on the game's time.** Frames the game owns (a battle, a QTE, the chest
  flow) are not the heal's time, and every send restarts the bound - the battle sequence's blank-frame
  rule, applied to the heal.
- **The exit yields to the debt, and only to a debt it can pay.** `policy/leave.ts`'s
  `leaveWaitsForHeal(screen, healActive, owed)`: the dungeon side (walk view, map, character page)
  waits; the harken, the stairs, town, loading and the world map do not, because the heal cannot be
  paid there (the debt is the next floor's, or `#orientTo` cancels it). The claim site refuses and an
  existing claim releases on its next pump, logged once as `the exit waits for the heal (owed)`.
  **Nothing owed means nothing withheld**: with no debt and no chest, the exit issues exactly as
  before - the E check, then F, proved by `tests/world.test.ts`.

Accepted by `tests/heal-session.test.ts` (the override at any step, its bounded failure, both clocks),
`tests/leave.test.ts` (the gate's table) and `tests/world.test.ts` ("closes a map that is in front of
the heal", "issues the exit when nothing is owed"), with the full suite green after the change.

Deferred, pinned rather than hidden: **P2** (the priority ladder of frame-driven phases, which removes
the claims where they are not needed), **P4** (the game as the chest enumerator, which removes the
single-frame budget), `HealSchedule.abandoned()` (still called only by its test - the next seam), and
the uncover key order (G then Esc) is **not verified live**: the map's open was observed, its close only
via a move. The bounded failure is the safety net, and a live probe should confirm the key.

## P1 live verification: 1 of 3 cycles, and the navigation cascade that ended it (2026-11-10)

`WVD_CYCLES=3`, 22:45:57-23:10:39, exit 2, **1 of 3 cycles: chests 16 (avg 21.7 s), battles 4 (avg 69.4 s)**,
21 stuck events, 7 escalations (console only, all timed out at 20 s). Report
`.tmp/runs/2026-11-10-p1-live-3/`.

What P1 did live:

- **The heal ran 5 episodes, 4 `healed the party` and 1 `over (unverified)` at full health, 0 failures.** The
  22:47:56 episode ran **95 s of wall clock** (a battle suspended it 22:48:33-22:49:22) and did not fail -
  under the old 90 s wall bound it would have died at 22:49:26. That is the progress-clock rule proven live.
- **The exit issued whenever nothing was owed**, three times: the E check found no chest and F went out at
  22:55:53, 23:07:05 and 23:07:28. The gate line (`the exit waits for the heal (owed)`) and the uncover line
  never appeared: the heals were all paid before the exit claimed, and the map never fronted a running heal.
  Both rules remain test-proven only.

Why cycle 2 failed - navigation, not P1. The re-entry selected 第三区-城内2F- at 23:00:18, but the climb landed
off the floor (map at X:21 Y:1, 1 chest, confidence 0.45; `the orientation held the loop for 180 s`); the
escalation's F brought the party back, and on the farm floor the chest at 12,19 could not be walked to twice
(no 自動移動 element), so the map read no reachable chest and the exit ran. At 23:07:41 the F walk met a
battle, the unnamed frame held 408 ticks, one Esc cleared it to harken-menu, 归还 reached Dungeon Select at
23:09:23 - and there the loop idled: the exit's claim had been released at its 110 s bound at 23:09:10, and
nothing re-made it on Dungeon Select (the route says wait there), so two dungeon-select stuck events and the
150 s stall ended the session. The party is on Dungeon Select. Card `t-mwaq0fll-0ic7v1` carries the live
result; the released-claim gap is card `t-mwatvj90-qdef4c`.

The atlas missed every travel again (`the atlas did not register after a zoom-out press`) and the template
search saved each leg - a separate, now reproducible, defect.

## The chest count is the press, not the span (2026-11-10)

The 3-cycle run reported **16 chests** for **4 `opening the chest with` presses** (2 loot claims). The counter
was the chest **span**: `RunStats.observe` counted when the chest screens ended on a "done" screen, and
`combat` and `dungeon-select` are done screens - so a chest the game drew across a battle closed its span
at the battle and counted again at the loot, and a `chest-prompt` the loop walked away from counted once.
The count also feeds the heal's `chestCompleted`, so the phantoms armed extra heals.

Fix (this branch): `RunStats.opened(now)` is the count - the World calls it when the opener panel's press
succeeds (`world.ts`, the `open-chest` panel branch) - and the span only adds the time, and only for a
chest that was opened. One successful press is one chest, as the operator asked. Tests: `tests/stats.test.ts`
(the open, a prompt-only encounter, a battle-interrupted chest, separate opens) and `tests/world.test.ts`
(the heal-after-chest arms through the panel press, not through a loot screen).

## The map is its title and its readout, not its ink (2026-11-10)

The 23:01:08 frame of the live 3-cycle run is the case: the party had climbed to 第四区-城内2F深处-, the
parse returned the right floor key and the readout (X:21 Y:1), and the screen was still refused. The
reason was the one **metric** on this screen: panel white ink **11 534 px** against a 15 000 band floor
(soft 6 000), so the parse's 0.85 was multiplied to **0.42** — under the loop's 0.5 act floor. The
orientation never saw a map, and the escalation's fallback pressed F and walked the party off the floor.

**The operator's rule (2026-11-10) retires the check**: a map is identified by its **floor title** and its
**coordinate readout**. No band, no ink weight for this screen.

The change: `parseImage` carries no metrics (the evidence is `settle(anchors, [])`), the FFXI descriptor
names only the act floor, and `MapPerceiver` no longer asks its site for an ink band. The white-ink
predicate stays — the wall lattice is profiled from it — and `panelInk` stays as a corpus measurement
(the fixtures still pin its counts), but nothing weighs it into the confidence. The fixture that failed
now reads `dungeonmap 0.85` end to end (`scripts/classify-frame.ts`), and `tests/map.test.ts` pins it.

## The map fix held; the cycle boundary did not (2026-11-11, two 3-cycle attempts)

**Attempt 1** (00:11:57-00:15:18, `.tmp/runs/2026-11-11-p1-3-cycles/`): 0 cycles. The atlas missed
(`did not register after a zoom-out press`), the template sweep found 北穿幽冥城 at pan 5 and its tap did not
open the site - the leave-poll timed out with `screen stayed worldmap` (`worldmap.ts:1424`) - the travel
retry never got far, and the stall stop ended the session on `worldmap`.

**Attempt 2** (00:15:44-00:23:55, `.tmp/runs/2026-11-11-p1-3-cycles-b/`): 0 cycles, chests 2, battles 2.
The entry was clean and **the map fix held end to end**: the sweep found the site, 第三区-城内2F- was
selected, and 00:17:26 logged `on the farm floor (000000007f3ffe…); the farm takes over` with no 0.45 read,
no 180 s orientation hold and no fallback F - the exact failure of the night before did not recur. The heal
started at 00:18:14 and **completed at 00:20:22 across a battle and a chest suspension**, then the cycle
boundary failed again on the two known defects: the chest at **12,19** could not be walked to twice (no
自動移動 element) so the floor read as done and the exit ran; the exit's F walk met a battle
(`unknown` 0.20, 376 ticks, one Esc), the harken page offered no farm floor, 归还 landed on Dungeon Select
at 00:23:05 - and there the loop idled (the exit's claim had been released at its 110 s bound at 00:22:28 and
nothing re-made it), 1 307 ticks, and the 150 s stall stopped the session. Cards `t-mwatvj90-qdef4c` (the
released claim on Dungeon Select) and `t-mw8lgbgo-xdblbn` (the 12,19 cell) are what the cycles now wait on.

## The harken's pages are read by their words (2026-11-11)

The exit of 2026-11-11 00:21-00:23 is the case: the F walk arrived at the harken, the arrival was read
`combat` for one tick, and then the page sat **unnamed for 376 ticks** (the blessing view) and, after the
Esc, another **862 ticks** (the floor list) before Dungeon Select appeared. The strip reader reads neither
live view: `归还` scores 0.73 on the live floor list (the selected row is drawn on a light highlight) and
`什么也不做` 0.11 (the row sits on the obelisk's glow); both are under the library's 0.82.

The OCR reads both views exactly, with each line's box:

- blessing: 魔力加护, 玛纳加护, 土攻加护, 什么也不做;
- floor list: 第一区-城外-, 第二区-城内1F-, 第四区-城内2F深处-, 归还, 获得加护, 什么也不做.

**Operator rule (2026-11-11): the words are the solo decider; luma and layout are supporting evidence.**
`perception/harken-page.ts` reads the page band (x 0.24-0.76, y 0.39-0.92) and lets the words name the
screen: `什么也不做` + `归还` -> `harken-menu`; `什么也不做` + a 加护 choice and no `归还` ->
`blessing-choice` (a new ScreenId). The blessing choices are random and change daily, so the loop never
picks by label: it always taps the **first row** (the World's branch, one tap per pace). The OCR is an
**escalation for a frame no cheap screen stands on** (a battle's toggles, a map's title and the town are
their own screens and never pay a process), cached for 2.5 s; the strip library stays as the no-OCR
fallback. The OCR script now returns every line's box, so a word's place is the place to tap.

The combat misread of the harken arrival is now closed by the battle's own anchor (next section).

## The hand-made full atlas is wired, and it reads a live level-2 frame (2026-11-11)

The operator made a full world map by hand (`testdata/worldmap/2026-11-11-level2-hand/world-map.jpg`,
2108x1988). Measured against the live frames:

- It is at the **same pixel scale** as the committed stitch: `level-in-2.jpg` (a live level-2 view)
  registers at factor **1.50**, score **0.699**; the stitch reads the same frame at factor 1.49, score
  0.758. So it is a **bigger, complete atlas at the same scale**, not a higher-resolution one - it
  covers the whole world where the stitch was partial.
- It carries the hand-stitch's HUD debris (the bottom ±/关闭 groups repeated four or five times, the
  map's page arrows, black margins) and its labels are the game's own banners (北穿幽冥城 among them).
  The registration locks at 0.70 anyway; a crop of the bottom band would remove the debris.

Wired: `scripts/extract-worldmap-atlas-full.mjs` -> `src/perception/worldmap-atlas-full.ts` (half-res
luma, sha256 `8904aa76...`), `worldMapAtlasFull()` in the localiser, `WorldMapEnv.localiserAtlas`, and
`WVD_ATLAS=full` in the composition root. Test: `tests/map-localiser.test.ts`, "reads the live level-2
frame with the hand-made full atlas" (factor 1.5, score > 0.6).

Why it matters: the committed stitch is partial, and every live travel since 2026-11-09 has failed at
`the atlas did not register after a zoom-out press`, falling back to a template sweep that needs ~6
minutes (44 pans at ~8 s) against the orientation's 180 s bound - 2026-11-11 01:20-01:23 is the clean
log of that. A complete atlas at the same scale is what the registration needs to place a view
anywhere in the world; whether it also fixes the zoom-out re-read is the next live run's question.

## The full atlas registers the view; the zoom-out re-read still fails (2026-11-11, run paused)

The `WVD_ATLAS=full` run (02:01:47, `.tmp/runs/2026-11-11-full-atlas-3/`) was stopped during the entry, on
the operator's call, to finish this branch. What it showed:

- The **first registration with the full atlas succeeded**: the failure line is `the atlas did not
  register after a zoom-out press`, which the registration branch only prints when the initial read
  *worked* and the re-read after the Q press did not. Coverage was therefore not what the earlier
  misses were failing on.
- The remaining defect is that **zoom-out re-read**: read the view, press Q to clamp the zoom out,
  re-read with a 640 px prior window - and get nothing, on every live travel since 2026-11-09 (card
  `t-mw99g65m-3jm915`). That is the one navigation bug left between the atlas and a reliable entry.
- The template sweep then saved the leg in **~30 s** (02:02:35 -> 02:03:05), selected 第三区-城内2F-, and
  the run entered the dungeon; it was paused there.

## The battle's anchor is its turn-order column (2026-11-11)

Live 2026-11-11 00:21:11: the exit's F walk arrived at the harken and the frame was named `combat` at
confidence 1.0 for ~10 s - no battle existed. The battle reader's only evidence was near-white ink in
the two 60x60 windows at 倍速/自動; the page's obelisk glow lit both, and the page reader defers to any
standing >= 0.5, so the page was never read and the arrival was never named.

The fix is the battle's **positive anchor**: a battle draws its ACTIVE name bar and the stack of
portrait cards down the left edge, and no page, map, town or 3-D view draws anything there but smooth
scenery. `facts.ts` cuts that band (x 0..180, y 40..400) into 8x8 blocks and counts the blocks whose
luma standard deviation clears 22 - detail, not brightness, so a glow cannot fake it. Measured over
the 1920x1080 corpus (detail px, floor 3 000):

| frame | detail px |
| --- | --- |
| the five committed battle frames, both HUD layouts | 4 672-5 696 |
| four battle frames saved during runs | 4 992-6 656 |
| the harken's blessing page and floor list | **0** |
| the map whose walls light the windows, the town, the 3-D view | **0** |
| the revive QTE, Dungeon Select, the inn view | 0-128 |
| the chest opener panel, the battle's skill panel | 768, 5 824 |

`screenStandings` now supports `combat` only when **both** the windows and the column are drawn, and
`battleHudUp` requires the column too (so the party reader, which shares that gate, can no longer read
cards off a page either). The skill panel and the opener clear the column floor and are still not
battles: their windows do not both light.

Proved by tests, red first: `tests/combat.test.ts` pastes a bright 60x60 band over both windows of
`testdata/screens/2026-11-11-harken-blessing/{blessing,floor-list}.jpg` - the frame that named combat
before the change now answers `unknown`, with the standing's support 0 and nothing ruled out - and
`tests/harken-page.test.ts` then reads that same pasted frame as `blessing-choice` (0.95), which is
the live cascade this closes: no combat claim, so the page's OCR runs. Proved with
`vitest run tests/combat.test.ts tests/harken-page.test.ts tests/classification.test.ts
tests/party.test.ts` (31 passed), the consumers `tests/location.test.ts tests/screens-ffxi.test.ts
tests/world.test.ts tests/heal-session.test.ts tests/session.test.ts tests/replay.test.ts` (216
passed), and `tsc --noEmit`.

Still owed on card `t-mwax0ewl-id9grm`: the live half - a farm run whose harken arrival is never named
`combat` (the game has not been driven since the pause).

## The exit's frame is recorded on request, and the chest read is a ±2 px template (2026-11-11)

The 02:38:43 exit (previous sections) had no frame on record: the harness snapshots only when the loop
stops, and that decision was routine. Two things landed here.

**1. `WVD_EXIT_FRAME=1` records the decision frame.** When the farm presses F on the map (the exit),
the World now emits a `wvd.exit-frame` event carrying the **judged frame** - encoded from the verdict's
own pixels (`judgeSnapshot`), not a second capture - as JPEG and lossless PNG, and logs the read
beside it: floor key and title text, the party's cell, every chest cell drawn, the unreachable cells the
route carries, and the chest budget. Off by default (two encodes per exit is a diagnostic's price) and
the F press is identical either way. The harness writes the blobs to `frames/NNN-wvd-exit-frame.*`, so
the next run's exit read is evidence instead of a missing frame. Proved with
`vitest run tests/world.test.ts` (166 passed: the two new tests assert the event and its read with the
switch on, and no event with it off) and `tsc --noEmit`.

**2. The chest observer is a single 22×23 luma template on a ±2 px lattice, and its margin is one
pixel.** `findIcons` (perception/map.ts) steps over cell centres of a 36-px lattice phased on the
party chevron (`cellPhaseX/Y = chevron.x/y`), prefilters each cell for >=20 lit low-saturation px, and
matches the chest template by NCC >= 0.90 within **±2 px** of the centre; the map's red blobs are
hazards, its orchid rings teleports, and the harken/hole/stairs/stair-door have their own templates.
Measured on the saved 02:42:48 farm frame: the chest glyph sits at screen (887, 656) against the
predicted cell centre (889, 656) - **2.0 px off** - so NCC at the cell centre is 0.39, the peak is
0.9648 at the window's edge (dx = -2), and **0.798 at dx = -3, below the 0.90 floor**. One more px of
offset and this chest is not found. The same class is already documented for the stair-door (4.7 px
off its cell, which is why *it* has a wider refined sweep); the chest has no such sweep.

Gaps of the same reader, each a way a real chest is missed: the tight ±2 px window (above); one
template at one scale (the harken has two sizes, the readout digits two scales by floor); the bright
prefilter before the NCC (a chest highlighted, dimmed or drawn on a bright tile can fall out of it, and
the stair-door needed a prefilter bypass for exactly that); the fixed screen region 460..1710 x
140..920; the chevron as the lattice phase (a misplaced chevron shifts every cell); a wrong readout
digit (the icon is found, the cell is wrong - and the route walks somewhere else); and occlusion (a
chest under the party marker, a cursor or a teleport ring fails the NCC). `#parse` refuses the whole
map when the chevron, readout or floor key fail, so the route then reads no chests at all.

Open decision (card `t-mwaq0flr`): the farm takes one map frame's "no chest" as "the floor is done".
The switch now captures the frame; the fix candidate is a settle after `open-map` plus a wider chest
search (the stair-door's refined sweep) or two agreeing reads before the exit is pressed.

## The opener is a fixed slot in production (2026-11-13)

The live 2026-11-13 opener panel needed eleven template fields and one OCR field, and refused itself
when a single 陷阱 numeral went unread (`陷阱发现 85` on 薇薇安娜); the 2.5 s second-OCR window cannot
survive the ~6.8 s call, so the panel stayed up and the chest was lost. The panel's geometry is fixed —
a 2×3 grid of measured cards — so choosing an opener needs **one slot**, not a state read.

**Config.** `worlds.wvd.openerSlot` (default `bottom-middle`): `top-left`, `top-middle`,
`top-right`, `bottom-left`, `bottom-middle`, `bottom-right`. `WVD_OPENER_SLOT` is the harness
override; an invalid id warns and keeps the default. The configured slot is the whole opener policy —
no card-value eligibility, no heart read, no automatic main-character fallback (to use the main
character, name its slot).

**Production.** `src/main.ts` builds the chest perceiver as
`new ChestPerceiver({ openerMode: 'fixed', openerSlot: cfg.openerSlot })`. Fixed mode asks the
panel's own gate (`isOpenerPanel`, exported) and then the configured card's border
(`openerCardPresent`, the parser's own presence test, also exported) — **layout readiness, no value
read**. Only when that card is drawn does the panel answer `chest-open` at confidence 1 with
`opener: { members: [] }` — no 陷阱 field, no heart, no OCR. While the card is still appearing the
answer is `unknown` at 0, so a gate match during the entrance cannot become a tap and over-count the
chest; an undefined or invalid slot id keeps the gate-only `chest-open` (diagnostics), and the
World's invalid-id branch still warns and taps nothing. The cost of the readiness check is that a
card this frame cannot see delays `chest-open` to `unknown` — held by the World's blank settle
window, and the nothing-perceived stop if it persists — instead of tapping blind. The frame is not
decoded twice: the composite hands the perceiver one decoded image (`decodeOnce`), and the fixed
check and any QTE fall-through read that one decode. The World's `#open-chest` resolves the configured slot with
`openerSlotIndex` and taps that card's measured centre under the pacer, counting the chest on
success. The QTE bar and the loot path are unchanged, and a bar frame is still parsed in fixed mode.

**The parser is diagnostic/test-only.** `ChestPerceiver` keeps `openerMode: 'parse'` as its default,
so `parseOpenerDetailed`, its reader seam and the per-panel tier log keep their tests and can diagnose a
recorded panel; the production composition wires none of them, and the farm never reads a member value
for the opener choice. Tests: `tests/opener.test.ts` (the exported gate and card border, fixed
mode's empty panel with no reader or tier call, the configured card erased → `unknown` at 0, the bar
still parsed, parse still the default), `tests/world.test.ts` (the configured `top-right` card tapped
with `chooseOpener` never called; an invalid slot warning without a tap) and
`tests/readers-wiring.test.ts` (the production composition is `'fixed'` and passes the configured
slot).

### 2026-11-14 — the party revive QTE is answered (resume)

Operator ruling: *resume, that's the revive QTE*. The World used to stop on the named revive screen
(revive-qte, the violet ring plus the modal's close X). It now closes that X once per death —
measured at **(1857,1004)** at 1920×1080 on both recorded frames (testdata/battle-2026-11-02/revive-qte.jpg
and the 2026-11-14 20:26 escalation frame) — and carries on. The main character's death still honours
stopOnDeath. Two consecutive frames make a death; one press per death, so a QTE that lingers is not a
tap loop.

### 2026-11-14 — one map frame may not say "this floor has no chest"

Ticket t-mwaq0flr-mbb5c6. Operator ruling: *do not make the judgement on one frame scan — give it
multiple frames over a 3 s span or so, and only then may the module output no chest and the policy
decide the exit*.

**Measured (a 13-cycle soak, .tmp/runs/2026-11-14-soak-99b).** Cycles 8 and 10 recorded `chests 0`
while the other eleven averaged 3.0. Both print the same three lines inside one second:
`open-map took effect`, `on the farm floor (000000007f3ffe007ffeff00220bb600); the farm takes over`,
`leaving: walking to this floor exit with F` — the map was opened, read once, and the floor spent on
that frame. Cycle 8's own exit walk then put a `chest-opening` screen up nine seconds later, so the
floor had a chest the read did not report.

**What changed.** `src/policy/chest-sight.ts` owns the answer: a frame that *draws* a chest is
evidence at once (`chests`), and a floor is only `empty` after `CHEST_SIGHT_HOLD_MS` (3 000 ms) of
consecutive empty reads *and* at least two of them — a tick that took seconds of OCR is one look, not
a span. Before that the sight is `unconfirmed` and no budget is published. The World carries the book
(#chestSightBook) and refuses the route's `exit` intent on a `dungeonmap` frame while the sight is
unconfirmed; the leave, once started, is not held, because it re-opens the map on the way out. The
book is the World's because it is the only component that sees every tick: `CompositePerceiver`
returns at the first recogniser that names the frame, so `MapPerceiver` never sees the frames on
which the map is closed and cannot tell one map-open from the next.

**Cost.** The hold is paid only where the map reads empty — once at the exit the farm ordered, and
once at a doorstep that reads empty. Two log lines say so (`the map reads no chest; holding 3 s…`,
`the map has read no chest for the whole hold (N reads)`).

**Not fixed, still open on the same ticket.** The reader's own misses: `001-wvd-stuck.jpeg` (a fully
drawn farm-floor map) is refused `no-chevron`, and `003-wvd-stuck.jpeg` parses with six teleports and
zero template glyphs while a harken-scale glyph is drawn. The hold keeps the floor while those frames
are unreadable, but a frame that never draws the glyph stays lost.

Tests: `tests/chest-sight.test.ts` (the hold, the span, the read count, the reset on close), and
`tests/world.test.ts` (no exit on one empty frame; a chest drawn 400 ms later is still taken).

### 2026-11-15 — the chest QTE's last resort is the 解除 control

Operator rule: *if the press failed, click the bottom 解除*. The 2026-11-14 night run died on this:
`chest QTE pressed` twice at 23:29:34-35, `the chest QTE has had 6 passes on one bar` at 23:29:36, and
the bar then sat on screen until the stall clock stopped the session at 23:32:37 (`nothing changed for
180 s`, 0 cycles). Nothing else in the loop could move it.

When the spin cap is reached (`QTE_MAX_TRIES_PER_BAR`, 6 passes on one bar) the World now taps the
**解除 control the frame's own read located** (`QteState.button`, e.g. (958,662) on the recorded bar)
once, before leaving the bar to the stall clock — the same harmless fallback the exit uses when F
changes nothing (the 楼梯-门 walk). One tap per bar: the warn flag that already guards the cap guards
the tap too, and the bar leaving the screen clears both.

Tests: `tests/world.test.ts` (six presses, then `tap 958,662` once; a dry run still sends nothing).

### 2026-11-15 — a fade to black is not the main character's death

The greyscale rule that names the death scene (`perception/death.ts`: greyscale, luma 20-140) is also
true of **a fade to black on its way down**. Measured live 2026-11-15 10:32:08 in the 6-cycle test: the
map closed for a walk, the frame dimmed, the World named `main-character-dead` and `stopOnDeath` ended
the run — while the party was unhurt and the game was walking to a chest (the saved frame a moment
later is luma 7.7, and the screen after it is a chest prompt). Two cycles of six were lost to it.

The scene must now hold: `DEATH_FRAMES` (3) consecutive `main-character-dead` frames before the World
escalates or stops, the same shape as the revive QTE's `PARTY_DOWN_FRAMES`. A fade passes through in
a frame or two at the loop's tick rate; the death scene holds until the player acts.

Tests: `tests/world.test.ts` (the question and the stop wait for the third frame; a fade that passes
does not stop, and a dim frame after a named one starts the count over).

### 2026-11-15 — the 解除 click is the second attempt, not the last

Operator rule: *if the press failed, click 解除* — approved to fire earlier after the 15-cycle run
(.tmp/runs/2026-11-15-qte-15b): the key press resolved 34 of 46 chests and the click resolved the
other 12, every one of them followed by `collected the loot card` within 2-7 s. Waiting for the six-
pass cap meant five extra passes on each of those twelve.

`QTE_FALLBACK_AFTER` (2) is now the trigger: after two passes without a resolution the World taps the
control the frame's own read located, once per bar. A bar that ignores the click keeps its passes, and
the spin guard (`QTE_MAX_TRIES_PER_BAR`, 6) still ends it with its one warning. The trap's damage on a
missed pass is accepted (operator: *that's fine if failed*).

Tests: `tests/world.test.ts` (the click after two passes, once per bar; a bar that ignores it still
reaches the spin guard with one warning).

### 2026-11-15 — the level-up page, the screen that stopped the 99-cycle run

The game puts a **LEVEL UP** panel over whatever was up when the party levels: banner top-left, the
member's gains beside it, one X 关闭 at the bottom left. The loop had no reader for it, so it was an
unnamed frame — and it landed in the worst place. Measured on the 99-cycle run (.tmp/runs/
2026-11-15-99, cycles 1-6 then a stop): the cycle-6 rest levelled 薇薇安娜 (54 -> 55), the panel appeared
over the inn, the simplified rest blind-tapped the frame centre 40 times, hit its 90 s bound, the
session escalated three times, Esc closed the panel onto the inn, 离开 returned to town, and the rest
gate never completed — `nothing changed for 180 s` on the town page, 15 chests farmed of 99 cycles
asked. The panel itself was on screen for most of a minute across frames 003-005.

It is now a knowledge-base page (`src/ui/pages.ts`): title band top-left (self 1.000, best
cross-match 0.099 against 选项), exit `X 关闭` at (166, 1003) measured on the saved frame, reachable
because a battle opens it (`opensFrom: 'combat'`; the inn rest shows it too). The existing `ui-menu`
branch and `recoverStep` do the rest — one paced tap, logged, on any frame that carries the banner.

The still is `testdata/screens/2026-11-15-level-up/level-up-1920.jpeg` and `tests/ui-menu.test.ts`
names the page from it. No frame in the recorded run corpus false-positives: the map, town and inn
frames answer null.

### 2026-11-15 — a spent bar is poked blind, and the bar's book lives with the QTE

Operator rule: *if the press budget is all spent, do a blind tap — regardless of state, just press the
bottom, to get over the chest QTE; waste no more time on it.*

The 13:07 hang of the 99-cycle run is the reason. A bar took one press (a probe, `tau=0.0686`); the
press did not disarm it; the button went dimmed; five `resolved` readings took the pass counter from 1
to 6 inside 1.2 s; the loop then pressed nothing for 180 s and the stall clock ended the session. The
comparison of all 34 recorded presses (33 resolved, 1 did not) is in this run's notes: the failure's
speed, delay, round trip, landing error (−11 px) and `tau` all sit inside the successful distribution,
so the miss is a rare sampling event on a 39 px zone at ~900 px/s, not a tuning error — and the loop's
handling of that miss is what cost the run.

**The bar's own book now lives in `src/policy/qte.ts`**, not in the World: `QteBarBook` records the
presses actually fired, whether the second attempt was spent, and when the last blind poke went out;
`nextQteBarStep` answers `press`, `click` (second attempt or spent, with the point) or `wait`. The World
carries the book and executes the step, the way it carries `chest-probe` and `chest-sight`.

Once the presses are spent, `解除` is tapped **blind once a second** — at the frame's own located point
when the parse placed it, otherwise at the measured (960,662) — until the screen moves. A tap on a
disabled button costs nothing; doing nothing cost a run.

Tests: `tests/qte-bar.test.ts` (presses counted, one second attempt, the paced blind poke, the measured
fallback point) and `tests/world.test.ts` (the spin guard now ends in the poke, not the stall clock).

### 2026-11-17 — the walk is the operator's ladder: click first, toggle only as the retry

Operator's ladder, verbatim: *"1. click the door, if no automove label, press R to switch to pointer
mode and press again. 2. if automove, click automove. 3. if not, reopen and try only up to three times.
4. if no, stop and report."*

`automoveToScreen` was pressing `R` **before** every walk, on the 2026-10-24 measurement that a tile
click is ignored in the default mode. `R` is 切换指针模式 — a **toggle** — and the map remembers the
mode, so a walk that opened with it turned the mode *off* every second time: the 99-cycle run shows 57
walks that raised a 自動移動 element and 22 that raised none, and the 22 had nothing wrong with their
cell. The World kept a `pointerMode` belief to avoid that, but the belief is unobservable (the game drops
the mode between walks), so it could be wrong in exactly the case that mattered.

The walk now does, in the ladder's order: a 自動移動 element **already standing** over the cell is
clicked where the game drew it (the previous click raised it and nobody took it); otherwise the glyph is
clicked where the aim re-finds it, in whatever mode the map is in; a click that raised no element gets
`R` and **the same click again**; two clicks and no element is the cell refusing the walk. The World
keeps no pointer-mode state at all.

The **identified-floor memory walk is gone** with it (2026-11-17 ruling, "no computed pixels"): the
World walked to a 楼梯-門 put back from an offset remembered on an earlier frame, and the pixels it named
drifted from the door — `956,155`, `1249,525`, `1071,239` against a door at `960,158` — which is the 83
failed walks in 11 minutes of run 15. `src/policy/map-offset.ts` is deleted with its test, and the exit's
fallback walks only to a door **this frame draws**; a frame that draws none says so and lets the exit
key's failure stand.

A map that draws no 楼梯-門 for the orientation's patience is now closed with `Esc` and opened again by
the policy's own `open-map`, **three times**, and then the session stops with the frame that shows what
was drawn instead ("the map drew no 楼梯-门 after 3 reopens (icons: …)"). That is the ladder's steps 3
and 4; the pointer-toggle recovery it replaces could loop forever, which is what stopped run 16.

Tests: `tests/automove.test.ts` (20 tests, including a label already standing being clicked before the
aim is asked, and no `R` before the first click), `tests/world.test.ts` (the reopen budget and the stop
with evidence; a walk is two calls now), and `tests/map-offset.test.ts` is deleted.


### 2026-11-17 — run 17 stopped in 80 s, and the label was on the screen the whole time

The first run on the ladder (`.tmp/runs/2026-11-17-3c17`) clicked the 楼梯-门 of 第三区-城内2F and the
game raised its 自動移動 label — the frame the walk left in `.tmp/walk-fail/` shows it standing ~90 px
below the door — but the walk reported "the selection raised no 自動移動 element" four times, pressed
`R`, clicked again, failed again, and left the cursor parked on the door. The door then stopped being
read (`icons: harken, hole, chest, chest, hole`), the orientation spent its three reopens and stopped:
*the map drew no 楼梯-门 after 3 reopens*. Moving the cursor off the door with one inert click at
`(60,1040)` made the door read again immediately — the coverage was the cursor and the pill, not the
map.

**The label was inside the search band. The matcher could not see it there.** On that frame the whole
280×180 band scores at most **0.43** for the pill; a 120×120 tile of the same pixels scores **0.89**, and
a 60×60 tile **0.886**. `findTemplate` refines only its four best coarse placements per scale, and a map
of white walls, arrows and doorways outbids a 24-pixel glyph in a wide window. The 2026-11-03 frame is
worse: its pill is the **sixteenth**-best coarse placement of its own tile (0.61 with four, 0.84 with
sixteen).

So `findAutoMoveElement` searches each band in **overlapping 120-px tiles** (a half-tile step keeps a
glyph on a seam whole) and `findTemplate` takes `maxCandidates` (default 4 — the UI templates' value;
the element finder passes 16). The frame of this failure is cut to the door+label region and committed
as `testdata/nav-2026-11-17-stairdoor-pill/pill-below-door.jpg`.

The finder now answers 0.89 on the 2026-11-17 frame, 0.84 on the 2026-11-03 one, 1.0 on the 2026-11-02
one, and `null` on the map that draws no pill. Cost: ~20 ms per tile, ~0.5 s for a band with nothing in
it, ~0.2 s when the pill is there and the scan stops on it.

**Run 18, on the same map and the same task (`.tmp/runs/2026-11-17-3c18`): 3 of 3 cycles, exit 0.**
`chests 7 (avg 15.5 s); battles 4 (avg 7.6 s)`, 9 walks, **0 "could not move"**, 0 reopens, 0 re-aims.
Cycle 1 2m36s (2 chests), cycle 2 1m54s (2 chests), cycle 3 4m14s (3 chests, the exit, the inn rest) —
9 minutes for the run against 80 s of nothing before it.


**Run 19, the same code started from the town instead of the map (`.tmp/runs/2026-11-17-3c19`): 3 of 3
cycles, exit 0.** `chests 7 (avg 15.6 s); battles 2 (avg 19.3 s)`, 9 walks, **0 "could not move"**, 0
reopens — cycle 1 2 chests (one 29.2 s battle), cycle 2 3 chests, cycle 3 2 chests, 10 minutes end to
end. Two consecutive complete runs on the ladder, 14 chests over 18 walks and not one walk failure, is
what the walk was supposed to look like; the runs before it stopped on the walk itself.


### 2026-11-17 07:35 — the soak stopped on a chest deadlock of the loop's own making

Run 99b (`.tmp/runs/2026-11-17-soak-99b`) farmed 11 cycles in 40 minutes (29 chests, 0 failed walks),
then stopped on `nothing changed for 180 s`. The game had done nothing wrong; the loop had locked itself
out of one chest and then stopped *seeing* the screen:

1. **07:31:59** — the 由谁打开? panel appeared on the tick `open-map` was overtaken, and the fixed
   bottom-right card was clicked at `1139,908` on that first frame: the panel is a fade-in, and the
   pacer's two frames are not enough. The panel never answered.
2. **07:32:09** — the click's 10 s wait expired and set the latch *"the opener panel never answered the
   click; not clicking it again until the farm advances"*. The farm advances **through that click**, so
   the latch had no exit: 170 s of `open-chest already changed nothing on this screen` at 10 Hz (~1 700
   lines). The only designed escape is a model answer, and this harness runs console-only: five
   questions, five 15.9 s timeouts, the stall clock.
3. **07:32–07:35** — the screen had returned to the map, and the loop kept observing `chest-open 1.00`.
   All five escalation snapshots classify `dungeonmap 0.85` with the production chain. The stale read is
   also why the latch's clearing rule ("clear when the screen changes") never fired.

**A and B landed (this commit).**

- **A — the panel has to hold.** The fixed-slot tap waits `OPENER_PANEL_HOLD_FRAMES` (4 frames) of the
  panel, one fade longer than the pacer's two. A chosen bound, not a measurement; the panel waits for it.
- **B — one bounded retry.** An unanswered opener click gets the same measured card once more, after the
  panel timeout, and then latches as before. The retry is gated on the **frame having been redrawn**:
  `movedFraction` from `frames/stillness.ts`, whose flicker measurement is 1.3 % for a live scene and
  0 % for a capture repeating its buffer (`FROZEN_FRACTION` 0.3 %). So the retry cannot click into a
  frozen screen — the exact second half of this deadlock.

**C is pinned, not fixed** (`t-mwkt7l0k-0ifmgb`): a read that stops moving is not the screen. That is
the capture-contract change, and it is the one that would have made this deadlock *visible*.

Tests: `tests/world.test.ts` — the fixed slot waits four frames; a live panel gets its one retry and then
the latch; a frozen frame gets no retry and says so.


### 2026-11-18 00:3x — the door template's peak is 2 px wide, and that is why the grid misses it

The question was *"why this regression?"* about run 99c's stop at 23:20 (`the map drew no 楼梯-门 after 3
reopens`). It is not a regression and not a game state: the same map read the door at (13,26) a minute
after the stop, from two cells away.

**Measured (2026-11-03 第四区 frame, 1920×1080):** the door template scores **0.968** at the glyph's own
pixel and **0.000 three pixels away** — the templates are thin white strokes, so the correlation peak is
two or three pixels wide. Consequences, all of them now in the code:

- The grid's coarse gate (`STAIR_DOOR_SEEDS` at cell centre + seed, floor 0.7) only passes when a seed
  happens to land within ~1–2 px of the glyph: a lattice phase a few pixels off hides the door outright.
  That is the 2026-11-03 note ("matched 1.000 offline on a frame the live run read as no stair-door")
  and it is the 23:19 stop.
- A **strided sweep of the panel cannot work** for these glyphs: a 6-px stride steps over the peak (its
  best coarse score on the same frame was 0.43, nowhere near the glyph). A full-resolution sweep of the
  icon window is ~1.2 G operations. The wide-search medicine that fixed the 自動移動 label does **not**
  transfer, because that glyph's peak is smooth.
- **What the repair must be:** a prediction good to a few pixels, then a refine. The atlas already knows
  the floor's door **cell**; the chevron puts that cell on this frame's pixels; one refine over **half a
  cell** (radius 18) absorbs the grid's own phase error. Measured on the 2026-11-03 frame: the prediction
  lands ~5 px from the glyph and the refine returns it within 2 px. Cost: ~6 ms, paid only by a read that
  would otherwise publish "no door" and stop a run.

`repairMissingGlyphs` (perception/map.ts) does that from a table (`REPAIRABLE_GLYPHS`), so another fixed
glyph joins with its template and floor rather than with a new code path. It answers nothing it cannot
prove: no atlas entry for the floor, no chevron, or a refine below the glyph's floor all keep the frame's
"no door". The repair runs before the icons are labelled, so a repaired door is indexed, walked to and
learned back into the atlas like any other.

**Still open (step 2, the contract change):** provenance on the observation (`verified` / `repaired` /
`absent`) and the verify-first-atlas, which is what makes *other* glyph kinds and *other* floors free.
Pinned as `t-mwkt7l0k-0ifmgb`'s successor work; the repair above is the component it needs.

Tests: `tests/map-repair.test.ts` — the door is put back within 2 px from the learned cell; an unlearned
floor, a wrong learned cell and a missing chevron all answer nothing.


### 2026-11-18 21:4x — the map that called itself 由谁打开?, and the latch that had no exit

**Root cause of both 180 s stalls** (2026-11-17 07:35 and 2026-11-18 01:07). Not a frozen capture, not
the game: the **opener gate named a dungeon-map frame `chest-open` at confidence 1.0**, and the loop
then had nothing to do but wait.

The evidence is the loop's own frames. `isOpenerPanel` asks two things of a frame — a dark modal band
and white glyph ink in the title box — and the 第三区-城内2F map satisfies both: its fill is black and its
white lattice runs through the title box (438 px of "ink"). Measured on the 01:07 frame, saved as
`testdata/screens/2026-11-18-map-named-chest-open/map-3f-2f.jpg`: band and ink pass, and four of the six
card borders "present" by accident (`111001`), so even the configured-card readiness check was satisfied.
Every real panel frame carries all six (`111111`, four fixtures).

Why that becomes a stopped run is the second half, and it is the part that matters for every read:

- the click was tapped into a panel that was not there, so nothing answered;
- the opener's latch then said *"not clicking it again until the farm advances"* — and the farm advances
  through that very click, so the loop sent **no action at all** and its wrong read could never be
  contradicted;
- the only designed escape is a model answer, and this harness runs console-only: five questions, five
  16 s timeouts, then the 180 s stall clock.

A read with no corroboration, plus a latch that forbids action, is a deadlock by construction.

**The gate now asks for the title's shape, not just its ink.** The panel's 由谁打开? is glyph strokes —
19 ink rows, no run of ink wider than 8 px — where a lattice is four straight lines: 3 rows, 81-px runs.
Three times the margin on each side, measured on the four panel fixtures and the four map frames that
reach the gate. `TITLE_GLYPH_ROWS_MIN = 8`, `TITLE_RUN_MAX = 24`. The map frame now answers `unknown 0`
straight out of `ChestPerceiver`'s fixed path, and the four real panels still answer `chest-open 1`.

**The latch has an exit now.** When the panel has not answered after its timeout and its one retry, the
loop presses **Esc once** before it latches: the panel's own 返回, the only action left that can change
the screen, so the next frame is the route's to re-claim instead of the stall clock's to end.

**And the retry no longer needs the pixels to move.** A modal is static by nature, so "the frame has not
changed" cannot decide that a click was heard — it is exactly what a panel that ignored a click looks
like. The 01:04 run refused its retry on that ground and had no action left; the retry now goes out
regardless and the log says which frame it went into (`had moved` / `had not moved`).

Tests: `tests/opener.test.ts` (the map frame is refused by the gate and by the fixed path; four panels
still named), `tests/world.test.ts` (the retry fires on a static frame; the second timeout presses Esc
before latching; the prompt's give-up clears with Esc too).


### 2026-11-18 22:1x — the QTE press was never failing; the book was counting decisions

Run 99b (4 cycles, 14 chests) looked like a QTE disaster: **7 presses logged, 7 "the chest QTE press failed 2
times" clicks**, and two bars that needed the six-pass blind poke. Read as "the press never works", it
would have sent us looking at the key, the window or the game.

The log says otherwise. The QTE's own model is `stop_x = markerX + v·delay + v·L + carry`, and every
press records where the marker actually parked:

| v (px/s) | planned zone centre | parked at | error |
| --- | --- | --- | --- |
| −680 | 807 | 804.5 | **−2.5** |
| −759 | 808 | 778.5 | −29.5 |
| +693 | 808 | 858.5 | +50.5 |
| −552 | 1111 | 1082.5 | −28.5 |
| −795 | 808 | 835 | +27 |
| +501 | 1111 | 1124 | +13 |
| −996 | 807.5 | 733.5 | −74 |

Seven hits — the zone is **224 px** wide (`actions/qte.ts`: "at 610 px/s one tick is 61 px of marker
travel, 27 % of a 224 px zone"), so ±112 px. And the pass then ends with `the chest QTE was not pressed:
resolved`, which the same module defines as *"a dimmed 解除 — what our own successful press produces for
the bar's remaining ~3 s"*. The press disarmed every bar.

**What was broken was the count.** `nextQteBarStep` incremented `presses` when it *decided* to press,
before the timing sub-loop ran; the decision the tick after a successful press meets a bar that has
already resolved, so a healthy bar reached `QTE_FALLBACK_AFTER` (2) and tapped 解除 at itself — then the
6-decision guard fired the blind poke on two bars that were already opening. One redundant click and a
few hundred ms per chest, and evidence that made the QTE look broken.

Now: `nextQteBarStep` does not count, `noteQtePress` counts a press **after** the sub-loop sent it, and
`noteQteResolved` starts the book over on a dimmed/gone bar. The fallback click fires only after two
presses the bar ignored, and the spin guard only after six. The click line reads "2 presses spent on
this bar; tapping 解除" instead of "press failed 2 times".

The speeds are worth recording too: the model was fitted on 488/610 px/s bars, live bars measured
880–1280 on 2026-11-07, and tonight's seven ran 501–996 — so a ~1 000 px/s marker is normal for this
game, and `PROBE_SPEED_GATE_PX_PER_S` (750) is the right place for it.

Tests: `tests/qte-bar.test.ts` (a resolved bar spends nothing and is never clicked; decisions that do not
press spend nothing) and `tests/world.test.ts` (the blind poke and the spin guard are reached by real
presses on a bar that stays).


#### Correction (operator, 2026-11-18 22:47) — the zone is not 224 px, and the landing table above judged nothing

The paragraph above called all seven presses "hits" against a **224 px** zone. That number is the *corpus
example* from `policy/qte.ts`'s header, not a model constant, and the operator's rule is that the zone's
width is **set per encounter**: the opener's chest-open state and the chest's hidden difficulty both move
it, from **20 px to 600 px**. The live bar's own recorded case is **39 px** (`perception/chest.ts`: "the
live 2026-10-25 chest with 陷阱解除 43 reads 78 (two 39 px zones)"). So a 74-px landing is *inside* a
224-px zone and *outside* a 39-px one — the table proved nothing, and a −74 px park may well have been a
miss.

What the run could not answer was whether any press landed, because the press line carried only the
target: the zone it was judged against was not in the log. That is fixed:

- `TapPlan` now carries the **zone** it aims at (`contracts.ts` + the spec mirror), the plan's own
  element from this bar's frame — the operator's "measure it on each encounter, compute in each
  encounter".
- `QteTiming` carries `zone`, filled from the plan (or from the zone a predicted landing fell into), and
  the QTE record's `outcome` event carries it too.
- The press line now reads `zone=<width>px <from>..<to> … landed=<true|false>`, where `landed` is the
  park measured against **that** bar's zone. Every future press is auditable from the log alone, and the
  width is the difficulty signal the operator named.

The book fix from the same night (decisions counted as presses) stands on its own: `nextQteBarStep` no
longer counts, `noteQtePress` counts a press that went, `noteQteResolved` starts the book over. But the
claim that "the press disarmed every bar" is withdrawn until a run's log carries the zone and the
landing verdict. The next soak answers it directly: `landed=false` on a 39-px bar is a miss, and the 解除
click that follows is the fallback doing its job — which is what the QTE's own second-attempt rule is for.


### 2026-11-19 — the carry is a distance, not a time: 62 presses, R² 0.01

Operator's question: *is tau constant or varying for each chest open? … can we fit marker speed and tau into a
line or curve?* Fitted from the 62 audited presses of run `.tmp/runs/2026-11-18-soak-99c` (plot:
`.tmp/qte-tau-fit.png`):

| fit | equation | R² |
| --- | --- | --- |
| tau vs \|v\|, linear | tau = 97.9 − 0.0669·\|v\| ms | **0.21** |
| tau vs \|v\|, quadratic | tau = 33.8 + 0.121·\|v\| − 0.00012·\|v\|² ms | **0.25** |
| **v·tau vs \|v\|, linear** | **v·tau = 38.5 − 0.0092·\|v\| px** | **0.01** |

So tau is **not** a function of speed (75–79 % of the variance unexplained; at 600 px/s it ranges 2–116 ms),
and "for this velocity, that tau" is not a prediction the data supports. What *is* stable is the
**distance**: v·tau is flat at a median **33.6 px** (R² 0.01, slope ≈ 0), and both bands agree once
expressed that way (fast: 31 ms × 950 px/s = 29 px; slow: 66 ms × 490 px/s = 33 px). The residual is a fixed
spatial offset in the direction of travel — the marker we read, or the zone centre we aim at, sits ~34 px
from where the game counts it.

**Why the old model over-corrected.** The code carried a *time* and multiplied it by the **current** bar's
speed: `carryPx = v · tau`. Same bar, right by construction; a tau measured on a slower bar applied to a
fast one over-corrects by the speed ratio — the signature of the two *early* misses in that run (banded
presses at 993 and 1 214 px/s landing 65 ms short).

**What landed**

- `policy/qte.ts` `QteCarryBook`: a session's carry **distance**, starting at the measured prior
  `QTE_CARRY_PRIOR_PX = 34` and refitted by `noteQteCarry` from every press — the plan applied `carry`,
  the park returned `rest`, so the truth that press saw was `carry + rest` (along the travel direction),
  folded in at α 0.25 and clamped to ±120 px.
- `actions/qte.ts`: `QteTimingOptions.carryTauS` → `carryPx` (a distance; `planTap` already took one), and a
  **probe now aims with the prior instead of zero** — a zero carry was a guaranteed overshoot of exactly the
  offset. The probe keeps its purpose (the stop band is not trusted before this session has a sample) and
  its park still teaches the book.
- `world.ts`: the book replaces `#qteCarryTauS`, survives chest boundaries (the offset is the game's, not the
  chest's — the per-chest reset is what forced a blind probe on every fast chest), and every press logs
  `carry=<px> errMs=<signed>` beside the zone and the landing, so the next fit is a grep.
- `worlds.wvd.qtePriorCarryTauS` (0.05 s) → `worlds.wvd.qtePriorCarryPx` (34 px), config + spec mirror.

Expected on the same data: the probe's zero-carry presses were 12/19 landed; with a prior carry of 64–70 ms
(= 62–68 px at ~960 px/s) they score 15/19, with no banded press touched. The scatter (±40 px) remains — at
1 000 px/s a ±40 ms jitter is ±40 px against a ~45 px half-zone — so this removes the *systematic* error,
not the noise.

Tests: `tests/qte-bar.test.ts` (the book: prior, the truth a press shows, the clamp, convergence),
`tests/qte.test.ts` (the prior is a distance and does not scale with speed), `tests/qte-loop.test.ts` (the
carry constants restated as distances; a probe plans 116 ms out where a zero carry made it 166),
`tests/world.test.ts` (the book refits from a press and the next call sees it).

### 2026-11-19 23:1x — the run summary counted 34 battles for 4, and 7 chests for 5

Operator: *it cannot be 7 chest and 34 battles in 2 cycles only — the log is mis counting again.* Right, and the
two numbers had two different causes.

**The battles: the mode flickers, and every flip was a battle.** The log's own named screens show **4 battle
spans** (22:54:10–22:54:36 ends at `chest-open`, 22:57:10–22:57:58 at `chest-prompt`, 23:00:21–23:01:35 at
`chest-opening`, 23:03:05 to the stop), and `report.json`'s per-cycle numbers agree (2 + 2). The summary's 34
came from the unfinished third cycle: while a battle animates, the loot card, a heal prompt and the 3-D view
alternate with `combat` for a frame, the mode's two-frame exit rule lets those frames flip it, and `RunStats`
closed and reopened the battle on every flip.

Fixed: a battle interval closes only after **BATTLE_DWELL_TICKS (10) consecutive non-battle ticks** — one
second, far longer than any flicker and far shorter than a battle. A run that stops inside a battle still
reports it (`finish`).

**The chests: one encounter, several presses.** The count is the opener press (operator rule 2026-11-10), and
a trapped chest can draw its 由谁打开? panel again after the QTE, so the World presses the card a second time:
the log has **7 opener presses for 5 chest prompts**, and the 7 was the presses. Fixed: `opened()` counts the
first press of an **encounter**; a second press while the chest's screens are still up only times it.

What this changes for the reader: per-cycle numbers were already right, so the fix is visible in the summary
and in the partial cycle a stop interrupts — the two places an inflated count used to appear.

Tests: `tests/stats.test.ts` — a flickering 30 s battle counts once (and the session's end closes it); the
party leaving really ends it after the dwell; a panel pressed twice for one encounter counts once; a new
chest after leaving the last one still counts.

### 2026-11-25 — the farm walked back to the same chest for twenty minutes

Run `.tmp/runs/2026-11-24-soak-99b` (11 cycles in 58 min, `main` @ `ef546a9`, stopped by the operator's
hotkey at 00:38:08). A battle at 00:16 left two members down; the revive chooser reads as `unknown`
(0.20), the escalation timed out, one Esc cleared it, and the party finished the fight. From 00:18 on,
every chest's `由谁打开?` panel ignored the fixed bottom-right card at 1139,908: click, 10 s, one retry,
10 s, Esc, open the map, walk back to the same chest — **33 passes in twenty minutes**.

Two things made that a deadlock rather than a cost:

- **Every pass counted as progress.** Each pass's walk lands on `chest-prompt`, and entering a chest
  screen is `advanced` in `#measureProgress`, so the stall clock was refreshed every ~35 s and never
  fired. The route re-derived `move` at the same chest pixel every time: the only thing on its skip
  list was a chest the game would not *walk* to.
- **The count was the press, not the chest.** `stats.opened` ran when the tap returned `ok` — the click
  reaching the game, not the panel answering it. `running` said **57 chests** where the eleven finished
  cycles hold **24**; 57 − 24 is exactly the 33 unanswered passes.

The fix is in the loop's book-keeping, and adds no contract shape:

- `#claimedChest` carries **the pixel the route's walk aimed at** into the opener's presses, so a panel
  that never answers is skipped by the same pixel identity the route already uses for chests (2026-11-15).
- `#openerGaveUp` runs on the Esc fallback (the click and its one retry spent): the chest joins
  `RouteState.unreachable`, whose doc in `contracts.ts` and the spec now name both causes — the walk the
  game has no path for, and the panel that never answered the click. The route aims at the next chest, or
  at the exit when none is left.
- **Two chests in a row** whose panel never answers end the session
  (`the opener panel has not answered a click on 2 chests in a row; the party cannot open chests`). It is
  the `ORIENT_TRAVEL_TRIES` shape, and the stop the operator's supervisor policy asks for ("shutdown when
  the farm is hard stuck"). The counter resets on an answered click, so a healthy farm is never one flaky
  chest away from stopping. The tick stops with the session: `#advanceInFlight` returns `#running`.
- The count moved to `#openerClickAnswered` — the card press **answered** by the screen it produces —
  which is what "one successful press is one chest opened" (2026-11-10) meant. The 2026-11-19 note's
  "the count is the opener press" is corrected here.

Tests: `tests/world.test.ts` — the skip (the next walk is the other chest; the failed one is logged by its
pixel), the count (an unanswered click leaves the run at 0, an answered one counts 1), and the stop (the
second chest ends the session with its reason). `pnpm vitest run tests/world.test.ts tests/stats.test.ts
tests/route.test.ts tests/console.test.ts` reports 259 passed and 0 failed, `pnpm typecheck` is clean, and
the full suite ran after the change (AGENTS.md §5, end of task).

**Not fixed here, and not claimed:** the death itself. The revive chooser (`请选择要使用逆转右手的伙伴`)
is still unnamed — it reads `unknown` 0.20 and is cleared with one Esc — so `stopOnDeath` cannot fire on
the multi-dead case. That is the revive module's work (`t-mvy6dvsw-wadn9l`, whose card already records the
multi-dead template). This change bounds what the gap costs: a farm that cannot open chests now stops
within a couple of minutes instead of cycling all night.

## The danger vignette is a party state, and the heal is its licence (2026-12-01)

Card `t-mx4qxwkx-dzzdw6` (the chamber the perceiver read as `unknown` 0.20). The operator gave the
mechanism: while the main character's HP is under the game's floor the whole screen darkens and turns
red, and the only cure is healing the party — once the HP is back the vignette lifts and the frame looks
normal. The frame was never a chamber the template set was missing. It was the farm floor under a
**party state**:

- `screens.ts` gives `dungeon` one evidence, the minimap arrow, and `minimap.ts` tests it absolutely
  (`r>160, g>130, b<110`). On `testdata/screens/2026-12-01-danger/danger-0252.png` the arrow's
  brightest pixel is `(124,115,0)` against `(213,218,1)` on a normal 3-D view — same hue, 0.55 of the
  level, **0 px** against a floor of 8. `dungeon` 0.00, nothing wins, `unknown` 0.20.
- The dimming is the whole frame, the HUD included: the party strip's near-white ink 3 448 px → 394 px
  (p99 224 → 185), the minimap corner above luma 200: 263 px → 0 px.
- The heal's own evidence is Pearson templates, which a gain cannot move: the character page 0.910 at
  gain 0.65–1.00, the 一键恢复 dialog 1.000 throughout. So the episode can verify every step — it just
  cannot name the frame it starts from, and `world.ts` only starts it from a named `dungeon`
  (`mode === 'dungeon'`) or a `character-page`, while the mode was frozen at `chest`.

That is the deadlock of 02:49–02:52 (run `2026-12-01-soak-100/seg-01`): `the exit waits for the heal
(owed)` at 02:49:21, and the frame that would have let it start is the one the state destroys.

**Fix, and its placement (operator: part of the heal module, or a standalone one):** the read is a
standalone perception module, the decision and the cure are the heal's.

| piece | file |
| --- | --- |
| the read: `(r − g) / luma` over each card's HP value band, a percentile threshold, so exposure cancels | `src/perception/party-strip.ts` (new) |
| the door: unnamed + danger + owed + past the lift window | `src/policy/danger.ts` (new) |
| the cure: the CARD step starts on `settled` **or** `danger` | `src/policy/heal-session.ts` |
| the wiring: one branch in the tick, one injected frame read | `src/world.ts`, `src/main.ts` |

No `ScreenId`, no `Observation` change, no `contracts.ts` change. `DANGER_LIFT_MS = 3 000` is the
operator's measurement (the red outlives the heal about that long), so a still-red strip right after a
heal buys no second episode.

The measurements on the committed frames: the marked card 0.249 against 0.038–0.072 on the other five,
and at most 0.022 on the full-health frames (`view.jpg`, `town-0.jpg`). The same frame at 60 % exposure
reads the same — the invariance test found the one real defect in the first cut, an absolute luma floor
that would have hidden the mark under the vignette (0.080 with it, 0.249 without).

Tests: `tests/party-strip.test.ts` (the recorded frame, three negatives, the 60 % exposure copy, the
battle-column refusal), `tests/danger.test.ts` (the four clauses and the lift boundary),
`tests/heal-session.test.ts` (the card from a licensed frame), `tests/world.test.ts` (an unnamed, owed,
dangerous frame heals and never escalates). `pnpm typecheck` clean; the full suite at the end of the
task.

**Still open, and not claimed:** the 3 s lift and the whole path are unproved in the live game. The
acceptance run is `wvd: the heal starts (…) — the frame is unnamed and the party strip carries the
danger ink` → `healed the party` → the next `STATE running | dungeon` with no `wvd.stuck`.


## The danger licence's first run: it fired on a chest lid and opened nothing (2026-12-02 00:31, soak-100c)

The overnight run (`.tmp/runs/2026-12-01-soak-100c`, 13 cycles, 25 chests, 8 battles, stopped by the
operator's hotkey at 00:31:02) exercised the licence twice — and both times on the **wrong frame**.

```
00:28:51 STATE running | combat | battle
00:29:00 the heal starts (battles) — the frame is unnamed and the party strip carries the danger ink
00:29:00 heal step card from unknown (stable 1)
00:29:07 heal step card from unknown (stable 3)        <- the card opened nothing
00:29:07 heal waiting (close): page closing on unknown  <- and the episode walked on to close
...      (12 'page closing on unknown' waits, 2 minutes, nothing named a page)
00:30:01 STATE running | unknown | chest
00:31:02 STATE stopped | unknown | chest | the stop hotkey was pressed
```

`character-page` was **never named** between 00:29:00 and the stop, so the card tap (1009,900) hit a
screen with no strip: the frame was the battle's exit and then the chest's lid animation, and the
first cut's read answered `danger` on it. The same happened at 00:13:49 (that episode ended
`unverified` in 9 s; this one held the loop for two minutes).

Three defects, each measured afterwards on committed frames:

1. **The read had no strip evidence.** The six rects were read on any 1920×1080 frame. On
   `chest/2026-10-24-live-qte/open-04.jpg` (a lid, no HUD) two bands read 0.121 and 0.120 and the
   module answered `danger`. Fix: the strip is *one neutral panel with six bands* — one band in the
   danger red (≥ 0.12), none cold (≥ −0.05), at least one not red (≤ 0.10). The lid's four cold bands
   (−0.10 to −0.12) refuse it; the committed danger frame (0.290 against 0.046–0.069) passes.
2. **One frame was the answer.** The debt arms when the battle ends — exactly when the screen is a
   transition — so the licence was guaranteed to be evaluated on the frame least like the farm view.
   Fix: `DANGER_CONFIRM_FRAMES = 2` (the operator's own 2026-11-14 rule), counted by the World.
3. **A wrong licence did not end.** The card's two taps opened no page and the episode advanced to
   `close`, where it waited for a page that never existed. Fix: a **licensed** episode whose card
   budget is spent without the page ends `failed` (*the licence opened no page*), and the debt re-arms
   on the schedule's own terms.

Tests: `tests/party-strip.test.ts` (the lid, the opening and the QTE bar as negatives),
`tests/danger.test.ts` (the two-frame hold), `tests/heal-session.test.ts` (the revocation). Each was
watched failing against the pre-fix rule before the fix stood: 3 failed / 25 passed with the old rules
restored for one run, 28 passed after.

**Still open:** the live cure. The vignette frame itself has never been captured — the loop snapshots
only on an escalation and this state escalates nothing — so the acceptance run is a session that
reaches the state, logs `the heal starts (…) — … danger ink`, and then `healed the party`.

**Fourth defect, the operator's own reading of the log (2026-12-02): the module fired *during the
battle*.** At 00:29:00 the state machine said `battle` — the run's last named screen was `combat` at
00:28:51 — and an episode started there: a tap into a battle's frames opens nothing, and the loop
cannot leave a battle before the battle ends. The heal belongs *after* it.

Fix: the licence asks the state machine first (`policy/danger.ts` reads `MODAL_MODES` from
`policy/mode.ts`). A battle or a chest refuses the licence until `DANGER_HOLD_MS = 3 000` of the mark
has held `. The hold exists because the mode machine holds a modal mode through unnamed frames by
design: a hard refusal would deadlock the other way round when the vignette is up for minutes. Three
seconds is longer than a battle's animation and its loot/EXP sequence (named frames; the unnamed gap is
under a second) and shorter than the stall clock's first escalation (30 s).

Proved the same way: the two new tests were watched failing with the mode gate removed (2 failed), then
green with it (15 passed in the danger selection), `pnpm typecheck` clean.
