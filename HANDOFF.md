# World-map navigation redesign — handoff

Branch/worktree: feat/nav-redesign at wvd-agent/.worktrees/nav-redesign.
Base: main @ 9c3d219. Spec: docs/specs/2026-11-12-worldmap-navigation-redesign.md.
Plan: docs/plans/2026-11-12-worldmap-navigation-redesign.md.

## State at handoff

- Task 1 (geometry/contracts): complete, reviewed. ZoomLevel 0|1|2; ladder [1, 1.52, 2.4].
- Task 2 (catalogue/detector/level): complete, reviewed. Provisional catalogue: vnh, city-royal, city-port.
- Task 3 (planner/machine): complete, reviewed.
- Task 4+5 (session/executor + opt-in dispatcher): complete, reviewed; capture retry added (8c1b1ec).
- Final critical fix wave: 4a5648e (measure level + landmarks; C1/C2), b297832 (WVD_NAV escape; C3). Scoped re-review: all three ADDRESSED, no new Critical/Important (2 new Minors).
- 2026-11-12 post-review fixes: 3cde27b — I1 stable-map hold after open, I2 past-entry before the catalogue, I3 town target on a dungeon screen is unexpected-arrival, I5 open failures keep their typed reason. 7de8a4a — live label crops/templates from the operator's three zoom-level shots.
- 2026-11-12 HAND-ATLAS AUTHORITY (operator ruling): the hand-made 2108x1988 full map is the navigation authority. The committed 1360x1496 site table is no longer read for positions. `hand-sites.ts` carries the measured hand-frame positions for the live task's three targets (city-royal, ffxi-gcn, vnh), converted by 0.625 = localiser factor 1.5 / game factor 2.4; `MAP_CONTENT` is 1317.5x1242.5; pair offsets are `scales`; the white hit circle is the pair window and tap region. city-port and the remaining sites are absent until annotated in the hand frame.
- Full suite after the hand switch and live fixes: 1161 passed / 1173 total, exit 0; focused nav 72/72; tsc clean.
- 2026-11-13 live-run fixes: the session falls back to the hand-atlas localiser when no catalogue icon is visible; canonicalization tolerates an unmeasured frame after the 3-E saturation and the Q step-outs; `levelForScale` includes the +4% edge; the side gate has a 16 px mirror slack. Live edge-case details below.
- 2026-11-13 LEVEL-2-ONLY NAVIGATION (operator ruling): canonicalize with three E presses and stay at level 2; no Q step-out, no level-0 coverage, no level-1 tap. `tapLevel` defaults to 2; a level-2 planner computes the target screen from `stripOrigin + factor * (targetAtlas - pose.origin)`, pans at level 2 only until the target is inside the tap area, and taps its icon/circle centre. A detected pair must still pass I1; without a pair the pose + catalogue coordinate are the tap authority. Focused nav tests 84/84; full suite follows.
- 2026-11-13 FULL HAND CATALOGUE: all nine world-map sites are annotated in the hand atlas. Crops/templates are saved under testdata/worldmap-live/2026-11-13/templates (icon+name PNG, manifest with grayscale base64, contact sheet); src/navigation/worldmap/hand-sites.generated.ts carries them. buildCatalogue() returns all nine at hand positions. The pair vector is iconHand - nameHand converted by 0.625; the target screen offset is stripOrigin + factor * (handToLevel0(target) - pose.origin), where the pose comes from the pair/landmark/localiser. Icon art is the captured level-2 art for ffxi-gcn/vnh, the legacy crop for city-royal/city-port, and the hand crop for the other five; names are the committed banners plus the live FFXI label.
- Task 6 (delete the old navigators, flip the default, remove the World whole-travel retry) is deferred until after live validation.

## Not yet ready for the full live acceptance

The final whole-branch review (9c3d219..8c1b1ec, before the C1/C2/C3 fix) said the session path was not live-ready. C1/C2/C3 are fixed, and the 2026-11-12 post-review fixes close I1/I2/I3/I5. These Important items remain:
- I6: progress is not supplied by the bindings; the World's whole-travel retry is still on (Task 6).
- I8: low-ink drag start, liveness probe, and gain fitting are live load-bearing but deferred. The first live attempt hit the missing liveness probe: a no-move north-west drag was fatal before the target was re-read.
- Hand catalogue scope: all nine sites are in the catalogue/data. The six sites whose icon uses the hand crop have not been live-validated (their hand crops scored lower against the screen art); the live task's three targets use the captured/legacy art. The hand positions are measured from the grid (±5 hand px).
- The city-royal pair crosses its label axis by ~7 px, which is why the side gate has a 16 px slack.
- Live arrival: a target tap can land in a 3D town with an arrival story dialogue. The current screen reader calls that `unknown`/`chest-opening` (0.2-0.6), so the task's `expect screen: town` fails as unexpected-arrival even though the map left. This is a real blocking classifier gap for town targets with a first-time cutscene.
- The live CLI can hit a native koffi fatal (`win32-native.mjs:51`) when a second engine child starts for the next command; a new engine reconnects and the input already landed. Treat repeated CLI invocations as one-shot and re-check the screen before further input.
- C1 caveat: the literal pair.level == tapLevel gate was not added; the effective gate uses the same-frame measured level. Safe against the stale-hint route, but make it literal before full acceptance.

