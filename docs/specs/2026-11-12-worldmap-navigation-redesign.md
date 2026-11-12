# World-map navigation — redesign

*Status: design proposal (draft 2, 2026-11-12). A builder check and a technical review are folded in:
Appendix C maps the technical findings to their resolutions, Appendix D the builder questions. Supersedes
the travel half of
[2026-11-01-atlas-travel-design.md](2026-11-01-atlas-travel-design.md) and the tap authority of
[2026-11-09-registration-localiser-design.md](2026-11-09-registration-localiser-design.md); the
registration localiser survives as an **optional estimator**, never as the thing that decides a tap.*

*Code target: wvd-agent, main checkout. The worktree wvd-agent-cursor / branch feat/cursor-control is
evidence only; its src/actions/worldmap-pan.ts must not be merged.*

*Relationship to the records it replaces. The atlas-travel design's measurements (pan at max zoom-out,
drag gain, the label anchors, the tap window, the three zoom levels) remain valid, and its procedure is
superseded by §7-§10. The registration localiser's measured scores and its geometry are kept, but its
role is demoted to a search prior. The contracts document remains binding; this spec's contract deltas
are listed in §11 and §14.2 and land with src/contracts.ts in the same commit.*

---

## 0. The short version

1. The module is unstable because **one uncertain global pose decides everything**: where to pan, which
   zoom to use, and which 180 px window the icon must be found in. The pose is a normalised correlation
   against a hand-stitched atlas that scores 0.45-0.81 live; a bad pose becomes a wrong pan target, a
   wrong icon scale, or a search window that misses an on-screen icon, and the code has no way to tell
   the difference.
2. The module already contains the right authority and does not use it: a site is **its icon plus its
   name banner**, matchable in the frame (src/perception/site-finder.ts). The redesign makes that pair
   the only thing that decides a tap. The atlas and any pose decide **where to look next**, never what
   to press.
3. The module's motion is open-loop or rate-based: a fixed drag gain that is measured at 0.32-2.28,
   small corrections below the gesture threshold, a zoom state counted by presses, and an in-game arrow
   that must be activated, steered and parked. The redesign uses **one small, verified operation per
   step**: a drag whose result is re-measured, a zoom whose level is re-read, a tap that is re-drawn
   and verified, all bounded.
4. The module is one blocking call that takes 45-105 s when it lands, 169 s when it fails, and 306 s
   in one recorded fallback, all inside a 120 s stall clock. The redesign is a **session of
   operations**: each op <= 800 ms, progress reported after every op, a hard budget, and cancellation
   honoured. Phase 2 lifts it into the tick loop so no travel blocks the World.
5. There must be **one path**. Today there are four navigators plus a fifth cursor experiment, behind
   three environment switches, with different constants and different failure vocabularies. The
   redesign deletes all but the new one.

The acceptance target is stated in §15: 25 consecutive live travels (25/25 succeed, at least 23 on the
first attempt), every tap backed by a pair match, p95 <= 30 s, zero navigation-caused stall stops.

---

## 1. The ask, made precise

Given

- **the current world-map frame** (1920x1080 client, as delivered by the capture path);
- **the target site's template** — its icon art and its name banner ("icon + name"), not merely an id;
- **a full atlas of the world map**, with the sites' coordinates and the zoom geometry;

the World shall output a sequence of **input operations** (drag, key, tap, wait) that moves the target
into the tappable area, taps it, and confirms that the game left the world map for the expected screen.

Three consequences follow, and they are the spine of this design:

1. The **frame is the authority** for what is on screen and where it is drawn. The atlas is a prior
   that says where to look. It is not evidence that a thing is at a pixel.
2. **A tap is a claim about a specific pixel.** That claim must be backed by a match in the frame that
   the tap follows — the target's icon at the level's scale, with its name banner beside it. If the
   pair is not matched, there is no tap.
3. **Navigation is a sequence, not a function.** A travel is a bounded state machine whose steps are
   individually observable, verifiable and cancellable. "The map disappeared" is not success; "the map
   disappeared into the expected screen after a pair-confirmed tap" is.

---

## 2. What exists today

### 2.1 The code map

| Concern | Where | Notes |
| --- | --- | --- |
| Task step travel | src/tasks/steps.ts:235-239 (blocking) and :468-473 (per-tick) -> src/tasks/runner.ts:46-67 | Binds env.travel with **atlas:true only** (:62, :66); WVD_LOCALISER, WVD_ATLAS, WVD_NAV and focus never reach a task travel |
| Orient / leave travel | src/main.ts:400-425 -> src/world.ts:207, :3817, :3956 | Second binding, different env; whole travel retried twice (:378) with a 20 s settle (:550) |
| Travel router | src/actions/worldmap.ts:1314-1423 | dungeon-select -> selectDungeon; senses (opt-in); atlas (default); template spiral fallback |
| Atlas navigator | src/actions/worldmap.ts:908-1186 | anchor-or-clamp locate, plan, pan, zoom, confirm, tap |
| Registration navigator | src/actions/worldmap.ts:944-1009, :1127-1148 + src/perception/map-localiser.ts:178-239 | pose from normalised correlation on a pyramid, level as a hypothesis, zoom-out must lower the level |
| Senses navigator | src/actions/worldmap.ts:1219-1312 + src/actions/map-travel.ts:62-90 | find icon+name, tap, fixed swipe, 30 s budget; opt-in only |
| Template spiral | src/actions/worldmap.ts:1366-1422 | 3 zoom-outs, 8 template drags (44 drags in the test), 2 zoom-ins |
| Cursor/arrow pan | wvd-agent-cursor src/actions/worldmap-pan.ts (branch only) | WASD holds steer the in-game white arrow to a panel edge, which pans the map |
| Atlas data | src/perception/worldmap-atlas.ts (1360x1496 stitch), worldmap-atlas-full.ts (2108x1988 hand atlas) | Two atlases, two coordinate extents, one site table measured in the stitch frame |
| Site templates | src/perception/locations.ts, location-templates.ts, site-art.ts | Legacy 900x1600 mobile art, cropped to 68.7 % for the icon; captured art exists for two sites at two levels |
| Site pair finder | src/perception/site-finder.ts | The icon+title rule, currently used only by the opt-in senses path |
| Input primitives | src/engine/gestures.mjs, win32-native.mjs | 60 ms press, 500 ms max hold, 1..500 ms drag at 10 ms cadence, foreground guard |
| World loop | src/world.ts (orientation :3948, leave :3817) | Blocking call; ORIENT_DEADLINE_MS = 180 000 (:491); stallStopSeconds default 120 (src/config.ts:97) |

### 2.2 The gates that shape the behaviour

The important ones (all measured, or declared and tested):

- Pan convergence 40 px/axis (src/actions/worldmap.ts:2, :1051); confirmation window 180 px (:498-502).
- Zoom ladder used for planning: 1.34 per step (src/perception/worldmap-atlas.ts:30-43); measured
  ladder: [1, 1.52, 2.4] (:43). The source's fourth 1.96 entry is a recorded animation frame, not a
  zoom level: the game exposes three levels (operator, 2026-11-12; M2 re-measures). The file itself
  records that the legacy projection is wrong at
  every level >= 1, and that live icon matches sit at 0.45 x 1.5 = 0.67-0.69, never at the planned
  scale.
- Registration floor 0.45 (:436), below a character page's false positive at 0.507 (registration
  design §5).
- Template search: 44 drags of 400 px (src/actions/worldmap.ts:168-178; pinned by
  tests/worldmap-action.test.ts:253), while the max-zoom-out pan range is about 400x416 px.
- Zoom-out clamp: up to 8 Q presses, verified only by "two strip signatures are similar"
  (src/actions/worldmap.ts:677-695); clamp to the north-west corner: 8 blind drags (:702-725).
- Senses level reset: 3 x Q + 1 x E press counts with fixed sleeps (:1227-1232). Its level-repair keys
  are inverted (:1194-1195 vs :1256-1263).
- Arrival is "screen is no longer worldmap" (:1183, :1310, :1434, :1455, :1503) — any screen counts.
- 1920x1080 is hard-wired in every band (MAP_STRIP, MAP_AREA, TOWN_ICON_BAND, SAFE_INSET,
  SWIPE_VECTORS, ...); nothing validates the client size at startup.

---

## 3. Evidence: what works, what fails, and why it fails

### 3.1 What works

These are not opinions; each ran live:

- Opening the map from town: world-map icon matched at 0.975 (scale 0.66) and the map opened; the
  panel-up case is handled by the chevron (0.955).
- Opening from Dungeon Select: the fixed row hit point (1100,666) opened the map.
- Pair detection: the site finder matches an icon and its own title on synthetic frames, and the
  senses path pinned the level and found sites live.
- Tapping a matched node: registration travel tapped ffxi-gcn at 957,278 (icon 0.987 at 0.67) and
  vnh at 1052,341 (icon 0.981 at 0.68), both "ok" on 2026-11-09; the map left into Dungeon Select.
- Dragging the map: after the engine was fixed to emit pointer-motion events, a 100 px drag moved
  the view about 205 px (pan gain 2.05 measured), and live atlas travels pan with drags.
- Entry end to end: the 2026-11-10 9-cycle run reached the farm floor at 01:22:54; the 2026-11-09
  5-cycle run completed two cycles including exit, rest and re-entry.

So the sub-systems are individually capable. The instability is in what decides, and in how the
decisions compose.

### 3.2 What fails, classified, with numbers

**A. The atlas pose is not reliably measurable.** Live registration scores on the recorded frames are
0.735-0.814 at the levels where it works, 0.49-0.54 on the stitch's weak level, and 0.45-0.49 on the
zoomed live frames; a character page scores 0.507. The localiser's floor (0.45) cannot separate a map
from a page; the screen reader is doing the safety, and the pose can be wrong while "confident enough".
The compressed status statement is exact, but it must be read narrowly: "the atlas did not register
after a zoom-out press" appeared on **6/6 live attempts that needed a zoom-out press** (both successful
opening reads opened already at level 0); the 5-cycle failure on 2026-11-09 was the **anchor** path.
The fallback then needed about 6-8 minutes (44 pans at ~8-11 s each) against the orientation's 180 s
bound.

**B. The atlas data itself is not consistent enough to be a coordinate authority.** The 2026-11-01
stitch's own banners disagree by 10.3 px; inserting a rigid crop of the live centre lowered every
recorded score (0.813 -> 0.575 at max-out). The hand-made full atlas is 2108x1988 where the stitch is
1360x1496, and carries HUD debris and black margins; it registers a live level-2 frame at factor 1.50
(score 0.699), but the site table is still expressed in the stitch's frame and the pan bounds are still
WORLD_MAP_SIZE = 1360x1496. The world extent, the atlas origin and the site coordinates have never
been reconciled in one document.

**C. The search window is anchored on an uncertain projection; the tap itself is the matched icon.**
The committed code does **not** tap the projection: confirmAt returns the matched icon's centre and the
tap uses that centre (worldmap.ts:818-833, :1177; the default is confirm 'icon' at :935; only
confirm 'none' at :819 taps the projection). The defect is on the input side of that match: the icon
is searched only inside a +-180 px window around the projected aim. On the anchor path the aim is
always ATLAS_AIM by construction (offsetThatAims solves for it); on the registration path it is the
measured pose projection. A scale/level/pose error larger than the window therefore turns an on-screen
target into a **false negative** (location-not-found) even when the icon is 200 px away; a look-alike
glyph inside the window is a separate false-positive risk. The first prediction formula was 250-280 px
off (commit 94171b7), and the cursor branch's harness had to add a "banner preferred over registration
above 100 px disagreement" rule because the two locators disagreed at the map corner. The redesign's
fix is the same (global search + pair); only the failure class is stated correctly here.

**D. The zoom state is a press count.** Planning uses 1.34^level while the game uses the measured
ladder; the registration path reads the level but requires the Q press to lower it, and the cursor
branch could not even establish which key lowers it ("E is the lowering key per the guide but its
presses did not lower the level; try Q as well"). Senses resets "level 1" with three Q and one E and
fixed sleeps. A swallowed key is indistinguishable from a clamp in the anchor path (the signature
check cannot tell "nothing changed" from "already at the clamp"); zoomInOneStep returns ok after three
attempts even when every press changed nothing.

**E. The pan is open-loop.** The pan loop divides the remaining atlas distance by a gain that ranges
0.32-2.28 across live runs, clamps each drag to 320 px, and only updates the gain when the measured
movement is >= 4 px and the view is not at an edge. The final small corrections fall below the drag
gesture's effective threshold, which is how the live loop limit-cycled at +15/-2/+14/-13. A drag that
starts on an icon is read as a click (live: the pan opened the inn), a drag that starts on the black
pillar is ignored, and a drag at max zoom-in is ignored. The 44-drag spiral sweeps 3200 x 1600 px over
a 400 x 416 px pan range: 8x the reachable map, each drag costing ~550 ms plus a capture.

**F. The cursor/arrow pan line fails at the first hurdle and never recovers.** The branch logged 105
live trials of the time-based arrow pan (37 runs, 3 trials each):

| outcome | trials |
| --- | --- |
| marked ok AND the map actually closed | 1 |
| marked ok, map still open (the tap did not take) | 11 |
| map closed but the pose read failed (not counted as success) | 1 |
| no-pose | 29 |
| site-not-found | 27 |
| no-move | 18 |
| refused | 11 |
| no-arrow | 7 |
| **total** | **105** |

That is a 1/105 arrival rate. The failures are not one bug: the pose is read in 1.65 s while the pan
moves ~0.25 atlas px/ms (a full read is longer than the distance it is meant to control), the arrow
must be woken by a click that also moves it and sometimes disables WASD, it clamps at the panel edges
(479/1465/11/1064), the park's steering time is not the requested pan time (a 180 px request overshot
to -254), and world boundaries read as "no move". The branch's own design document says it: the read
is the bottleneck. The right conclusion is the opposite of "more cursor": the map's drag is the
direct, measurable channel; the arrow is a second unobserved state.

**G. The leg is one blocking call.** Successful travels in the run logs take 45-105 s (atlas-driven
legs: 5-cycle 09:59:14 -> 10:01:00 = 106 s and 10:12:49 -> 10:14:23 = 94 s; 9-cycle 01:20:30 ->
01:22:00 = 90 s; the fastest recorded landing is 47 s). The failing 5-cycle leg spent 169 s before
returning, longer than the 150 s the session had already used on the stall clock; one fallback spent
306 s. No tick runs during the travel, so progress cannot be marked, a stop is delayed by
seconds, and the World's retry only starts after the failure has already outlived the watchdog.

**H. The fallbacks hide the first failure.** Senses failure is logged and the atlas path then runs on
the same mutated view; the atlas failure falls back to the 44-drag spiral; the orientation retries the
whole travel twice and then settles 20 s. The caller sees one of five reasons, and the log loses which
sub-path produced it. The confidence fields that exist (SiteCandidate.confidence, MapSenses.site's
confidence) are ignored at the tap (src/actions/map-travel.ts:75-79).