## Narrow live smoke test only (not the 25-travel acceptance)

If the operator chooses to run:
- The live task's three targets are city-royal, ffxi-gcn and vnh; they are the hand-authority catalogue.
- Start in town, target one of those three. city-port and every other site are not in the hand-authority catalogue yet.
- The map is held stable after opening before the first zoom press; still wait for the visual fade before issuing the travel command.
- Keep WVD_NAV=legacy ready as the escape; the task runner honours it.
- The positions are measured from the hand atlas grid; treat the first run as frame validation and capture the console log/any miss.
- Capture the console log and every tap; a nav event must carry the pair evidence for each target tap.
- The marker map can open on empty parchment; the session now falls back to the hand-atlas localiser and accepts the canonical key sequence when no level is measurable. A target is still confirmed only by a pair.

## Switching the navigator

The session path is opt-in through `WorldMapEnv.navigation`:

- `'session'` — the new hand-atlas/navigation machine; the task runner, the main travel binding and the live CLI now default to it.
- `'legacy'` — the measured old atlas path; `WVD_NAV=legacy` selects it.
- `'senses'` — the old senses/pointer path; `WVD_NAV=senses` selects it on the CLI.

This is an environment/binding switch, not a live hotkey: set `WVD_NAV` before starting the task, or edit the binding. The old paths stay compiled until Task 6. The task runner's entry path always uses `session` (it reads `WVD_NAV=legacy`/`senses`).

## Canonical zoom operation

The session path is enabled and does perform it on every travel: three **E key presses** (not a mouse tap on the `+` button) to saturate max-in, then a Q step to the tap level; SEEK may press Q again to level 0. Since the live frame often carries no catalogue icon, canonicalization now accepts the declared sequence when the level is unmeasured and lets the first pair/landmark correct it. A target tap still requires a matched pair.

## Live verification (2026-11-13)

Attempted from town with `tasks/test_worldmap_navigation.json` (city-royal -> ffxi-gcn -> vnh, three cycles). The task did **not** complete; the findings are:

- The first run failed after three E presses with `view.level is unmeasured`: the max-in view had no catalogue icon. Fixed by the hand-atlas localiser fallback and an open-loop canonical assumption.
- The second run reached level 0, but the target was not detected: vnh's icon scale sat on the +4% edge (null level) and city-royal's icon centre is ~7 px left of the label centre, so the strict side gate rejected it. The inclusive edge and 16 px side slack now detect city-royal at confidence 1.0 (name 0.977, icon 0.962) and vnh at 0.919.
- The third run tapped the city-royal target; the map left and a 3D town with an arrival story dialogue appeared. The screen reader reports `unknown` (0.2) / `chest-opening` (0.6), so LEFT returns unexpected-arrival and the task's `expect town` fails.
- Manual space/tap advanced the story, but the same dialogue remained; the engine child also crashed with a native koffi fatal on a later CLI command and reconnected. Live input was stopped there.

So the navigation **reaches and taps the target**, but arrival into a town with a first-time story dialogue is not classified as `town`; the three-cycle verification is not complete. A clean retry needs a save where the city-royal cutscene has already been seen, or a target path without an arrival cutscene; the operator must clear the current dialogue.

## Live label templates (2026-11-12)

`testdata/worldmap-live/2026-11-12/labels/` holds the operator's three zoom-level shots, cropped label banners, `manifest.json` (id, label, level, rect, PNG, grayscale base64) and `contact.png`.

- Assumed: shot-a = level 2, shot-b = level 1, shot-c = level 0. Label crop heights are 34-35 px at all levels, so `nameScaleMode='fixed'`, `nameScaleAtLevel0=1`.
- ffxi-gcn, vnh and mage-trial labels are cut. ffxi-gcn now has a live name template; vnh has all three levels; mage-trial has levels 1-2 and is not in `WORLD_MAP_SITES`.
- Not yet wired into `buildCatalogue`: `nameAtlas` needs the icon-to-label screen vector in a known-level full frame, divided by that level's factor (or an atlas-anchored capture). The crops are the template half; the atlas anchor is the remaining measurement.

## Offline checks

    cd wvd-agent/.worktrees/nav-redesign
    pnpm vitest run tests/nav-geometry.test.ts tests/nav-detect.test.ts tests/nav-plan.test.ts tests/nav-session.test.ts tests/nav-production.test.ts tests/travel-adapter.test.ts
    pnpm typecheck

Full suite at merge only.

## Merge

Do not merge until the remaining Important items and the live validation are done. The branch is opt-in; the two production bindings pass navigation:'session', WVD_NAV=legacy is the escape.