**I. The arrival test cannot detect a wrong destination.** "Screen != worldmap" accepts a loading
fade, a town, a Dungeon Select screen, or the wrong node's page. A tap that opens the inn is a
"successful travel". The task's next step then fails somewhere else, and the navigation leg is
recorded as fine.

**J. End to end: the first leg mostly lands; the recovery does not.** The 2026-11-12 forensics over
48 recorded harness runs and 105 arrow-pan trials says it precisely:

- 6 of 8 first travel legs with a recorded outcome since 2026-11-09 reached Dungeon Select, in 45-105 s;
- the registration first read succeeds on 8/10 live attempts, but whenever the opening view is zoomed
  in, the zoom-out re-read fails 6/6 and the atlas path aborts;
- the fallback (44-drag spiral) costs 47-306 s; two runs died on the map and the 5-cycle run died on
  its 5th travel after 169 s;
- 2 of 48 recorded harness runs completed their target cycles; 1 of 13 since 2026-11-09.

The map is not the thing that changes between success and failure. The difference is whether a
recovery step is needed, and whether the recovery fits inside the supervising clock. That is why the
redesign treats recovery as the design target, not an afterthought: a bounded coverage walk, per-op
verification, and a budget smaller than the stall stop.

### 3.3 The geometry inconsistency, in arithmetic

There are two conventions alive in the same repository:

- **P (top-left)** — src/perception/map-localiser.ts:64-74: pose.origin is "the atlas point the
  strip's top-left shows"; screen = MAP_STRIP.origin + f * (atlas - P).
- **q (max-out offset)** — src/actions/worldmap.ts:556-616: offset is the atlas offset at max zoom out;
  placementAt uses the strip centre: strip = C + f * (atlas - q - C).

They are related by P = q + C * (1 - 1/f). At the measured level 1 (f = 1.52) with C = (480,540), that
is (164.2,184.7) atlas px; at level 2 (f = 2.4) it is (280,315) px. Any code that adds C to a P, or
treats a P as a q, is wrong by exactly that amount. The live 146 px miss is not a committed
measurement: three mechanisms reach that size (a non-centre zoom anchor, a full-atlas frame term, or
this convention once at f about 1.4), and they must be resolved by measurement (§16 M1/M2), not by
choosing the number that fits.

A second, larger instance: the hand-made full atlas is **not in the site table's frame**. Measured
against the committed stitch it is 4/3 finer with the world origin at hand px (36,-5):
handPx = (4/3)*committedPx + (36,-5). register() removes only the centre term, so a full-atlas pose
combined with a committed-frame site predicts the site at the wrong point:
E = f*(committedPx - handPx) = f*(a/3 + (36,-5)). For ffxi-gcn a = (708,365) that is **(272,117) px
at f=1 and (413,177) px at f=1.52** — outside the ±180 px confirmation window in x. (The earlier form
(0.25*a + (27,-3.75)) is the formula for a hand-frame coordinate; plugging the committed coordinate
into it understates the error by the 4/3 factor.) The 2026-11-11 full-atlas run died earlier at the
zoom-out re-read, so this has not surfaced as a confirmation failure, but it is a guaranteed one. The
status line that calls the full atlas "the same pixel scale" is contradicted by the measurement;
tests/map-localiser.test.ts:97-107 only asserts a score.

The cursor branch reproduces the convention bug in a new place: worldmap-pan.ts:305 computes the view
centre as pose.origin + viewCentre (the q form), while :405 computes the predicted screen point as
480 + factor * (target - origin) (the P form). The harness that feeds it converts banner offsets to P
with C(1 - 1/f) at :79, proving both conventions are in use. One file, two meanings of "origin".

A third: WORLD_MAP_SIZE and the pan bounds are the stitch's 1360x1496, while the localiser may be
handed the full 2108x1988 atlas; offsetThatAimsLevel clamps a full-atlas pose to the stitch's pan
range. A fourth: the zoom ladder 1.34 vs [1,1.52,2.4].

**Rule for the redesign: one pose type, one documented convention, one helper module, one ladder.**
Section 10 fixes it and gives round-trip tests.

### 3.4 What the evidence does NOT say

- It does not say the game cannot be navigated reliably; the matching, tapping and dragging have all
  worked, and the entry leg was called reliable on 2026-11-10 before the atlas regressed.
- It does not say the atlas is useless; it says a normalised correlation over a hand stitch is not
  precise enough to be the tap authority. It is precise enough to say which side of the map to pan to.
- It does not say the identity pair is unproven; the opt-in senses path proved it, and the live
  registration taps that succeeded did so by matching the icon, not by the coordinate.

---

## 4. Diagnosis: why it works, but is unstable

The module is a chain of decisions, and every link currently takes the uncertain output of the
previous link as if it were a fact.

| Layer | What it decides | Current input | Error | Consequence |
| --- | --- | --- | --- | --- |
| Identity | which site | atlas id -> coordinate, then icon in a window | wrong if the pose is wrong | fail to find, or tap a neighbour |
| Pose | where the view is | NCC on a stitched atlas, floor 0.45 | 10-300 px, level misreads | wrong pan target, wrong icon scale |
| Level | which zoom | press count / NCC hypothesis | one step = 1.52x, not 1.34 | icon scale wrong, tap misses |
| Motion | how to move | open-loop drag with learned gain | gain 0.32-2.28, dead zones, boundaries | non-convergence, overshoot |
| Timing | when to move | fixed settles, blocking call | swallowed presses, long legs | stall stop, stop races |
| Verification | did it work | "map disappeared" / signature changed | wrong-screen and swallowed-tap both pass | silent corruption, retries |
| Composition | what to try next | 4 navigators + config flags + fallbacks | overlapping budgets, hidden failures | no one owns the outcome |

The instability is the product of three structural choices:

1. **The tap is downstream of the pose.** One uncertain estimate is multiplied through identity,
   level, and motion. The frame already contains exact evidence (the icon and the title at their
   drawn positions); the design does not let that evidence decide the tap.
2. **The control loop is open.** Pan and zoom are commanded by arithmetic and checked only by coarse
   signatures; the only closed-loop signal is "did the map close", which is one bit at the end.
3. **The leg is a monolith.** One function owns 15-40 decisions and 90-169 s; when it fails, the
   failure is a reason string, not a state from which the World can recover.

The 2026-11-12 forensics ranks the causes by the evidence that separates them from symptoms:

| # | Cause | The evidence that it is the cause | Design response |
| --- | --- | --- | --- |
| 1 | Input is sent but the game's reaction is not acknowledged | the same press works after a re-read (tap retry, the harken's second 归还); 310 arrow wakes and 9 zoom presses with no level change are the same fact | every op has a postcondition read; a swallowed press is a typed state, not a retry loop |
| 2 | The recovery is a blocking composite longer than the clock supervising it | legs land in 45-105 s when no recovery runs; 47-306 s and two map deaths when it does; 44 pans x 11 s vs a 180 s bound | bounded coverage walk; per-op budget below the stall clock; progress events |
| 3 | Coordinate/unit drift between pose, offset, level and rate | deterministic bias: pan centre off (164,185) px at L1, (280,315) at L2; planning level 2.99 for factor 2.4; the rate fallback scales by factor instead of 1/factor | one geometry module, one measured ladder, typed conversions (§10) |
| 4 | Perception confidence sits on its floor exactly where navigation happens | scores bimodal (0.59-0.81 map, 0.45-0.54 weak level, 0.38-0.62 corner); the same 0.561 pose is accepted then a 0.457 re-read refused | detection decides the tap; registration only a prior; no score-only gate can approve a tap |
| 5 | The zoom level is not authoritative, and clickability depends on it | the same node taps at L1 (0.98-0.99) and nothing at max-out; three components assume different levels | level measured from the frame; tap at exactly level 1 (§9.3) |

The redesign fixes the structure, not the constants:

- **Detection decides the tap; the atlas decides the search.**
- **Every operation is a small step with a measured postcondition.**
- **The leg is a bounded state machine with typed states and events.**
- **One path, one geometry, one data catalogue.**

---

## 5. Goals, non-goals, anti-goals

### Goals

- G1. Travel to any catalogued site (town, village, dungeon) from any world-map state (open at any
  pan and zoom, or open it from town / Dungeon Select), and enter it.
- G2. Every tap is backed by the target's icon+name match in the frame it was issued on; no tap
  without a detection.
- G3. A failure is a typed state (not-found / target-not-confirmed / input-refused / input-ignored /
  unexpected-arrival / budget), with the evidence that produced it; no silent fallback from one
  navigator to another.
- G4. The leg is bounded: <= 90 s hard budget. An op (one primitive plus its settle) is <= 800 ms; a
  step's postcondition poll is bounded by its phase budget and abort-checked between polls.
  Cancellation is checked before every op.
- G5. Observable: console log lines plus a replayable trace in Phase 1; a dedicated sampled nav log
  kind in Phase 3. A dedicated WebUI travel view is out of scope unless the operator asks for it.
- G6. One implementation, one coordinate system, one template catalogue, one failure vocabulary.
- G7. The module is testable without the game: synthetic world + recorded frames + fake actuator.

### Non-goals

- Finding a site that has no catalogue entry (the catalogue is the world's vocabulary).
- Reading Chinese labels with OCR at run time; the name templates are committed data (OCR is allowed
  in the offline catalogue build).
- Driving floor selection differently: the task's next travel step (selectDungeon) stays as it is,
  improved only where this spec says.
- Reworking the engine's input primitives (press durations, drag gesture, foreground guard). This
  spec uses them as they are; §16 lists the two input measurements it still needs.
- Changing the game window size, DPI, or capture path; the module asserts 1920x1080 and refuses
  rather than guessing.

### Anti-goals

- A second cursor module or a hardware input device for this problem.
- A per-run calibration dance the operator has to watch (the atlas and templates are validated
  offline; runtime calibration is only what a single frame can prove).
- A model call inside the loop. The model remains an escalation.
- "Best effort" taps: a tap with no pair match, a tap at a coordinate, or a tap repeated blindly at the
  same point.

---

## 6. Approaches considered

### A. Patch the current atlas path in place

Fix the ladder to the measured one, fix the two conventions, raise the registration floor, add a
retry to the registration re-read, widen the icon scale bank, shorten the spiral budget.

*Trade-off:* cheapest, but it keeps the chain "pose -> plan -> project -> confirm". Every fixed gate
still passes a wrong pose through a different window, and the four-path structure stays. The branch's
last 30 commits are this approach, one symptom per commit. **Rejected as the main plan.**

### B. Target-first navigator with an atlas-guided search (chosen)

The frame's icon+name pair decides identity and tap point. The atlas/pose produce only a **search
prior** (which view to look at) and a **pan plan** (which way to drag). Search is a bounded coverage
walk with a coverage proof, not a pose trust. Ops are small and verified; the leg is a state machine.

*Trade-off:* a real rewrite of the travel module (~1,200 lines replaced by ~1,000 lines, mostly pure)
and a data build (atlas + catalogue). It does not need a better localiser, a new input backend, or a
different game screen. It removes the classes of failure in §3 rather than tuning them. **Recommended.**

### C. Full visual servo / SLAM (LKMapTools shape)

A dense 2-DOF pose (or 3-DOF with rotation) tracked every frame, driving pan and zoom as a servo;
atlas registration every tick; the tap projected from the fitted pose.

*Trade-off:* the most "robotic" answer, but the map is static, does not rotate, is 1.4 screens wide,
and the localiser's live scores (0.45-0.81) and 1.65 s read time do not support servoing at 10 Hz.
It also still needs the detection to identify the site. More machinery for no error term that matters:
the tap error comes from the atlas fit, which is the weak part. **Rejected for now;** its good idea
(measure, don't count) is kept inside the ops.

### D. The arrow / cursor pan

The branch's parked in-game arrow (WASD) drives the edge pan at a measured rate; a 100-200 ms loop
re-places the arrow.

*Trade-off:* documented in the branch design; measured 1/105 live arrivals (§3.2F), a 1.65 s pose read
against a 0.25 atlas px/ms pan, a stateful arrow that needs activation and clamps, and no way to know a
boundary from a swallowed input. **Rejected.** The drag is the map's direct channel; the arrow is a
second moving object to observe. Keep W/A/S/D for the 3-D view only.

---

## 7. The module: boundary, contracts, and the operation vocabulary

### 7.1 Where it sits

    World / task step
      -> TravelSession (new: src/navigation/worldmap/session.ts)
           observe(frame) -> WorldMapView                 (pure perception)
           next(view, state) -> NavOpEnvelope | Done | Failed   (pure planner)
      -> OpExecutor (new: src/navigation/worldmap/execute.ts)
           actuator.drag / holdKey / tap; settle; re-capture; emit events
      -> EntryFlow (new: src/navigation/worldmap/entry.ts)
           the ENSURE_MAP phase: measured controls, emits tap/key/wait ops
      -> capture + screen reader (existing)

The World owns time, focus, cancellation and the stall clock. The session owns decisions. The executor
owns the primitives. Nothing in the session touches Win32 or waits on the network.

### 7.2 Types (proposed; they live in src/navigation/worldmap/contract.ts)

~~~ts
type ZoomLevel = 0 | 1 | 2;   // 0 = max zoom-out, 2 = max zoom-in (operator naming)

/** One atlas coordinate system, documented in §10. Atlas px, origin = atlas content top-left. */
interface Pose {
  /** The atlas point drawn at MAP_STRIP's top-left corner (P in §10). */
  origin: Point;
  level: ZoomLevel;
  /** Measured factor of the level: 1, 1.52 or 2.4 (refined +-4 %). */
  factor: number;
  /** 0..1. Evidence quality, for logs and for choosing a prior, never for a tap. */
  score: number;
  by: 'pair' | 'landmark' | 'registration';
}

/** The target's evidence in one frame. tapPoint is non-null only when identity is proven. */
interface PairMatch {
  icon: { at: Point; score: number; scale: number } | null;
  name: { at: Point; score: number } | null;
  tapPoint: Point | null;
  confidence: number;
  /** The level inferred from the icon scale, when the icon matched. */
  level: ZoomLevel | null;
}

interface Landmark {
  id: string;
  /** The atlas coordinate of the site's icon; the detection supplies the screen point. */
  atlas: Point;
  at: Point;
  score: number;
  level: ZoomLevel | null;
}

interface WorldMapView {
  atMs: number;
  /** The screen reader's answer; 'worldmap' is required for every navigation decision. */
  screen: ScreenId;
  image: RgbaImage;
  /** The level read from the frame (icon scale or a landmark pair), null when unknown. */
  level: ZoomLevel | null;
  pose: Pose | null;
  target: PairMatch | null;
  /** Other catalogued sites seen: extra anchors for pose and for the coverage walk. */
  landmarks: Landmark[];
  /** The frame region a tap may use (parchment, clear of HUD and the pillars). */
  tapArea: PixelRect;
}

type NavOp =
  | { kind: 'drag'; from: Point; to: Point; durationMs: number; purpose: 'pan' | 'centre' }
  | { kind: 'key'; scan: number; holdMs: number; purpose: 'zoom-in' | 'zoom-out' | 'wake' }
  | { kind: 'tap'; at: Point; purpose: 'target' }
  | { kind: 'wait'; ms: number; reason: string };

interface NavOpEnvelope {
  op: NavOp;
  /** Time the game gets to settle before the next capture. Data, so tests can zero it. */
  settleMs: number;
  /** What the next view must show for this op to count as landed (§9). */
  expect: NavExpectation;
}

type NavExpectation =
  | { kind: 'screen'; oneOf: ScreenId[] }
  | { kind: 'target-found' }
  | { kind: 'view-changed'; minPx: number }
  | { kind: 'level-changed'; level: ZoomLevel }
  | { kind: 'none' };

type NavState =
  | 'ensure-map' | 'seek' | 'plan-view' | 'set-level' | 'pan'
  | 'confirm' | 'tap' | 'tap-retry' | 'left' | 'done' | 'failed';

type NavFailure =
  | 'world-map-not-open' | 'not-found' | 'target-not-confirmed' | 'input-refused'
  | 'input-ignored' | 'unexpected-arrival' | 'unsupported-resolution'
  | 'cancelled' | 'budget';

type NavOutcome =
  | { ok: true; entered?: 'town' | 'dungeon-select'; alreadyPastEntry?: true; ops: number; ms: number }
  | { ok: false; reason: NavFailure; state: NavState; detail?: string; ops: number; ms: number };

/** Everything the machine must remember between views. Phase 2 persists this across ticks. */
interface SessionState {
  phase: NavState;
  target: SiteTemplate;                 // §8.3
  purpose: 'entry' | 'leave' | 'orient';
  startedAtMs: number;
  budgetMs: number;
  level: ZoomLevel | null;              // last measured level; null = unknown
  keyDirection: 'q-lowers' | 'e-lowers' | null;
  gain: { x: number; y: number };       // measured pan gain, per axis
  q: Point | null;                      // last known level-0 offset (P - C(1-1/f))
  coverage: { visited: string[]; signature: string | null };
  attempts: { taps: number; drags: number; zoomPresses: number };
  lastEvidence: string;
}

type Decision =
  | { kind: 'op'; op: NavOpEnvelope }
  | { kind: 'done'; outcome: NavOutcome }
  | { kind: 'failed'; outcome: NavOutcome };
~~~

The external travel result keeps the repository's typed-failure convention; the World maps each
NavFailure onto TravelOutcome per the §11 mapping. The old location-not-found /
world-map-control-not-found remain as mapping targets, but no caller branches on them any more; the
session's own state and evidence are what a caller and the log can read.

### 7.3 The state machine

    IDLE
      -> ENSURE_MAP        (open sub-flow; reuses the measured controls of openWorldMap)
      -> SEEK              (target not detected in the current view)
           -> PLAN_VIEW    (choose next view: target region when a pose exists,
                            else the next uncovered coverage cell)
           -> SET_LEVEL    (zoom to the level the plan needs, verified by re-detection)
           -> PAN          (one drag, re-measured)
           -> SEEK
      -> CONFIRM           (target detected: pair matched and inside the tap area)
           -> TAP
      -> TAP               (tap the matched icon; wait for the screen to change)
           -> LEFT        (screen is not worldmap: classify the arrival)
           -> TAP_RETRY   (still worldmap after the full leave poll: fresh re-detect + one tap;
                           no zoom retry, no early 1.2 s retap)
      -> LEFT              (expected screen -> DONE; else unexpected-arrival)
      -> FAILED

Every state has a deadline and an op budget. The machine is a pure reducer:
(state: SessionState, view: WorldMapView) -> Decision.
The target, the learned gain and key direction, the last q/level, the coverage set and the attempt
counts live in SessionState (not in module variables), which is what makes it replayable, testable,
and resumable across ticks in Phase 2.

### 7.4 Invariants (tested, not documented only)

- I1. No tap op with purpose target unless the same view has a non-null target.tapPoint, a
  target.confidence >= 0.85 (formula in §8.4), and a matched name at the tap's level (level 1 always
  satisfies this).
- I2. A tap point lies inside tapArea and inside the client rect.
- I3. A drag has both endpoints inside the parchment, is >= 80 px long (the gesture's effective
  threshold; §16 M3), and starts on a low-ink point >= 40 px from any detected icon or title.
- I4. A key op is followed by a level check, not a blind assumption; if two different keys both fail to
  change the level, the machine fails with input-ignored.
- I5. The session never runs two primitives concurrently, and never sends input while abort is set.
- I6. The session's global budget (90 s) is enforced independently of the phase ceilings. Phase
  budgets are ceilings, not reservations; the §9.7 list may add to more than 90 s because no phase can
  consume its ceiling while the global clock is spent.
- I7. No state is re-entered with the same evidence: the coverage walk records visited and
  boundary-covered cells, and a confirmed boundary is progress (the axis is done), not a loop. A drag
  that changes nothing twice with no boundary and no liveness probe is input-ignored, not a retry.
- I8. The session returns unexpected-arrival unless the screen after the target tap is one of the
  expected screens for the target kind.
- I9. The atlas is not consulted for the tap point. It may be consulted for the search prior.
- I10. A failure names the state and the last evidence; it never reports an earlier sub-path's reason.
- I11. A tap uses a frame no older than 1 s (measured from atMs); a decision uses a frame no older than
  one settle plus one engine capture budget. An older frame is re-captured, never decided on.

Definitions used by I2/I3 (client px): tapArea = SAFE_TAP = {x:500, y:40, width:920, height:860}
(worldmap-atlas.ts:68; the measured parchment clear of the pillars and the bottom legend). Parchment
for drag endpoints = MAP_STRIP inset by 40 px: {x:520, y:40, width:880, height:1000}. A low-ink point
is a 32x32 client block whose mean luma is at least 12 below the parchment mean and whose luma
variance is below 100 (flat, not a glyph), at least 40 px from any detected icon or title. If no such
point fits a drag of the needed length, the drag is shortened to fit, never below 80 px.

---

## 8. Perception

### 8.1 Frame and screen gate

The structural WorldMapPerceiver in src/perception/location.ts:96-106 must name worldmap before any
navigation decision (left/right pillars black, field bright; confidence 0.9). src/perception/screens.ts
is **not** the positive rule: its entry at :105 gives worldmap support 0 and can only rule it out; a
builder wiring the gate there gets a permanent transition wait. The recogniser refuses any frame that
is not 1920x1080 (location.ts:33-34, :113-121), but that check is a last defence, not the resolution
guard: no non-1920x1080 frame is ever published by the capture channel (capture-worker.mjs:12-13), so
the real guard is on the client rect at session start (§12.5, F4).

What a non-worldmap frame means depends on where the session is. During ENSURE_MAP it is a transition:
wait and re-read, within the open budget. During SEEK/PAN/CONFIRM it is **unexpected-arrival** (the map
left without a target tap) unless a tap is in flight, in which case it is the leave transition and TAP
classifies it. The session never matches on a frame the reader calls unknown unless the frame is
visually a map by the structural test; the reader's refusal is a typed wait, not a reason to press.

Every frame the session uses is a fresh capture taken after the op's settle. The stale-frame rule is an
invariant (I11): the frame's atMs must be within one settle plus one capture budget of the decision time;
a stale frame is a re-capture, never a decision.

### 8.2 The two facts the legacy never forgot

The upstream autoscript (wvd/src/script.py:724-762, :1056-1128, :1316) has no atlas, no pose and no
coordinates, and it navigates by making exactly two things true:

1. **The site is a screen-space sprite that carries its own identity.** The node card is the
   illustration, the diamond pin and (on most cards) the baked name plate, matched whole-frame with
   one threshold (0.8) at the port's UI scale: the 900x1600 mobile art at about 0.675 on the
   1920x1080 client (measured 0.66-0.68), with the zoom canonicalised first so one crop serves it. The
   tap is the card's centre. The game performs the travel after the tap; no world coordinate is in the
   loop.
2. **The map's zoom is a canonical state, established once and then trusted.** Three taps in, one tap
   out, once per game launch; the state is not re-derived per travel. (The game persists world-map
   zoom across app restarts, which is how the legacy acquired its restart-loop bug class: a fixed press
   count is not a state.)

The legacy's weakness is the other half of the same design: it pans blindly, one fixed swipe vector
per (start town, destination), up to 25 times, then restarts the game. It cannot say where the view is,
so it cannot head for a site that is not in the current view except by replaying a swipe some earlier
run succeeded with.

The redesign keeps both facts and fixes only the weakness:

- **One canonical level (level 2).** Press E until the frame measures max-in, at most three presses;
  a map already at level 2 takes none. Navigation, panning and the tap all stay there (operator
  ruling 2026-11-13). The hand-atlas target coordinate and the current
  posegive the screen offset; the target is tapped at the circle/icon centre. The earlier
  pan-at-level-0 / tap-at-level-1 sequence is retired.
- **The atlas supplies the missing primitive: where the camera is.** It turns "swipe this way for this
  start town" into "the target is at atlas (708,365); pan the view toward it within the reachable
  range", and it bounds the search when the target is not in view.
- **The tap remains the sprite's centre**, inside the site's white hit circle; the circle centre is the
  safe tap (operator ruling 2026-11-12).

### 8.3 The template catalogue (the data that replaces the site table's assumptions)

**Level-2-only navigation (operator ruling 2026-11-13).** Canonicalize to max-in with up to three E
presses, stopping as soon as the frame measures level 2 (the live Dungeon Select map opens there, so
the extra presses are no-ops and each costs a frame wait). Stay at level 2. SEEK computes `targetScreen = stripOrigin + factor * (targetAtlas - pose.origin)` from the
catalogue target and the pair/landmark/localiser pose; if the point is outside the tap area, drag
toward the level-2 placement, then tap the target icon/circle centre. The old SEEK drop to level 0 and
the Q step-out to level 1 are removed. I1's pair gate still applies whenever a pair is present; with no
pair, the pose + catalogue coordinate are the tap authority, and arrival verifies the result.

**Hand-atlas authority (operator ruling 2026-11-12).** The hand-made full atlas
(`testdata/worldmap/2026-11-11-level2-hand/world-map.jpg`, 2108x1988) is the navigation authority.
The committed 1360x1496 stitch and its site table are not authority and are kept only as legacy
fallback/reference. Site positions and offsets are measured in the hand frame; the hand frame is
normalised to planner units by the localiser calibration `0.625 = 1.5 / 2.4` (a live level-2 frame
registers on the hand atlas at factor 1.5; a global scale cancels in every site-to-site offset).
All nine world-map sites are annotated in the hand frame; their icon/name crops are saved under
`testdata/worldmap-live/2026-11-13/templates` and generated into
`src/navigation/worldmap/hand-sites.generated.ts`. The target screen offset is
`stripOrigin + factor * (handToLevel0(target) - pose.origin)`; the pose comes from the
pair/landmark/localiser. Icon art uses the best available source per site: captured level-2 art
(`ffxi-gcn`, `vnh`), the legacy crop (`city-royal`, `city-port`), or the hand crop (the other five).
Names use the committed screen banners plus the live FFXI label.

The catalogue is generated from the hand-atlas annotations (§13), one entry per site:

~~~ts
interface SiteTemplate {
  id: string;
  label: string;                      // 北穿幽冥城
  kind: 'city' | 'village' | 'dungeon' | 'trial' | 'shrine' | 'region' | 'ruin';
  /** Atlas px: the icon's centre as drawn at level 0. */
  iconAtlas: Point;
  /** Atlas px: the name banner's centre as drawn. Its art is screen-size (level-invariant). */
  nameAtlas: Point;
  /** Grayscale crops from the validated atlas, level-0 rendering. */
  icon: MatchTemplate;
  name: MatchTemplate;
  /**
   * How the label-to-icon vector moves with zoom: `fixed` = screen-fixed rise (legacy); `scales` =
   * both anchors are map-pinned, so the vector is `factor(L) * atlas delta`. Hand entries use
   * `scales` while the label art itself stays screen-fixed.
   */
  pairOffsetMode?: 'fixed' | 'scales';
  /** town or dungeon-select; the next travel step selects the floor row. */
  entry: 'town' | 'dungeon-select';
  /**
   * Atlas px radius at level 0 of the site's hit/selection circle. The same circle, centred on the
   * detected icon, is the icon-search region and the tap region; the tap point is the icon centre,
   * so the tap offset is zero. Absent means the legacy ±60 px search window and a point tap.
   */
  siteRadiusAtLevel0?: number;
  /** The level the site is tapped at; default 1. A site that refuses level 1 needs its own entry and
   *  a name template captured at that level, or it stays out of v1. */
  tapLevel?: ZoomLevel;
}
~~~

The **site circle** replaces the old point `tapOffset`. The white selection ring measured on FFXI at
zoom 2 is the same circle for both jobs: its centre is the icon centre, its radius is the search and
tap tolerance. At zoom 2 the measured ring was centre `(134.5,110.1)`, radius `98.2 px`; with
`factor(2)=2.4` that is `siteRadiusAtLevel0 = 40.9` atlas px. A point tap offset is the degenerate
radius-0 case of this model; the code no longer carries it.

Two properties make this catalogue different from today's LOCATIONS art:

- **Scale is the game's, not the mobile build's.** The icon template is the atlas crop; at level L it
  matches at scale factor(L) * (1 +- 0.04) when the atlas is declared at level-0 scale (A1/A7; if a
  transform is declared, the catalogue carries the atlas-to-screen scale and this product includes it).
  At the canonical level 1 that is 1.52 * (1 +- 0.04), not the legacy art's 0.45 or 0.90. The current
  per-site native-size split disappears because the template is the same rendering the game draws.
- **The name/icon geometry is not settled by the repository; M4 settles it.** Two models are in the
  code: site-finder.ts:13-16, :52-61 documents a **fixed screen-space rise** (TITLE_RISE_PX = 40; the
  only two-level live measurement, worldmap.ts:150-156, reads 41 px at zoom 1.0 and 38 px at max-out),
  while this draft's earlier text assumed the offset scales with factor(L). The name art's own size is
  also contested (status.md:367-368 says labels scale with the zoom; status.md:1625-1627 and
  site-finder say fixed-size). The design does not pick: the detector's pair offset is one function
  with both models (fixed rise vs factor-scaled), and M4 measures which one the client follows at
  L0-L2. Until M4 returns, the pair check uses a window wide enough for both and a loose tolerance;
  no tight geometric gate ships on an unmeasured model.

The catalogue is committed generated data with the atlas hash in its header (the worldmap-labels.ts
pattern). src/perception/site-art.ts stays as an optional per-level capture cache for sites whose
atlas crop is noisy; a capture is an optimisation, never a requirement.

### 8.4 Detection: name first, icon second, tap on the pair

Why name first: the name banner is unique, present at every level >= 1, and the cheapest template
(~150x35 px); its art scale is M4's measurement (1.0 under the current fixed-art evidence). Why icon
second: the icon is the clickable glyph, and its match scale measures the level. Why the catalogue
relation matters: it turns two independent matches into one geometric pair.

Per frame:

1. **Name search.** Match the target's name template over the map strip at the art scale M4 measures
   ([1] under the fixed-art evidence; the ladder bank if the art scales), floor 0.80 (live title
   scores 0.86-0.95; label-band matches 0.93-0.99). Keep the best and its margin (best - second best).
   Margin < 0.04 means ambiguous: do not tap on it.
2. **Icon confirmation window.** For the candidate level L (1 by default; the measured level when
   known), the icon's expected centre is nameScreen + pairOffset(L), where pairOffset implements the
   fixed-rise model and the factor-scaled model (M4 chooses; until then the search window covers both,
   +-60 px for the recorded offsets). Search the icon at scales factor(L) * [0.96, 0.98, 1.0, 1.02,
   1.04], floor 0.82. Accept the best.
3. **Pair consistency and confidence.** The matched icon centre must be on the correct side of the name
   (the sign of iconAtlas - nameAtlas) and within the window's tolerance; no tighter gate ships until
   M4 fixes the model. When it holds, the pair is confirmed and tapPoint is the icon centre — the
   centre of the same site circle; the circle's radius is the accepted tap region.
   Confidence is defined as site-finder.ts:118 defines it:
   confidence = min(iconScore, nameScore) + 0.1 * max(iconScore, nameScore), capped at 1. At the
   component floors (icon 0.82, name 0.80) that is 0.882, above I1's 0.85. The absolute 0.84 name
   gate makes the exact 0.80 floor unreachable; the reachable worst case (name just above 0.84, icon
   about 0.82) is about 0.904, and a test pins both cases.
4. **Level-0 icon fallback.** At level 0 the game culls colliding names. If no name is found, match the
   icon alone over the strip at scales [0.96..1.04] * 1.0, floor 0.85, and require the best peak to
   beat the next peak by 0.05. An icon-only detection is a SEEK result, not a tap: the machine centres
   the icon and sets level 1, then re-confirms the pair before tapping (§9.3). A false positive at this
   step costs one zoom and a failed pair check, never a tap; a tap at level 0 on a culled-label node is
   measured not to open the site.
5. **No detection -> SEEK.** A clipped icon or a clipped title is not a detection: the walk brings
   the target fully inside on a later cell, and a pair is never accepted from a partial view.

The detector returns its evidence (name score, icon score, scale, expected-vs-matched offset, margin).
A "found" with a weak margin is not a tap; it is an uncertain observation that lowers the pose score
and keeps the search going.

### 8.5 Level measure, not level count

Atlas-native icon templates give the level directly: the scale at which the icon matches is factor(L).
Take the best scale, snap to the ladder, and require it to beat the nearest other ladder entry's score
by 0.02. If no icon is detectable, the level is unknown and the machine calibrates:

1. Press one zoom key (Q is "shrink" in the guides, but the session does not trust the label).
2. Re-detect the level from any detected icon (target or landmark) or from the atlas localiser.
3. If the level moved, record the key's direction for the session.
4. If nothing changed after 800 ms, press the other key.
5. If both leave the frame unchanged twice, the level is at a clamp; the icon scale still says which
   clamp (0 or 3).
6. If the frame changes but no icon is detectable, the zoom moved and the next detection names the
   new level; that is not a failure.

The press count is never the state. A press is a hypothesis; the frame is the answer. This also fixes
the cursor branch's open question (which key lowers the level) without a table.

If no icon is detectable at all, the level is still only what a measurement says; it is never a
signature. The fallbacks, in order:

1. **Title sweep.** Match every catalogue name template over the strip at the art scale(s) M4
   measures. A title names a site; search that site's icon near it with the full ladder bank
   ([1, 1.52, 2.4] * [0.96..1.04]); the winning scale is the level.
2. **Icon sweep.** With no title, match the target and landmark icons with the same full bank; a match's
   scale is the level. This is one pass, not a per-level search.
3. **Registration proposal, verified.** If both are empty (blank/corner frame), the registration prior
   may propose a level; press one zoom key and require the next detection to confirm it. A proposal
   that no detection confirms is not a level.
4. **Fail typed.** If nothing confirms, the session returns input-ignored with "level unmeasured" — it
   does not guess 0.

The signature clamp is a **pan-boundary aid only, and only after level 0 has been measured by an icon
scale of 1.0**; it is never evidence of 0. Two swallowed presses at L2 must not be able to declare L0;
that is the bug §3.2D rejects in the current code.

**The canonical zoom state — a solid guarantee, with a check.** The game has **three** zoom levels:
0 = max zoom-out (factor 1), 1 = middle (factor 1.52), 2 = max zoom-in (factor 2.4). A press count from
an unknown start is not a state, but **saturation is**: the game clamps at max zoom-in (measured: seven
no-ops at level 2), so pressing the zoom-in key N times from any state ends at level 2, regardless of
the starting level. That is the guarantee, provided it is verified:

1. Press zoom-in up to N times (N = 3, the number of levels) with 500 ms settles, stopping once
   the frame measures level 2. A map that opens at max-in takes no press: a blind no-op costs a full
   frame wait, and on the leave path that wait is what expired the ensure-map ceiling.
2. Measure an icon's scale, or the title/icon pair. If it reads factor(2) = 2.4 within 4 %, max-in is
   confirmed and level 2 is recorded.
3. If it reads factor(0) = 1.0 instead, the key was the other one (it zoomed out); swap the key and
   repeat once. If neither, fail input-ignored.
4. Step out to the requested level and measure after every press: level 1 is one zoom-out from max,
   level 0 is two. Each press must lower the factor by one ladder entry; otherwise fail input-ignored.

Three zoom-ins therefore guarantee the **max** level (level 2), which is exactly the operator's naming:
0 = max out, 1 = middle, 2 = max in. Level 1 is saturation plus one zoom-out; the redesign's default
tap level 1 is one step below max. The historical 1.96 frame is an animation frame, not a level; M2
re-measures the factors from the live client. The icon scale is the authority; the presses only make the
state cheap to reach. The same measured scale catches the key inversion, a swallowed series, and a zoom
animation that has not settled — which is exactly what a blind "three presses and hope" cannot do.

### 8.6 Pose from detections (and what it is allowed to decide)

With one detected site at a known level the view's P is exact up to the match error:
P = siteAtlas - (siteScreen - stripOrigin) / factor(L).
With two or more detections, solve P by least squares, refine factor by +-2 % around the ladder entry,
and report the residual. The pose score is the detection scores times the residual gate. The pose is
used only for:

- choosing the next view in SEEK (which quadrant to pan toward), and
- computing a pan direction and rough distance.

The pose is never used to compute a tap point, to choose the icon scale for confirmation, or to
decide that the target is present. A pose is a prior on where to look; a detection is proof of what is
there.

### 8.7 Registration is demoted to a fallback prior

The existing localiser (src/perception/map-localiser.ts) may be consulted only when a SEEK frame has
no detectable name or icon at all, to answer "which region am I in", and its answer is accepted only
if the next view then yields a detection within the region it predicted. It is not on the tap path. Its
floor and score gate nothing else. This keeps the investment (the pyramid, the hand atlas) while
removing its ability to cause a wrong tap.

If a future atlas is validated (consistent, complete, level-0 scale), the localiser can be promoted to
a first-class pose source again; the contract already allows a pose with by: 'registration'. The
evidence today does not justify it.

### 8.8 Refusal rules

- A frame that is not worldmap: during ENSURE_MAP, wait and re-read; during SEEK/PAN/CONFIRM it is
  unexpected-arrival (the map left without a target tap), not a wait.
- A target whose name margin is below 0.04 or whose icon cannot be confirmed near the predicted
  offset: not a target; the machine continues the search, and the pose score is discounted.
- The engine's client rect is not 1920x1080: unsupported-resolution at session start, before any
  input. This is read from the engine's rect, not from a frame: a frame of another size is never
  published (capture-worker.mjs:12-13), so a per-frame size test would only mislabel a stale capture
  (see §12.5).
- A frame with the game's white arrow or the OS cursor overlapping the target's icon box: attempt the
  detection. If the icon scores below floor: for the game arrow, a short WASD nudge (holdKey, no
  button) moves it off the icon, then re-read; for the OS cursor, the actuator has no move-only
  primitive (M8) and a drag would press the icon and can open the site, so the session returns
  target-not-confirmed with detail pointer-overlay rather than dragging. It never taps a detection it
  cannot see.

---

## 9. Planning and control

### 9.1 The control principle

One operation per decision. Each operation is chosen from the current view, is small, and has a
postcondition checked on the next view. There is no open-loop sequence longer than one op, except the
bounded coverage walk (which re-measures after every cell). This is the difference between "a function
that pans and hopes" and "a loop that moves and looks".

Two words, used precisely: an **op** is one primitive plus its settle (a 300 ms drag + 300 ms settle,
or a 60 ms tap + 300 ms settle); it is <= 800 ms of game time. A **step** is an op plus the
observation/poll that checks its postcondition; the observation can take longer (a 6 s leave poll, a
5 s open poll), is bounded by the phase budget, and checks abort between polls. Cancellation is
honoured before every op and between polls, so a stop lands within one op plus one poll interval.

### 9.2 SEEK: find the target in a bounded number of views

The world is at most a few views wide, and the atlas knows its content bounds and the target's
coordinate. SEEK is therefore a finite coverage problem, not an unbounded search:

- **Cell size comes from the reachable pan range, not from a fraction of the view.** At level 0 the
  strip is 960x1080 atlas px and the reachable view positions are q in [0, W-960] x [0, H-1080] (A6;
  W,H are the atlas content bounds). Per axis, the grid is {0, ..., max} with step = min(0.75 * view
  axis, max) and the last position forced to max; max = 0 gives one position. For the measured stitch
  (1360x1496) max is 400x416, so the grid is 2x2 = 4 cells (positions 0 and 400 / 0 and 416), with 58 %
  overlap, not the 720x810 step of the earlier draft; for a 2108x1988 content the grid is 3x3 = 9.
  The counts are examples; the grid is generated from W,H and is always inside the reachable range.
- **Order.** With a pose and a target coordinate, the cell containing the target is visited first,
  then the cells nearest to it. Without a pose, the walk starts at the north-west clamp (below) and
  visits row-major.
- **One drag per cell transition.** The drag vector is the difference between the current and the
  next cell's q, divided by the measured gain, in screen px; it is clamped to [80, 400] px. If the
  needed vector is shorter than 80 px, the machine uses 80 px and accepts the overshoot; the next
  cell visit corrects it. A drag is never shorter than the gesture's effective threshold (M3). A
  planned cell is, by construction, inside the reachable range, so "the cell actually reached" is the
  pose's q snapped to the nearest grid position — never an undefined cell.
- **Verification and the boundary/ignored discriminator.** After every drag the next view is observed.
  A pose from any detection gives q, updates the gain, and assigns the cell. If nothing moved:
  (a) if a pose exists and q is at the grid boundary on that axis (within 8 px), the axis is a
  **boundary**: mark it done and continue; (b) otherwise run a liveness probe — press one zoom key and
  re-read; a measured level change proves the game is taking input: zoom back, retry once from a
  different low-ink start at >= 120 px; if the retry still moves nothing the view is at a clamp (live
  input, no movement), so mark the axis boundary and continue; if neither key changes the level, the
  game is not taking input and the session fails input-ignored. A boundary and a swallowed drag
  therefore have different evidence, not the same "nothing".
- **North-west clamp (only at a measured level 0 and no pose).** Drag content right and down until one
  drag moves nothing *and* the liveness probe shows input live; then q = (0,0) by the game's own clamp.
  Costs at most 4 drags. The old code's 8 blind drags are replaced by one confirmed no-move plus the
  probe; the clamp is a state, not a success.
- **Coverage proof.** The machine records the cells it has seen (by q when a pose exists, otherwise by
  the walk order and the confirmed boundaries). It returns not-found only when every cell is visited or
  boundary-covered, or the budget is spent, and the failure detail names the visited cells.

SEEK first observes at the current level. If the target is detected there, it goes straight to
CONFIRM: the operator's rule is that a visible target is located and tapped, not searched for further.
If the target is not detected, the coverage walk runs only at a **measured** level 0 (panning by drag
is proven there and the strip's atlas footprint is the largest): the machine SET_LEVELs to 0, or
verifies the level is 0 by an icon scale of 1.0; if the level cannot be measured, the title/icon sweep
of §8.5 runs first and the walk never starts on a guessed level. The grid is computed from W,H; if M3
shows drags work at another level, the grid carries that level and is recomputed for it. Detection in
SEEK is the target's icon at scale 1.0 at level 0, or the pair at the current level when it is above
0, plus any landmark icons/names for pose. A detected target ends SEEK immediately: the machine goes
to CONFIRM, not to the next cell.

### 9.3 CONFIRM and the tap level

The tap level is the site's **tapLevel**, default **level 1**: every title is drawn there, every site
is clickable, and the pair template scales are fixed (icon 1.52, name 1.0). A site that refuses level
1 carries tapLevel 0 (or another measured level) and a name template captured at that level, or it
stays out of v1 (M5). Level 1 is the default, not an invariant of the universe.

CONFIRM decides, from the detection's level and screen point, among:

- **Tap now.** The pair is confirmed, the current level equals the site's tapLevel, and the tap point
  is inside the tap area.
- **Zoom and tap.** Otherwise compute the best reachable placement at level 0 (below), project the
  target's screen point through factor(tapLevel), and if that point is inside the tap area:
  SET_LEVEL tapLevel, re-detect the pair, tap. The target was visible and needs no pan.
- **Bring it in, zoom, tap.** If the projected point is outside the tap area and the view is not
  already at the computed placement, SET_LEVEL 0, drag one op toward the placement, re-detect,
  re-project; if inside, SET_LEVEL tapLevel, re-detect the pair, tap.
- **Fail.** If the best reachable placement still projects outside the tap area, report
  target-not-confirmed with the projected point. This is the world-edge case; there is no blind tap.

The placement is computed, not "the centre":

    q_des = clamp(a - C, [0, W-960], [0, H-1080])       // per axis, at level 0
    p1 = centre + factor(tapLevel) * (a - q_des - C)     // the target's screen point at tapLevel

If q_des is where the view already is, no drag. The drag vector is (q - q_des) / gain screen px
(factor 1 at level 0), clamped to [80, 400] and shortened if the parchment cannot hold it. The
postcondition is **p1 inside the tap area**, not "the icon at the centre": for 6 of the 9 current
sites the exact centre is unreachable (ffxi-gcn needs q.y = -175), but the projected point at level 1
is still inside the tap area (ffxi-gcn at q = (228,0) projects to (960,274)). A 40 px centring
residual is not a requirement and is removed.

After SET_LEVEL tapLevel, re-detect the pair; if it is not found, tap nothing and return to SEEK. The
tap point is the matched icon centre (the site-circle centre), not p1.

**World-edge case** is the Fail branch above. If M2 finds the zoom anchor is the cursor rather than
the view centre, the projection takes the anchor as an input; placing the cursor on the target first
needs a bare move op the actuator does not have (M8), so this is a contract decision, not a silent
assumption.

### 9.4 TAP and arrival

- Tap the detected icon centre — the centre of the site circle; the circle is the accepted tap
  region, and the centre is always safe. The tap is issued only on the
  frame that was just observed and matched.
- Settle 300 ms, then poll the screen for up to 6 s. **Do not retap on a fading map:** the worldmap
  recogniser is structural, and a map that is fading out still names worldmap while the first tap is
  landing. A retap at 1.2 s can therefore land on Dungeon Select.
  - screen leaves worldmap -> LEFT.
  - the map is still worldmap after 6 s, or it was actually observed stable worldmap (two consecutive
    frames over a 500 ms hold) -> one retry: re-capture, re-detect the pair. If the pair is still
    matched, tap once more; if it is not, fail target-not-confirmed. A tap is never repeated more than
    once, and never without a confirmed pair.
  - second tap: the same 6 s poll; still worldmap -> target-not-confirmed.
  - input-refused at any point -> input-refused, no retry (foreground is the World's job; a
    not-foreground refusal is reported, not looped).
  - the screen leaves worldmap while no target tap has been issued -> unexpected-arrival (the map was
    closed by a stray input or an auto-advance); the session does not sit in a wait loop.
- LEFT classifies the arrival:
  - target entry is dungeon-select: success iff the screen is dungeon-select (a loading screen is
    waited through; any other named screen is unexpected-arrival).
  - target entry is town: success iff the screen is town.
  - A tap that opened a different page is a failure, not a success; this is the current module's
    biggest silent bug (§3.2I).

The Dungeon Select row is the next travel step's job (selectDungeon, unchanged). The world-map leg
returns entered: 'dungeon-select' and does not wait for the floor load.

### 9.5 SET_LEVEL

0. **First time in a session:** canonicalize the zoom state (§8.5) — saturate to max-in with N
   presses, verify factor 2.4 by icon scale, then step out to the target and verify. Later SET_LEVEL
   calls reuse the recorded key direction.
1. Measure the level (§8.5); if it cannot be measured, run the title/icon sweep or the verified
   registration proposal. If it still cannot be measured, fail input-ignored ("level unmeasured"). If
   target level == current level, done.
2. Press one key; settle 500 ms; re-detect the level.
3. If the level moved toward the target, repeat (at most 3 presses).
4. If the level did not move, press the other key; if that also fails, fail with input-ignored.
5. If the level is at a clamp and the target is not reachable in this direction, use the other
   direction (the ladder is only three entries).
6. Record the key direction once per session so later SET_LEVEL ops are one press each.

### 9.6 ENSURE_MAP

The open sub-flow keeps the parts that are measured and proven, and fixes the two bugs that make it
dangerous:

1. If the screen is dungeon or dungeonmap, the world-map leg is already past its entry; send **no
   key** (the current code can press Q on the dungeon map, where Q is 移動至標記). This is a typed
   status, not an unconditional ok: an entry-purpose travel is satisfied; a dungeon-select row target
   still goes to selectDungeon; a town or different-site target is unexpected-arrival. The adapter
   dispatches on the destination kind before it consults the screen, so the row route is never lost
   (see §12.2).
2. If the screen is worldmap, the map is open.
3. If the screen is dungeon-select, tap the measured world-map control (1100,666), poll up to 5 s,
   retry once. This is the one fixed coordinate that stays, because it is a measured row hit point and
   the row is not a template.
4. If the screen is town, use the measured town controls (world-map icon, panel chevron) as the
   existing openWorldMap does; the match scores (0.975 icon, 0.955 chevron) and the retry-on-swallow
   are kept. The open sub-flow may remain in its own file; the navigator calls it.
5. If the screen is loading or unknown, wait and re-read; attempt the world-map control only if it
   matches above floor; otherwise world-map-not-open.
6. Once the map is open, canonicalize the zoom state before the first SEEK (§8.5): saturate to max-in,
   verify the factor by icon scale, then step to level 0 for the search and to tapLevel for the tap.
   This is the solid guarantee the old press count lacked.

The open sub-flow's six-branch recovery tree is simplified to this ordered list. Its failure is typed;
it does not press anything it did not match.

### 9.7 Budgets and deadlines

| Phase | Budget | Ops and postcondition polls |
| --- | --- | --- |
| ENSURE_MAP | 15 s | tap/key/wait ops, 5 s open polls; includes zoom canonicalization (saturate + verify) |
| SEEK | 45 s, <= 12 drags | drag op <= 400 px, 250-400 ms + settle 300 ms; observe after each |
| SET_LEVEL | 6 s, <= 3 presses | key op 60 ms + settle 500 ms; level re-read after each |
| CENTRE | 6 s, <= 2 drags | as SEEK |
| CONFIRM + TAP | 40 s, <= 2 taps | tap op 60 ms + settle 300 ms; leave poll up to 6 s; the ceiling covers the game's load after the tap (a Dungeon Select entry measured 20 s live) |
| LEFT | 8 s | screen classification poll |
| **Whole travel** | **90 s hard** | every op <= 800 ms of game time; poll time is phase budget |

The session checks abort before every op and between poll ticks (100-200 ms). A stop during a travel is
honoured within one op plus one poll tick, not after the whole leg. This is the fix for the current
90-169 s block. The 800 ms cap applies to the op (primitive + settle); the 5-6 s polls are postcondition
waits, bounded by the phase budget, and they are what the executor reports as progress. The phase
budgets are ceilings inside the single 90 s global budget, not reservations that add up; I6 states
this so a test does not fail on 15+45+6+6+20+8 = 100 > 90.

### 9.8 Operation table

ENSURE_MAP is a phase, not one op: it emits tap/key/wait ops and polls, under its own budget. The
rows below are the single ops the executor runs.

| Op | Emitted by | Postcondition checked | On failure |
| --- | --- | --- | --- |
| drag | SEEK, CENTRE | view changed (pose delta or frame signature), or boundary confirmed by two tries | input-ignored / continue at boundary |
| key (zoom) | SET_LEVEL | measured level changes toward the target, or clamp confirmed | input-ignored |
| tap (target) | TAP | screen leaves worldmap | one fresh re-detect + retap; then target-not-confirmed |
| key (wake) | SEEK (game-arrow overlap) | the arrow moves and the frame is re-read; never a target tap | continue / pointer-overlay failure |
| wait | transitions | screen settles | budget |

Every op carries the evidence it was chosen on into the event stream. A replay can assert the exact
frame, detection and op for every decision.

### 9.9 Worked example (ffxi-gcn from town, view at the north-west corner)

Assume the atlas is the committed one, the catalogue has ffxi-gcn at iconAtlas (708,365) and its
nameAtlas measured from the atlas (the full atlas, because the max-out stitch has the label culled),
and the map opens at q = (0,0), level 0 (the NW corner). The session's decisions are:

1. ENSURE_MAP: screen town -> tap the measured world-map icon (icon 0.975 @ 0.66, hit point
   1177,1012) -> poll -> screen worldmap. No key pressed.
2. SEEK: observe. The target icon is not assumed; the lookup at level 0 runs the icon template at
   scale 1.0. Suppose it is found at screen (1188,365): that is the icon centre (the site-circle
   centre), not a point offset.
3. CONFIRM: compute the best reachable placement at level 0:
   q_des = clamp(a - C, [0,400] x [0,416]) = clamp((228,-175)) = (228,0).
   The drag is (q - q_des)/gain = (-228,0)/2 = (-114,0) screen px (factor 1 at level 0; 114 px is
   above the 80 px floor, so no clamp). Re-detect: q is about (228,0), so the icon is at screen
   (960,365). The y residual is 175 px and unreachable (q.y = 0 is the north clamp) — this is why
   "exact centring" is not the postcondition.
4. Project to the tap level: p1 = centre + factor(1) * (a - q_des - C) =
   (960,540) + 1.52 * (708-228-480, 365-0-540) = (960,274). That is inside the tap area, so the
   target is tappable without another pan.
5. SET_LEVEL: press the zoom-in key once, settle 500 ms, re-detect: the icon scale is now 1.52, so
   level 1. The icon is at about (960,274). The name template matches below it at the model M4
   selects (fixed rise or factor-scaled; both are inside the site circle). Tap point = the matched
   icon centre (about 960,274).
6. TAP: tap; poll. The screen becomes dungeon-select within 6 s -> LEFT -> success, entered
   dungeon-select.
7. The task's next travel step matches the Dungeon Select row (selectDungeon, unchanged) and enters
   the floor.

If step 3's drag moves nothing, run the liveness probe (§9.2): a measured zoom change proves input is
live, so the view is at the north/west boundary; recompute p1 with the achieved q. If p1 is inside the
tap area, continue; if it is outside, fail target-not-confirmed. If step 5's name does not match, the
tap is not taken; the session returns to SEEK and the frame is recorded. If step 6's screen is town,
that is an unexpected arrival for a dungeon target and the travel fails typed.

---

## 10. Geometry contract (one convention, one module)

### 10.1 Constants and spaces

- Client space: the 1920x1080 client, origin top-left. This is the space the Actuator speaks.
- Strip: MAP_STRIP = (x=480, y=0, w=960, h=1080) in client space; C = (480, 540) its half-size.
- Atlas space: the validated atlas image, 1 atlas px = 1 client px at level 0, origin = atlas content
  top-left. World content bounds are atlas metadata (W, H), measured, not assumed.
- Ladder: LEVELS = [1, 1.52, 2.4]; factor(L) = LEVELS[L]. These are the measured factors
  (registration design §5; the 1.34 constant is deleted).

### 10.2 The pose

A pose is (P, L, factor), P in atlas px:

- P is the atlas point drawn at the strip's top-left corner, i.e. at client (480, 0).
- screen(a) = (480 + factor * (a.x - P.x), factor * (a.y - P.y)) for an atlas point a.
- atlas(s) = (P.x + (s.x - 480) / factor, P.y + s.y / factor) for a client point s.
- The strip's centre (960, 540) shows atlas point P + C / factor.
- The max-out offset q (the form the old atlas planner used) is
  q = P - C * (1 - 1 / factor), and P = q + C * (1 - 1 / factor).
- A zoom about the view centre keeps q invariant: P' = q + C * (1 - 1 / factor'). The centre anchor
  is the recorded-frame model and M2 confirms it; if the live anchor is the cursor, the same conversion
  takes the anchor position as a parameter and §9.3's projection uses it.

**Only this module computes P, q, screen and atlas.** A caller that needs a screen point for a site
asks for it; it does not add a centre term. The two conventions are one-line conversions and are
tested in both directions.

### 10.3 The arithmetic of the old bugs, for the record

- P -> q offset at level 1: C * (1 - 1/1.52) = (164.2, 184.7) px; at level 2: (280, 315) px. A code
  path that adds C to a P (or treats a P as a q) is wrong by exactly that amount.
- Full-atlas frame mismatch: handPx = (4/3)*committedPx + (36,-5); a pose in one frame with a site in
  the other predicts E = f*(a/3 + (36,-5)) px — (272,117) at f=1 and (413,177) at f=1.52 for
  ffxi-gcn, outside the ±180 window. One atlas frame must be chosen and the catalogue generated in it
  (§13).
- The 1.34 ladder is 13.4 % wrong at level 1 (1.34 vs 1.52). A site 500 atlas px from the zoom anchor
  is 500 * 1.34 = 670 screen px away at the planned factor; the error is (1.52-1.34)*500 = 90 screen
  px, not 67 (67 is 13.4 % of the atlas distance — a units slip in the earlier draft). The icon is also
  drawn 13 % larger than the template bank expects, enough to drop the NCC below the 0.75 floor.
- A 2 % scale error at 700 atlas px from the matched anchor is 14 px; at 1200 px it is 24 px. That is
  why a pose from detections is good enough to choose a view, and not good enough to be a tap.

### 10.4 The pan relation

At level 0, with the pointer drag D (client px, content follows the pointer):

- q_new = q_old - gain * D, where gain is the measured ratio of view movement to pointer movement.
  Measured gain ranges 0.32-2.28 across gestures; the controller measures it from its own drags and
  never assumes it for a correction it cares about.
- To place an atlas point a at the strip centre: desired P = a - C / factor; at level 0, q_des = a - C,
  and the needed drag is (q_current - q_des) / gain.
- The controller clamps a single drag to 400 px, refuses drags below 80 px, and re-measures after
  every drag. A drag that produces no movement is retried once at 120 px then treated as a boundary.

### 10.5 Invariants tested by the geometry suite

- G1. atlas(screen(a)) == a within 1 px for every level and random P inside the content bounds.
- G2. screen of P is (480, 0); screen of P + C/factor is (960, 540).
- G3. q/P round-trip is exact within 1 px; the zoom-centre invariance holds for all three levels.
- G4. The pair-offset function reproduces the *measured* model (fixed rise or factor-scaled, chosen by
  M4) at each level within M4's tolerance; tests cover both models and the recorded frames.
- G5. strip and tap area contain the centre and exclude the pillars and the bottom legend band.

---

## 11. Failure model

The failure union is closed and each entry has one meaning, one state and one caller-visible
consequence. No free-text branching.

| Failure | Emitted by | Meaning | Recovery before failing | Caller sees |
| --- | --- | --- | --- | --- |
| world-map-not-open | ENSURE_MAP | after the budget the screen is neither worldmap nor a known past-entry screen | ordered open flow, one retry per control | travel failed; stop/skip the step |
| not-found | SEEK | coverage exhausted (every cell visited) with no target evidence | none (a detection is the only pass) | location absent; the task's error |
| target-not-confirmed | CONFIRM/TAP | target evidence was never strong enough, or taps did not take after the bounded retry | one fresh re-detect and one retap | navigation failed; no false success |
| input-refused | any actuator op | the engine refused the press (foreground or engine error) | none (the World owns focus; retrying a refusal hides it) | stop with the reason |
| input-ignored | SET_LEVEL / a drag that twice changed nothing | the game is up but is not taking the input | one wake tap/nudge, then fail | stop with the reason |
| unexpected-arrival | LEFT / SEEK | the map left without a target tap, or left after a tap to a screen the target's entry kind does not predict | none | stop; the destination is proven wrong |
| unsupported-resolution | session start | the engine's client rect is not 1920x1080 (read from the engine, not a frame) | none | refuse before any click |
| cancelled | any op boundary | the abort signal fired | none | cancelled; no further input |
| budget | any phase | that phase's budget is spent | none | travel failed with the phase named |

Mapping to the World (one row per NavFailure; no free text):

| NavFailure | TravelFailure |
| --- | --- |
| world-map-not-open | world-map-control-not-found |
| not-found | location-not-found |
| target-not-confirmed | target-not-confirmed (new) |
| input-refused | the actuator's ActionFailure, unchanged (rejected / unavailable / timeout) |
| input-ignored | input-ignored (new) |
| unexpected-arrival | unexpected-arrival (new) |
| unsupported-resolution | unsupported-resolution (new; raised from the client rect at session start) |
| cancelled | cancelled |
| budget | location-not-found with the phase in the detail (no new name) |

So contracts.ts and contracts §10 gain four names (target-not-confirmed, input-ignored,
unexpected-arrival, unsupported-resolution) and TravelOutcome gains optional entered / alreadyPastEntry
fields for the success side. They change in the same commit (AGENTS.md §4). The World logs the state and
the last evidence; it does not retry a whole travel after a typed failure (the current two whole-travel
retries are removed; retries inside the session are already bounded).

---

## 12. World integration

### 12.1 One binding, one owner

The task-step path and the orientation/leave path are the same travel and must bind the same
environment. Today they differ (src/tasks/runner.ts:46-67 passes atlas:true only; src/main.ts:400-425
passes localiser/atlas/navigation/focus) and none of those switches reaches a task travel. The
redesign:

- one builder, createTravelEnvironment(deps), in main.ts; both bindings call it;
- the caller passes purpose (entry / leave / orient): the entry script knows it is entering, the
  orient/leave policy knows which leg it is; the past-entry rule and the Dungeon Select dispatch
  depend on it (§12.2);
- the session receives actuator, capture, observe, sleep, now, abort, log, progress and the catalogue;
- the World keeps ownership of focus errors: the engine guards every press; a not-foreground refusal is
  retried once by the executor after re-taking the foreground (one retry, not five — the press itself
  already tries focus 4 x 200 ms), and is then a typed input-refused;
- the three env switches WVD_LOCALISER / WVD_ATLAS / WVD_NAV are deleted. A single WVD_NAV_DEBUG=1
  may return the trace; production never needs a config to choose a navigator.

### 12.2 Phase 1 adapter: the session inside the existing travel call

For the first landing, travelTo becomes a thin adapter:

~~~ts
async function travelTo(
  id: string,
  env: WorldMapEnv,
  purpose: 'entry' | 'leave' | 'orient',
): Promise<TravelResult> {
  const entry = destinationOf(id);
  if (entry === null || entry.kind === 'control') return unknownLocation(id);

  // A Dungeon Select row is not a world-map site: it is selected on the list it is drawn on.
  // This branch is the only caller of selectDungeon and must stay before any session is created.
  if (entry.kind === 'dungeon-select') return selectDungeon(entry, env);

  const screen = (await env.observe()).screen;
  if (screen === 'dungeon' || screen === 'dungeonmap') {
    // Past the world-map entry: send no key. An entry is satisfied only when the target is a
    // dungeon; a town target is not there, so it is a typed unexpected-arrival (§9.6.1).
    const site = siteById(id);
    return purpose === 'entry' && site?.kind === 'dungeon'
      ? { ok: true, alreadyPastEntry: true }
      : { ok: false, reason: 'unexpected-arrival', detail: 'in ' + screen + ' for ' + id };
  }

  // The screen rule answers before the catalogue, so a data-gap id can still be a past-entry.
  const target = buildCatalogue().get(id);
  if (target === undefined) return unknownLocation(id);

  const session = createTravelSession(target, env, { purpose, budgetMs: 90_000 });
  for (;;) {
    const view = await session.observeNext();       // fresh capture after settle
    const decision = session.next(view);
    if (decision.kind !== 'op') return toTravelResult(decision);   // done or failed
    if (env.abort?.aborted) return cancelled();
    await session.execute(decision.op);              // <= 800 ms, foreground-guarded
    env.progress?.();                                // reset the stall clock
  }
}
~~~

The loop is still one call, but it is a loop of small ops with progress. The hard budget (90 s) is below
the stall stop (120 s) so a failed leg ends as a typed failure before the watchdog. This is shippable
without touching world.ts. The dispatch order is the fix for A9: dungeon-select rows go to
selectDungeon before the catalogue lookup; a past-entry screen never returns an unconditional ok; the
purpose comes from the caller (the entry script passes entry, the orientation/leave commands leave or
orient), so a leave from Dungeon Select still selects its row.

### 12.3 Phase 2: the session across ticks

The World's tick pump calls session.next(view) with the newest frame and executes one op per tick.
No travel blocks the loop; stopping is immediate; the WebUI sees each op as it happens. The same
session object is driven by the task's advanceSteps path (which already exists, src/tasks/steps.ts:468)
and by the orientation/leave commands. This is the structural fix for the pinned blocking-travel card.
Phase 1 and Phase 2 share the session; only the driver changes, and the driver is tested by a fake tick
pump.

### 12.4 Events and logs

Every op and every state transition emits one event:

~~~ts
interface NavEvent {
  kind: 'state' | 'detect' | 'op' | 'outcome';
  atMs: number;
  state: NavState;
  /** 'seek cell 2/4'; 'pair 北穿幽冥城 0.94/0.91 @1.52'; 'pan 320,-120 -> (960,540)'; 'tap 1063,402' */
  line: string;
  detail?: Record<string, unknown>;
}
~~~

The console log line is the same string. The event carries enough to reproduce the decision offline:
the frame timestamp, the detection scores and positions, the op and its expectation, and the outcome.
The current module's trace is off in production and its failure detail prints only the predicted point;
this replaces it.

Where it lands: Phase 1-2 write the console log lines. Phase 3 adds a nav log kind with a bounded ring
(the last 50 ops plus the outcome) so a 90 s travel cannot evict a night of transitions; the existing
console log keeps CONSOLE_LOG_LIMIT = 50 (src/webui/protocol.ts) and is not widened. A dedicated
travel view in the panel is protocol + client work and is a separate task, not part of this spec.

### 12.5 Guards at the seam

- Client size: the session refuses with unsupported-resolution unless the **engine's client rect** is
  1920x1080. It reads that rect at session start (the same value win32-native.mjs:224-245 returns),
  not the frames: no non-1920x1080 frame is ever published, so a wrong-size client shows up as a stale
  capture, not as a small frame. The bands in the recognisers already assume 1920x1080; the guard
  turns a silent misclick into a stop.
- Foreground: every op goes through the existing actuator guard; a refusal is typed.
- Already past entry: travelTo checks dungeon/dungeonmap/worldmap before any navigator runs. The
  current order is the "Q on the dungeon map" bug (§3.2, defect B2).
- Cancellation: abort is checked before every op and between poll ticks; the in-flight op is one
  gesture (<= 400 ms drag or 60 ms tap), so a stop lands within one op plus one poll tick (about 1 s),
  not 90 s.
- Deadlines: the orientation's 180 s outer bound stays; the session's 90 s budget fires first and
  produces a typed failure the World can log, not a stall stop.

---

## 13. Atlas and data requirements

The module is only as good as its atlas and catalogue. Today's data has three defects that no amount
of navigation code can fix: two atlas frames, two ladders, and site coordinates that were never
measured against the icon.

### 13.1 One atlas

An atlas is valid for this module only if all of these hold, and each is a test:

| # | Requirement | How it is proved |
| --- | --- | --- |
| A1 | One frame, declared. Either the atlas is built at level-0 scale (1 atlas px = 1 screen px) with a declared content origin, or it carries an explicit transform and the catalogue is generated in the atlas's frame. | module header states the frame and hash; a test registers a synthetic level-0 view and recovers the declared origin exactly |
| A2 | No HUD, no black margins, no page arrows, no repeated control groups. | the image is a crop of map content; no template matches a control |
| A3 | Complete world: every catalogued site and every region the map can pan to is inside the content rect. | content rect contains all site anchors with margin; a pan-tour capture at level 0 covers it |
| A4 | Self-consistent: the known labels' atlas positions agree with the live frames at all levels. | at least 8 label anchors, residual <= 4 px after fitting; no warp larger than that across the content |
| A5 | The zoom ladder is measured, not assumed: [1, 1.52, 2.4]. | synthetic views at each factor recover it; recorded frames agree within 4 % |
| A6 | The content bounds (W, H) are recorded, and the pan range at level 0 is (W-960, H-1080). | clamp-to-corner measurements; the coverage grid is generated from W,H |
| A7 | The origins of the two current atlases are reconciled: handPx = (4/3)*committedPx + (36,-5), or the hand atlas is rebuilt to level-0 scale. | the transform is declared and the catalogue generated in one frame; the cross-frame prediction test must fail before and pass after |
| A8 | Every site's icon anchor is measured by matching its icon in the atlas, not derived from a banner rise. | the mismatch of the current six banner-derived coordinates is the test: icon match and coordinate agree within 8 px |
| A9 | Every site's name rect is a crop of the game's own banner at its drawn size (the atlas when the label is drawn there, else a level-1 frame converted through the pose). Whether the banner art is screen-fixed or scales with the zoom is M4's answer, recorded in the catalogue header. | the template matches the committed live frames at the model M4 selects |
| A10 | The file hashes are in the generated modules and pinned by tests. | sha256 assertions |

### 13.2 The catalogue build

    scripts/build-worldmap-catalogue.mjs
      input:  validated atlas image + its frame metadata
      steps:  crop content
              locate every known banner (template match, scale 1)
              locate every known icon (template match, level-0 scale)
              write iconAtlas/nameAtlas per site; fail if icon and banner disagree > 8 px
              crop icon/name templates (with 4 px margin), encode base64, write the module
              OCR (offline, optional) or manual labels for sites the legacy catalogue lacks
              emit entry kind and Dungeon Select row from the task catalogue
      output: src/perception/worldmap-catalogue.ts  (generated; header: atlas sha, frame, ladder)
              plus testdata/worldmap-catalogue.json (human-readable, for review)

The build refuses to emit a catalogue whose anchors disagree with its own templates. That is the check
that would have caught the six banner-derived coordinates and the full-atlas frame.

### 13.3 The template crop rules

- Icon: the atlas crop at level-0 drawn size, grayscale, 4 px of parchment margin, one template per
  site. It must match the recorded live frames at factor(L) * (1 +- 0.04) with NCC >= 0.85, and must
  not match a different site above 0.70.
- Name: the atlas crop of the banner at its drawn size, grayscale, 4 px margin. It must match at the
  scale M4 measures (1.0 if the art is screen-fixed; factor(L) if it scales) with NCC >= 0.85 on every
  level where the game draws it, and must not match another site's banner above 0.70. A label the max-out stitch never drew (北穿幽冥城 is culled at max-out) is captured from
  a level-1 frame instead; because the name art is screen-size and scale-invariant, the crop still
  matches at scale 1, and its atlas position is computed from the frame's pose
  (atlasPos = P + (screen - stripOrigin) / factor(1)). The catalogue build records the source frame.
- The pair must be tested together: the pair's expected offset at each level must be within 8 px of the
  recorded live offset.

### 13.4 Assets that can be reused

- testdata/worldmap/2026-11-01/*.jpg — 1920x1080 frames at the three levels (plus the historical 1.96 frame); the fixture corpus.
- src/perception/worldmap-labels.ts — 8 banner templates with atlas positions; the name half of the
  catalogue, regenerated against the chosen atlas frame.
- src/perception/location-templates.ts — legacy node art; a fallback template where the atlas crop is
  unavailable. The redesign does not use its per-site scale.
- testdata/worldmap-nodes/* — captured per-level icon art for two sites; an optional cache and a
  cross-check of the atlas crop.
- testdata/worldmap/2026-11-10-atlas-center/center.png + calibration.json — a level-1 crop with four
  banner calibrations; an independent check of the ladder and the atlas origin.
- testdata/worldmap/2026-11-11-level2-hand/world-map.jpg — the full atlas source; recalibrate it to the
  declared frame or use it only as a completeness reference.
- .tmp/atlas-video/ 2807x2808 level-2 mosaic (board card t-mw9c0w4d) — a candidate complete-map
  source; not committed, so audit its frame, scale and warp before use (Track B).

### 13.5 What the catalogue must know about a site beyond its template

- Entry kind: town or dungeon-select. A site with no known entry screen is not travel-able and is not
  in the catalogue (a typed unknown-location at load, as today).
- Dungeon Select row: the floor row template the next travel step will match (selectDungeon); keep the
  existing row templates and floors, but validate them at build time.
- Tap offset: measured once from a live success; default (0,0). This is the only per-site number the
  tap uses.
- Optional aliases: a second name or a localized variant; the detector accepts either, the catalogue
  generator may emit both.

### 13.6 The measured state of the evidence and what must be fixed first

| Fact | Current value | Consequence | Fix |
| --- | --- | --- | --- |
| Committed atlas | 1360x1496 stitch; its site table is wrong for navigation | not authority | legacy fallback/reference only; do not use its site coordinates |
| Full atlas (authority) | 2108x1988 hand-made full map; localiser registers a live level-2 frame at factor 1.5 | the navigation authority (operator ruling 2026-11-12) | all nine sites measured in hand px; templates saved under testdata/worldmap-live/2026-11-13; normalise by 0.625 to planner units |
| Site coordinates | 3 icon-confirmed, 6 banner-derived | 5-10 px site error, worse at level 1 | re-measure every icon in the atlas (A8) |
| Localiser score | 0.45-0.81, floor 0.45 vs a 0.507 page false positive | cannot gate a tap | demote to a search prior (§8.7) |
| Zoom ladder | measured [1,1.52,2.4] vs legacy 1.34 | 13 % scale error and 130 px at the strip diagonal | one measured ladder (§10) |
| Tap level | level-dependent clickability; label culled at max-out | a correct tap at the wrong level does nothing | tap where the name is drawn; level 1 guarantees it (§9.3) |

### 13.7 Catalogue scope and the id vocabulary for v1

Two vocabularies exist today and overlap only partly: LOCATIONS (the task's travel ids: world nodes,
Dungeon Select rows, controls) and WORLD_MAP_SITES (the nine atlas anchors). A v1 catalogue needs one
vocabulary, derived from the data. The rule:

- A site is **travel-able** iff it has an atlas icon anchor and name rect in the chosen frame (A8/A9)
  and a measured entry screen. Sites without a measured entry are **landmarks**: they are catalogued,
  matched and used for pose, but a travel to them is a typed unknown-location.
- The catalogue owns the id. The task vocabulary (TRAVEL_IDS) becomes catalogue.travelIds, not a hand
  list; the Dungeon Select rows stay task ids of kind dungeon-select, and the four town/watch controls
  stay controls.
- Known mappings to settle in Phase 0, at most one measurement each: five atlas sites (ancient-shrine,
  varian-plain, guard-fortress, black-plum-pavilion, red-sand-bastion) have no task id; they are
  landmarks until an entry is measured. city-dhi and city-fortress have no atlas anchor; excluded
  until anchored. city-fortress vs guard-fortress may be one node; keep one id (default
  guard-fortress) with the other as an alias. city-royal carries two banner copies; one site, two
  aliases.
- The build report lists every atlas node: id, atlas anchors, template scores, entry kind or "landmark
  only". A test asserts that every travel-able id in the task vocabulary is in the catalogue and that
  no catalogue id is misspelled.

Cost note: the detector matches the **target** pair first (one icon, one name); landmarks are matched
only when a pose is wanted, so the v1 landmark set does not raise the per-frame cost M6 measures.

### 13.8 Atlas sub-plan: what blocks Phase 1

The atlas work splits into two tracks so the tap path is not hostage to a full map rebuild:

- **Track A (blocking, offline).** Choose one frame (the committed stitch, the hand atlas resampled or
  re-anchored, or a new build), declare its transform and level-0 scale, and generate the catalogue
  anchors and templates in that frame. Acceptance: A1, A2, A6, A7, A8, A9, A10. This is what Phase 1
  and the detector need.
- **Track B (parallel, non-blocking).** Full-map consistency (A4: label residual <= 4 px) and
  completeness (A3). Because the atlas is a search prior and the tap authority is the pair, a
  residual above 4 px does not make a tap wrong; it only shortens how far the atlas can be trusted
  for pan planning. A4/A3 are merge gates for calling the atlas-directed search "reliable", and the
  recorded residual is written into the catalogue header and used as the pose trust bound.
- The 2807x2808 level-2 mosaic (board card t-mw9c0w4d, under .tmp/atlas-video/) is a candidate source
  for Track B; it is absent from the repository's committed assets and must be audited for frame,
  scale and warp like any other source before use.

So Phase 1 waits on Track A only. A full rebuild is a separate data ticket and does not block the
navigator.

---

## 14. Migration and refactor plan

### 14.1 What is replaced, what is kept

| Today | Disposition |
| --- | --- |
| travelViaAtlas (anchor/clamp/registration variants, src/actions/worldmap.ts:908-1186) | deleted; its geometry and open flow are re-homed in the session and the entry sub-flow |
| travelBySenses + map-travel.ts | deleted; its pair rule becomes the detector; its swipe loop becomes the coverage walk |
| template spiral (src/actions/worldmap.ts:1366-1422) | deleted; the coverage walk is bounded by the atlas and cannot run 44 drags |
| worldmap-pan.ts (branch) | not merged; its 105-trial evidence is recorded in this spec's §3.2F |
| openWorldMap / openFrom | kept as the ENSURE_MAP sub-flow, simplified to its ordered list; its measured controls and retry-on-swallow stay |
| selectDungeon | kept; validated at catalogue build time |
| zoomWorldMap | kept only as an executor primitive; its callers change |
| perception/map-localiser.ts | kept as a fallback prior, never on the tap path |
| perception/site-finder.ts | its pair rule is the detector's basis; the file moves under src/navigation/worldmap/detect.ts (or is re-exported) |
| perception/worldmap-atlas.ts site table + labels | replaced by the generated catalogue; geometry constants move to geometry.ts |
| LOCATIONS legacy art | kept for non-worldmap screens and as a fallback template |
| WVD_LOCALISER / WVD_ATLAS / WVD_NAV | deleted; WVD_NAV_DEBUG for a trace only |

### 14.2 Phases

**Phase 0 — measurement (no product code).** The design rests on eight facts that are currently
assumed, not measured. Each is a small ticket with a fixture and an acceptance value (§16, M1-M8).
Phase 0 ends with a measurement note appended to this spec and the atlas/catalogue decision recorded.
The live measurements (M2-M5, M7, M8) need a focused game window and real input, so they run only on
an explicit operator request (AGENTS.md §4); M1 (atlas) and M6 (detector speed/scores) run offline on
recorded frames. Without a live session, Phase 0 ships the offline parts and the live numbers stay
marked provisional.

**Phase 1 — the core module (no integration).**
- src/navigation/worldmap/geometry.ts + contract.ts: the coordinate module and the types; property
  tests; no I/O.
- scripts/build-worldmap-catalogue.mjs + src/perception/worldmap-catalogue.ts: the atlas audit, the
  catalogue, the tests with hashes.
- src/navigation/worldmap/detect.ts: name/icon pair, level, landmarks; fixture tests on the recorded
  frames.
- src/navigation/worldmap/plan.ts + machine.ts: the reducer, the coverage walk, the budgets; a fake
  game (drag gain variants, boundaries, swallowed ops) drives scenario tests.
- src/navigation/worldmap/execute.ts: the op executor over the existing Actuator; no decision logic.

**Phase 2 — integration.**
- One env builder in src/main.ts; src/tasks/runner.ts binds it; the whole-travel retries are removed.
- travelTo becomes the Phase-1 adapter (§12.2); the old navigators are deleted in the same branch.
- The already-past-entry check runs first (dungeon/dungeonmap/worldmap); the Q-on-dungeon-map bug is
  gone.
- Contract change: TravelFailure gains target-not-confirmed, unexpected-arrival, input-ignored,
  unsupported-resolution; TravelOutcome may carry entered/alreadyPastEntry and the state; contracts
  §10 and src/contracts.ts change together.
- Offline harness: 30 fake-game travels across pan/zoom starts, gains, and swallow patterns; tsc;
  full suite at the branch merge (contract change, AGENTS.md §5).
- One live run, operator present: entry + exit + re-entry, then a 3-cycle run.

**Phase 3 — tick-based travel.**
- The World's orientation and leave commands hold a session across ticks; the task's advanceSteps path
  becomes the only dispatch; the blocking adapter is deleted.
- Events reach the console (Phase 1-2) and a sampled nav log kind (Phase 3); the stall clock is reset
  by progress. A dedicated travel view is a separate task.
- travelBudgetMs is a config key (default 90 000) and is logged with the outcome.

**Phase 4 — live acceptance.**
- The 25-travel protocol (§15.2), the 3-site coverage, and 3 clean cycles.
- The evidence (event log, frames, timings) is committed or linked from the board card.

### 14.3 File plan

New:

    src/navigation/worldmap/contract.ts
    src/navigation/worldmap/geometry.ts
    src/navigation/worldmap/detect.ts
    src/navigation/worldmap/plan.ts
    src/navigation/worldmap/machine.ts
    src/navigation/worldmap/execute.ts
    src/navigation/worldmap/session.ts
    src/navigation/worldmap/entry.ts            (the open sub-flow, moved from worldmap.ts)
    src/perception/worldmap-catalogue.ts        (generated)
    scripts/build-worldmap-catalogue.mjs
    scripts/worldmap-atlas-audit.mjs
    tests/nav-geometry.test.ts
    tests/nav-detect.test.ts
    tests/nav-plan.test.ts
    tests/nav-session.test.ts
    tests/nav-replay.test.ts
    tests/worldmap-catalogue.test.ts

Modified:

    src/actions/worldmap.ts        (shrinks to the travelTo adapter + entry re-exports, or is deleted)
    src/actions/map-travel.ts      (deleted; the foreground retry helper moves to the executor)
    src/perception/site-finder.ts  (re-exported or moved)
    src/perception/worldmap-atlas.ts (geometry constants move out; the site table is replaced)
    src/perception/map-localiser.ts (demoted; no caller in the tap path)
    src/tasks/runner.ts            (one binding)
    src/main.ts                    (one builder; delete WVD_LOCALISER/WVD_ATLAS/WVD_NAV)
    src/world.ts                   (progress, budget, remove the whole-travel retry; tick driver in Phase 3)
    src/contracts.ts               (TravelFailure/TravelOutcome/progress; mirror in the contracts doc)
    docs/specs/2026-10-24-contracts.md (same commit)

Deleted:

    the atlas/senses/spiral travel code in worldmap.ts; the worldmap-pan.ts branch is dropped.

### 14.4 Review gates

- Phase 1: builder review of geometry + catalogue + detector tests (a reviewer can run the fixtures
  without a game).
- Phase 2: code review of the adapter and the deleted paths; full suite; one live run.
- Phase 3: contract review (it changes a shared seam); full suite; a stop-during-travel test.
- Phase 4: the acceptance table is the release gate; anything less is a documented failure, not a
  "mostly works".

---

## 15. Test plan and acceptance

### 15.1 Offline suites (every merge, no game needed)

| Suite | What it proves | Key cases |
| --- | --- | --- |
| nav-geometry | one coordinate convention | round-trip atlas/screen at all 3 levels; q/P conversion; zoom-centre invariance; pair-offset models; strip/tap-area containment; q_des clamping to the reachable range; p1 projection; a drag's sign moves the view toward q_des |
| worldmap-catalogue | the data is valid | atlas hash; frame/scale declaration; icon anchors match icons within 8 px; name templates match recorded frames at scale 1; every site entry has an entry kind; the build refuses a bad anchor |
| nav-detect | the pair rule | synthetic frames built from the atlas at each level: target detected, tap point within 4 px of the icon centre; another site's banner is not the target; a culled title falls back to icon-only; a page/Dungeon Select/combat frame yields no detection; margin < 0.04 is not a tap; level from icon scale; a pointer overlay is detected and handled; both pair-offset models; confidence at the component floors (>= 0.85) |
| nav-plan / nav-session | the machine | fake game with drag gains 0.5/1/2.5, boundaries, swallowed drag/key/tap, random pan+zoom start, target on-screen/off-screen/absent; a planned cell that the clamp makes unreachable; a boundary target; a map opened at max zoom-in with the target's label culled; an off-centre edge target; **zoom canonicalization from each of the three starting levels: N presses saturate, the icon scale verifies the max factor, step-out reaches tapLevel, a swallowed press series still reaches max if one press lands, an inverted key is detected by scale and swapped**; asserts the op sequence, the typed failure, the coverage count, the budget, cancellation; **in every scenario, no tap op appears without a pair detection (I1)** |
| nav-golden | the worked example is true | the corrected §9.9 vector: q=(0,0), ffxi-gcn, q_des (228,0), p1 (960,274) inside the tap area, one drag of 114 px, one zoom, one tap; a boundary variant where q_des is unreachable fails target-not-confirmed, not a blind tap |
| nav-transition | the arrival and retap timing | a tap accepted but the destination appears at 2 s: the session waits the full 6 s poll and does not retap; a fading map that still names worldmap does not trigger a second tap; a delayed transition is success, not target-not-confirmed |
| nav-replay | the decisions are reproducible | recorded frames (testdata/worldmap/2026-11-01/*.jpg, the pan-travel frames, saved run frames) drive the same state sequence; the event lines match |
| nav-execute | primitives + guard | foreground refusal is typed and not retried more than once; drag duration clamp; tap after settle; abort between ops; a stale frame (atMs older than 1 s) is re-captured, not tapped (I11); a non-1920x1080 client rect refuses with unsupported-resolution before input |
| integration | seams | task step travel binds the one env; open from town and from Dungeon Select; `travel ffxi-zone3` from Dungeon Select selects the row; already-past-entry with a town target is unexpected-arrival, not ok; world progress resets the stall clock; stop during a travel lands within one op |

Fixtures available today: the 1920x1080 frames (the historical 1.96 frame is an animation frame, not a level), the centre crop + calibration, eight banner
templates, two sites' per-level captured art, and hundreds of pan-travel frames under
wvd-agent-cursor/.tmp/pan-travel (screenshots of real states, including the corner and the zoom levels).
The catalogue build adds a JSON of expected detections per frame; the replay suite pins it.

**What offline tests cannot prove:** the live client's exact rendering of the icons and banners today,
the drag's real inertia, the zoom anchor, whether a tap at level 1 takes on every node, and the screen
reader's behaviour on a new UI revision. Those are the live protocol's job.

### 15.2 Live acceptance protocol

Preconditions: the operator has explicitly requested the session (AGENTS.md §4: no input without that
request); the operator is present; the game is at a town with the world map closed; the extension is
linked to the repository root (not a worktree); the stop hotkey is known; the console log is captured;
the run is announced before it takes the foreground.

Trial matrix (25 travels, one harness script, each row recorded with its event log and frames):

| # | start state | target | expected entry |
| --- | --- | --- | --- |
| 1-5 | town, map closed | ffxi-gcn | dungeon-select |
| 6-10 | map open at a random pan/zoom (the harness zooms/pans before the travel) | ffxi-gcn | dungeon-select |
| 11-15 | Dungeon Select (after an exit) | vnh | town |
| 16-20 | town, map closed | city-royal | town |
| 21-25 | map opened at max zoom-in, target's label culled (the state the cursor branch actually observed) | ffxi-gcn | dungeon-select |

Acceptance:

- **25/25** travels succeed; **>= 23** on the first attempt (a retry is counted, not hidden).
- **Every tap has pair evidence**: the event for each tap carries the name score, the icon score, the
  level and the tap point; a tap without it is a failure of the build, not a data point.
- **p95 <= 30 s**, maximum <= 60 s, measured from the travel command to the map leaving.
- **0 navigation-caused stall stops**, 0 unsupported-resolution stops, 0 unexpected arrivals, 0
  input-ignored stops.
- Every failure produces a board card with the event log and the frame; failures are not re-run until
  they pass.

Then a **3-cycle task run** (the existing ffxi-4f task) with the navigation legs included: task-complete
3/3, no navigation failure, no stall stop on a travel; exit and re-entry times recorded against the
current 146-190 s baseline.

### 15.3 Definition of done

- The offline suites above are green; tsc clean; the full suite green at the branch merge
  (contract change).
- The live acceptance table above is complete and attached to the board card.
- The old navigators, flags and dead paths are deleted; one binding exists; the contracts doc and
  contracts.ts agree.
- The atlas and catalogue are committed with hashes and their build script; a new site can be added by
  data plus a build, without touching the navigation code.
- docs/status.md records the measurements and the acceptance; the board card is closed.

---

## 16. Risks, open questions, and the measurements Phase 0 owes

### 16.1 Measurement tickets (Phase 0)

These are the facts the design deliberately does not guess. Each is a script + a recorded result, not
code that ships. M2-M5, M7 and M8 need a focused game window and real input, and therefore an explicit
operator request (AGENTS.md §4); M1 and M6 run offline on recorded frames.

| # | Question | Method | Acceptance |
| --- | --- | --- | --- |
| M1 | What frame is the hand atlas in, and what are the world content bounds? | render strips from each atlas at known origins; localise against the other; fit the transform; clamp-pan at level 0 to measure (W,H) | one declared transform or a rebuilt level-0 atlas; bounds reproduce the clamp within 8 px |
| M2 | Is zoom anchored on the view centre or on the cursor, which key goes which way, and does saturation hold? | place a known label off-centre; press each zoom key; measure the label shift; repeat with the cursor at two positions; press zoom-in from each of the three levels N times and confirm the factor saturates at 2.4 and extra presses are no-ops | one anchor model that predicts the shift on every frame; the key direction and the saturation/step-out table recorded; the icon-scale check confirms each level |
| M3 | What is the drag's gain, minimum effective length, and behaviour per level? | 80/120/200/320/400 px drags at L0/L1/L2, each measured by a label shift; boundary and pillar starts | gain distribution per level; minimum effective drag; does a drag work above L0? |
| M4 | Is the name art screen-fixed in size, and is the name-icon offset fixed or factor-scaled? | record level 0..2 frames with two known labels; measure template self-scale and the name-icon offset at each level | one model wins (fixed 40 px rise or factor-scaled) with residuals <= 3 px; the art-size answer is recorded; both are implemented behind one function until then |
| M5 | When does a tap take, what overlays block it, and which nodes are tappable at which level? | tap a matched icon at L1; a culled-label icon at L0; with the in-game arrow and the OS cursor on the icon; 60/90/120 ms presses; the three task sites (ffxi-gcn, vnh, city-royal) at every level | the tapLevel default and press duration; the overlay rule; a per-site tappable-level table for the three task sites (other sites stay at tapLevel 1) |
| M6 | How fast is the detector on the real frames, and what are the score distributions? | run detect on the recorded corpus (all levels, non-map frames); record ms and scores | pair detection <= 250 ms; pair confidence >= 0.85 at the true site; non-map/no-target <= 0.70 |
| M7 | Which sites are catalogue-complete and travel-able? | harvest every banner/icon in the atlas; validate templates against frames; state entry kind | every travel-able site has an icon and a name that match; sites without an entry are excluded |
| M8 | Does the OS cursor overlay the icon, and is a bare move primitive needed? | capture with the OS cursor over a known icon; compare detection and tap; check whether the actuator can move without a press | if the overlay blocks, add Actuator.move(x,y) (no button) or accept a typed pointer-overlay refusal; a drag is never used to move the pointer because it presses |

### 16.2 Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| The atlas cannot be made consistent enough at level 0 | medium | the coverage prior is coarse; detection still works | Track A/Track B split (§13.8): the tap path needs a valid frame and catalogue, not a warp-free full map; a pure raster is the fallback |
| The atlas source decision stalls Phase 1 | medium | the detector and catalogue wait | Track A is scoped to one frame + anchors; a full rebuild is a separate data ticket |
| A site's name is not drawn at level 1 (UI revision) | low | pair detection fails | icon-only plus the atlas coordinate; keep the culled-label fallback; add a board card per site |
| The catalogue build needs manual label entry | medium | build effort | OCR offline or human transcription; it is a one-time data task |
| Tap at level 1 is not accepted for some node types | low | that node fails | per-site tapLevel / siteRadiusAtLevel0 descriptor (defaults 1 / legacy 60 px); a site that refuses level 1 stays out of v1; M5 measures it |
| Detection false positive on a look-alike icon | low | wrong site entered | pair + margin + atlas prior; never tap on icon-only when a name was expected; unexpected-arrival catches the rest |
| Fixed 1920x1080 assumption breaks on another setup | medium | refuse, not misclick | unsupported-resolution guard; the operator's machine is the target |
| Screen reader names a transition frame worldmap | medium | a match on a fading frame | settle then re-read; the tap is re-detected on its own frame |
| Contract change ripples (TravelFailure/TravelOutcome) | medium | full-suite churn | one commit with contracts.ts + contracts doc; full suite at merge |
| The tick-based phase slips | medium | blocking travel remains, but bounded | Phase 1 is shippable and bounded at 90 s < stall; Phase 3 is the structural fix |
| Live acceptance sessions are expensive | medium | slow feedback | the offline scenarios cover the decision logic; live sessions prove the rendering and the tap |

### 16.3 Open questions and default answers

1. **Do we keep the registration localiser?** Default: keep it as a fallback prior only. It may be
   deleted later if SEEK with the raster is reliable enough; the contract allows either.
2. **Is the search a raster or atlas-directed?** Default: atlas-directed when a pose exists, raster
   otherwise. The raster is the guarantee; the atlas is the shortcut.
3. **Do we ever tap at level 0?** Default: no. A site's tapLevel is 1 unless its descriptor sets 0
   after M5 measures a level-0 tap taking; a culled name is never inferred. Level 1 guarantees every
   name is drawn.
4. **What if two sites' pairs are both detected and overlap?** The target id decides; the other is a
   landmark. If the target's pair is ambiguous, no tap; continue the walk.
5. **What does a new site require?** One atlas crop + one name crop + an entry kind + a Dungeon Select
   row when applicable; the build refuses inconsistencies. No navigation code change.
6. **How are localized clients handled?** The catalogue may carry name aliases; the build names them.
   A language change is a catalogue rebuild, not a code change.
7. **What is the fallback if the target is genuinely absent?** not-found after the coverage walk, with
   the visited cells in the detail; the task stops typed.
8. **What about sites with no town/select screen (shrine/region)?** They are not travel-able until the
   entry screen is measured; they stay out of the catalogue.
9. **Should the task carry the party's current site (a from hint) to plan the first pan?** Default: no.
   Detection and the coverage walk are sufficient; a hint saves one drag but adds a second source of
   truth that can be stale.
10. **Should the module tap the node's icon or its label?** Default: the icon. The label banner is not
    the clickable thing (measured in src/actions/worldmap.ts:150-155: a tap on it did nothing).

---

## Appendix A. Evidence index

| Evidence | What it establishes |
| --- | --- |
| docs/status.md:1586-1615 (five-cycle run) | exit 146 s, re-entry 183-190 s; the 5th travel failed at 169 s; the blocking travel outlives the stall clock |
| docs/status.md:1624-1699 (registration live) | ladder measured [1,1.52,2.4]; live located 0.591, re-read 0.452; taps at 0.987/0.981 @ 0.67/0.68 |
| docs/status.md:1965-2000 (full atlas) | first registration with the full atlas succeeds; the zoom-out re-read still fails; fallback saved the leg in ~30 s |
| docs/status.md:1905-1927 (attempt 1) | atlas missed, sweep found the node, its tap did not open the site; leave-poll timed out on worldmap |
| docs/status.md:348-394 (pan engine fix) | pointer-motion drag works; measured pan gain 2.05; the map is 1360x1496 with a ~400x416 pan range |
| src/actions/worldmap.ts:908-1186 | the atlas navigator: pose -> plan -> pan -> zoom -> confirm -> tap; gates and budgets |
| src/actions/worldmap.ts:1219-1312 + src/actions/map-travel.ts:62-90 | the senses machine: pair find, level pinned by presses, fixed swipe loop, 30 s budget |
| src/perception/map-localiser.ts:178-239 | the NCC pyramid, the level hypothesis, the factor refine, the prior window |
| src/perception/site-finder.ts:67-120 | the icon+title pair rule and the tap point (the authority this design uses) |
| src/perception/worldmap-atlas.ts:30-129 | the measured ladder, the site table, the label geometry, the pan/tap constants |
| tests/worldmap-atlas-travel.test.ts, worldmap-registration.test.ts, map-localiser.test.ts, site-finder.test.ts | what the current tests prove (synthetic geometry and fixtures), and what they do not (live rendering, drag physics, tap acceptance) |
| wvd-agent-cursor/docs/specs/2026-11-11-cursor-control-design.md §1-6 | the cursor/arrow survey; the measured pan rates 0.23-0.31 atlas px/ms at L1; the read is the bottleneck; the drag is the direct channel |
| wvd-agent-cursor/.tmp/pan-travel/live*.log (37 sessions, 105 trials) | 12 marked ok, 11 left the map open, 1 closed; reasons: no-pose 29, site-not-found 27, no-move 18, refused 11, no-arrow 7; 310 wakes, 93 activation clicks |
| wvd-agent/.tmp/runs/*/report.json + console.log (48 runs) | 2/48 runs completed; 1/13 since 2026-11-09; 6/8 first legs landed in 45-105 s; fallbacks 47-306 s |
| wvd/src/script.py:724-762, :1056-1128, :1286-1327, :1316 | the legacy: fixed-scale node cards, one swipe vector per route, 25 tries then restart; the site's sprite carries identity and the game travels |
| testdata/worldmap/2026-11-01/*.jpg | 1920x1080 frames at the three levels (plus the historical 1.96 frame); the fixture corpus for the ladder and the detector |
| testdata/worldmap/2026-11-10-atlas-center/ + calibration.json | a level-1 crop calibrated by four banners; independent ladder/origin check |
| testdata/worldmap-nodes/{ffxi-gcn,vnh}/level-{1,2}.json | per-level icon art; a cross-check of the atlas crop |
| Internal recon notes (git-ignored): wvd-agent/.tmp/nav-recon/{legacy,current,atlas,forensics}.md | the compiled file:line evidence behind this spec; not an authority, but the map to it |

---

## Appendix B. Glossary

- **Atlas frame**: the coordinate system of the validated atlas. One atlas, one frame, declared in the
  generated module.
- **P (pose origin)**: the atlas point drawn at the strip's top-left corner. The only origin the
  geometry module publishes.
- **q (max-out offset)**: the atlas offset of the view at max zoom-out; q = P - C(1 - 1/factor). Kept
  only as a conversion for the old planner's data and for the pan relation.
- **Level / factor**: the discrete zoom step (0..2; 0 = max out, 2 = max in) and its measured scale factor (1, 1.52, 2.4).
- **Pair**: the target's icon and its name banner matched in the same frame with the catalogue's
  expected offset. The pair is the only evidence that permits a tap.
- **Tap point**: the icon's matched centre plus the site's tap offset. Never a projected atlas point.
- **Coverage cell**: one view position in the bounded search; the grid comes from the atlas content
  bounds and the strip size at level 0.
- **Op**: one primitive the executor runs (drag, key, tap, wait) plus its settle. ENSURE_MAP is a
  phase that emits these, not an op; a step is an op plus its postcondition poll.
- **Postcondition**: the fact the next observation must show for an op to count (screen changed, view
  changed, level changed, target found).
- **Settle**: the time the game gets after an op before the next capture; data, not taste.
- **Progress**: the callback after each op that resets the World's stall clock and records the event.

---

## Appendix C. Technical review findings and where they are resolved

An independent review of the 1615-line draft (24 findings) was folded in. The resolution map, so a
reviewer can re-check each one:

| Finding | Resolution |
| --- | --- |
| F1 "the tap is a projection" | corrected: the tap is the matched icon; the defect is the +-180 px window around an uncertain aim (§3.2C). |
| F2 pair-offset model | no longer assumed: fixed-rise vs factor-scaled is M4's measurement; one function, both models, generous window until then (§8.3, §8.4, G4, M4). |
| F3 wrong screen-gate module | corrected to WorldMapPerceiver in location.ts:96-106 (§8.1). |
| F4 unsupported-resolution seam | guard reads the engine's client rect; a non-1920x1080 frame is never published (§8.8, §11, §12.5). |
| F5 "every live travel" overstatement | narrowed to 6/6 zoom-out-press attempts; the 5-cycle failure was the anchor path (§3.2A). |
| F6 arithmetic slips | full-atlas error now (272,117)/(413,177); ladder error 90 px, not 67 (§3.3, §10.3). |
| A1 signature-clamp level fallback | removed; level only from a measurement; title/icon sweep or verified registration proposal; fail input-ignored if unmeasured (§8.5, §9.5). |
| A2 coverage step > pan range | grid generated from W,H; positions inside [0,W-960]x[0,H-1080]; stitch gives 2x2 with 58 % overlap (§9.2). |
| A3 1.2 s retap race | full 6 s leave poll; retap only after a stable worldmap and a fresh pair match (§9.4, nav-transition test). |
| A4 past-entry false success | typed past-entry status; entry purpose satisfied, other purposes unexpected-arrival; row targets dispatch to selectDungeon (§9.6, §12.2). |
| A5 boundary vs swallowed drag | liveness probe distinguishes them; a confirmed boundary is progress (I7, §9.2). |
| A6 centring unreachable | postcondition is the projected tap-level point inside the tap area; q_des clamped to the reachable range; corrected worked example (§9.3, §9.9, nav-golden). |
| A7 overlay remedy presses the icon | game arrow moved by a WASD nudge (no click); OS cursor has no move primitive (M8), typed pointer-overlay failure instead of a drag (§8.8, §9.8). |
| A8 level-0 tap unmeasured | tap at the site's tapLevel (default 1); level 0 only for a descriptor set from M5; M5 covers the three task sites (§9.3, §16.1). |
| A9 adapter drops dungeon-select | explicit destination dispatch before any session; test for travel ffxi-zone3 from Dungeon Select (§12.2, §15.1). |
| M1 confidence formula | site-finder formula stated; component floors give 0.882 >= 0.85, the reachable 0.84/0.82 case about 0.904; test at both (§8.4, I1, nav-detect). |
| M2 no SessionState | SessionState + Decision types; the reducer is (state, view) -> Decision (§7.2, §7.3). |
| M3 incomplete failure mapping | one row per NavFailure, including budget and input-refused (§11). |
| M4 budgets sum > 90 s | phase budgets are ceilings inside one 90 s global budget; I6 says so (§9.7, I6). |
| M5 undefined drag/tap terms | tapArea, parchment, low-ink defined; drag shortened to fit (definitions after I11). |
| M6 no left-without-tap outcome | unexpected-arrival covers it; §8.1/§9.4/§11 state it. |
| M7 frame staleness | I11: tap frame <= 1 s, decision frame <= settle + capture budget; re-capture otherwise. |
| M8 no pointer-move primitive | added M8; the design fails typed rather than drag-pressing the icon; a move op is a contract change if needed. |
| M9 missing tests | nav-golden, nav-transition, unreachable-cell, boundary, max-in/culled-label, already-past-entry, drag-sign property, zone-row integration, floor-confidence cases (§15.1, §15.2 row 21-25). |


---

## Appendix D. Builder-check questions and how this spec settles them

These six were raised by a planner reading the spec end to end. Each now has an answer in the body;
the calls made are listed at the end.

1. **Which sites, under which ids, does the v1 catalogue cover?** §13.7: travel-able = anchored in
   the chosen atlas **and** with a measured entry screen; everything else drawn is a landmark. The
   catalogue owns the id; TRAVEL_IDS becomes catalogue.travelIds. The five atlas-only sites stay
   landmarks until an entry is measured; city-dhi/city-fortress wait for anchors; city-fortress vs
   guard-fortress is one node with an alias; city-royal is one site with two aliases. The build report
   is the evidence.
2. **Is passing A1-A10 a deliverable?** §13.8 splits the work: Track A (one valid frame + catalogue
   anchors/templates; A1/A2/A6/A7/A8/A9/A10) blocks Phase 1; Track B (A3 completeness, A4 warp <= 4 px)
   runs in parallel and is a merge gate only for calling the atlas-directed search reliable. The
   atlas is a prior, not the tap authority, so a recorded residual is acceptable. The 2807x2808 mosaic
   is named as a candidate source and must be audited.
3. **Does this workstream own the live sessions?** Only on an explicit operator request
   (AGENTS.md §4). §14.2/§15.2/§16.1 say so; without one the work stops at the offline gates and the
   live numbers are provisional.
4. **What is one op?** §9.1/§9.7: an op is a primitive plus its settle, <= 800 ms; a step is an op
   plus its postcondition poll, bounded by the phase budget and abort-checked between ticks. ENSURE_MAP
   is a phase (EntryFlow) that emits tap/key/wait ops, not one op. §9.8 no longer lists open as an op.
5. **Is the tap level fixed?** Default 1, carried per site as SiteTemplate.tapLevel. A site that
   refuses level 1 stays out of v1 unless its descriptor names a level and carries a name template
   captured at that level. No level-0 tap unless the descriptor sets tapLevel 0 from M5.
6. **Where do events go in the WebUI?** Console log lines in Phase 1-2; a sampled nav log kind (last
   50 ops + outcome) in Phase 3 so a travel cannot evict a night of transitions; a dedicated panel view
   is a separate task.

Calls made, for the builder to check while reading: (a) one id per node, aliases for the two known
duplicate labels; (b) A4 recorded, not a module merge gate; (c) live work operator-gated; (d) op/step
split and EntryFlow; (e) tapLevel field; (f) WebUI scope limited to a log kind.
















