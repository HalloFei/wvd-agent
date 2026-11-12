# World-Map Navigation Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the four world-map navigators with one target-first TravelSession that detects a site's icon+name pair in the frame, uses a measured zoom level and a bounded coverage walk, and emits small verified operations, then wire it as the single travel path.

**Architecture:** A pure `src/navigation/worldmap/` module (geometry, catalogue adapter, detector, planner/state machine, executor/session driver) sits between the World/task callers and the existing Actuator/capture path. The frame's icon+name pair is the tap authority; the atlas is only a search prior. Phase 1+2 offline: the new module and its integration are implemented and tested without live input. The atlas-native catalogue build and the Phase 0 live measurements (M1-M8) remain the data project described in the spec.

**Tech Stack:** TypeScript 5.9, Node 22, vitest 2.1, existing `src/perception/match.ts`, `src/engine/child.ts`, `src/contracts.ts`.

**Spec:** `docs/specs/2026-11-12-worldmap-navigation-redesign.md` (read §3-§4 for the diagnosis, §7-§10 for the contract, §11-§12 for failures/integration, §15 for the tests).

## Global Constraints

- One geometry convention: `MAP_STRIP = {x:480,y:0,width:960,height:1080}`, `C = (480,540)`, `ZOOM_LADDER = [1, 1.52, 2.4]` (three levels: 0 = max out, 2 = max in); `screen(a) = stripOrigin + factor*(a - origin)`; `q = origin - C*(1 - 1/factor)`; the strip centre shows `origin + C/factor`. No second convention.
- The tap authority is the target's icon+name pair matched in the same frame. No tap without a non-null `tapPoint` and `confidence >= 0.85` (formula: `min(icon,name) + 0.1*max(icon,name)`, capped at 1). The atlas is never consulted for the tap point.
- Canonical zoom: saturate max-in with `ZOOM_LADDER.length` (=3) zoom-in ops; verify an icon scale equal to 2.4 within 4%; then step out to the target level and verify each step. Three zoom-ins from any state end at level 2 (max in); level 1 is one zoom-out, level 0 two. The pressed count is never the state; the icon scale is.
- A tap happens only at the site's `tapLevel` (default 1). A site whose tapLevel is 0 needs a measured descriptor; no level-0 tap otherwise.
- Ops: one primitive + settle <= 800 ms; a step adds the postcondition poll. Session budget 90 s hard; phase budgets are ceilings inside it. Cancellation is checked before every op and between poll ticks.
- Fixed client 1920x1080: read the engine's client rect at session start and refuse with `unsupported-resolution` if it differs; never infer it from a frame.
- Failure union: `world-map-not-open | not-found | target-not-confirmed | input-refused | input-ignored | unexpected-arrival | unsupported-resolution | cancelled | budget`. No free-text branching.
- Existing conventions from `AGENTS.md`: contracts.ts mirrors contracts spec; `tsc --noEmit` after every change; focused vitest after edits, full suite at task end; commit staged by explicit path.
- No game input and no live game process in this plan. All tests use fixtures/synthetic images/fake actuators.

## Scope and deliberate omissions

- In scope: the new module, its tests, its integration as the default travel path, and retirement of the four old navigators on this branch.
- Out of scope (data project, spec §13/§16): rebuilding/validating the atlas, the atlas-native catalogue build, M1-M8 live measurements, and the 25-travel live acceptance. The catalogue adapter is provisional and isolated behind `catalogue.ts`; every real-data assumption is named in the tests.
- The diagram in `docs/specs/2026-11-12-worldmap-navigation-pipeline.drawio` is the module map; the spec is the binding authority.

## Review Focus

- A zoom series that is swallowed or uses the inverted key: saturation must still end at max and the icon-scale check must reject a wrong level.
- A target at a world edge where the exact centre is unreachable: the postcondition is the projected tap-level point inside `tapArea`, never "centred".
- A drag that produces no movement at a pan boundary versus a swallowed drag: the liveness probe must distinguish boundary from input-ignored.
- A task travel to a Dungeon Select row and a travel that starts already past the entry: the row must still dispatch to `selectDungeon`; a past-entry screen must not return an unconditional ok.
- A delayed map transition after a tap: no 1.2 s retap; wait the full leave poll and re-detect on a stable map.

---

### Task 1: Geometry and contracts

**Files:**
- Create: `src/navigation/worldmap/geometry.ts`
- Create: `src/navigation/worldmap/contract.ts`
- Test: `tests/nav-geometry.test.ts`

**Interfaces:**
- Consumes: `Point`, `PixelRect`, `RgbaImage`, `ScreenId`, `MatchTemplate` from `src/contracts.ts` and `src/perception/match.ts`.
- Produces: `MAP_STRIP`, `STRIP_CENTRE`, `SCREEN_CENTRE`, `ZOOM_LADDER`, `ZOOM_KEYS = {in:0x12,out:0x10}`, `ZoomLevel`, `factorOf(level)`, `levelForScale(scale): ZoomLevel | null`, `Pose`, `screenOf`, `atlasOf`, `originFromQ`, `qFromOrigin`, `viewCentreAtlas`, `clampQAtLevel(q, content, level)`, `projectionAtLevel`, `tapAreaRect()`, `parchmentRect()`; all contract types from §7.2 including `SiteTemplate` (with `MatchTemplate` icon/name, `iconScaleAtLevel0`, `nameScaleMode`, `nameScaleAtLevel0`, `entry`, `siteRadiusAtLevel0?`, `tapLevel`), `SessionState` and `Decision`.
- The geometry module imports nothing from `src/actions/` or `src/perception/map-localiser.ts`.

- [ ] **Step 1: Write the failing tests** in `tests/nav-geometry.test.ts`: round-trip `atlasOf(screenOf(a, pose)) == a` for all three levels and random origins inside `{width:1360,height:1496}`; `screenOf(origin) == (480,0)`; `screenOf(viewCentreAtlas(pose)) == (960,540)`; q/P round-trip within 1 px; `clampQAtLevel` is the q window at that level: min = -C*(1-1/f), max = W - 960/f - C*(1-1/f). For the stitch content at level 0 it yields `[0,400]x[0,416]`; for a 2108x1988 content at level 0 `[0,1148]x[0,908]`, and at level 2 (max in) `[-280,1428]x[-315,1223]` (C=(480,540), f=2.4); `projectionAtLevel({x:708,y:365}, {x:228,y:0}, 1) == (960,274)`; `tapAreaRect()` is inside the strip and excludes the bottom band.
- [ ] **Step 2: Run the test** `pnpm vitest run tests/nav-geometry.test.ts` and verify it fails because the module does not exist.
- [ ] **Step 3: Implement `geometry.ts` and `contract.ts`** exactly to the interfaces above. The formulas are in spec §10.2-§10.4; `Pose` carries `origin` (P), `level`, `factor`, `score`, `by`. `q` is only a conversion. `SessionState` fields: `phase`, `target`, `purpose`, `startedAtMs`, `budgetMs`, `level`, `keyDirection`, `gain`, `q`, `coverage`, `attempts`, `lastEvidence`. `Decision` is the `op | done | failed` union.
- [ ] **Step 4: Run the test** and verify all pass; run `pnpm typecheck`.
- [ ] **Step 5: Commit** `git add src/navigation/worldmap/geometry.ts src/navigation/worldmap/contract.ts tests/nav-geometry.test.ts && git commit -m "feat(nav): geometry and session contracts"`.

### Task 2: Catalogue adapter, pair detector, level measurement

**Files:**
- Create: `src/navigation/worldmap/catalogue.ts`
- Create: `src/navigation/worldmap/detect.ts`
- Test: `tests/nav-detect.test.ts`

**Interfaces:**
- Consumes: Task 1 types; `findTemplate` from `src/perception/match.ts`; existing `WORLD_MAP_SITES`, `LABEL_ANCHORS`, `WORLD_MAP_SIZE` from `src/perception/worldmap-atlas.ts`; `LOCATIONS` from `src/perception/locations.ts`; `capturedArt` from `src/perception/site-art.ts`.
- Produces: `buildCatalogue(): ReadonlyMap<string, SiteTemplate>` (SiteTemplate is Task 1's contract type); `detectTarget(image, target, options): PairMatch | null`; `measureLevel(pair, target): ZoomLevel | null`; `pairOffset(target, level): Point`.
- The provisional adapter (Phase 0 bridge, file comment): include a `WORLD_MAP_SITES` entry only when it has both an icon source and a name source. Icon: `capturedArt(id, 1)` when present (iconScaleAtLevel0 = 1/1.52), else the legacy icon crop (top 68.7%, iconScaleAtLevel0 = 0.45). Name: `LABEL_ANCHORS` entry when present (nameAtlas = anchor.at + half the template; nameScaleMode 'fixed'; nameScaleAtLevel0 = 1), else the `LOCATIONS` labelBand (nameScaleAtLevel0 = 0.675, fixed; nameAtlas = site.x/y + (0, 48)). `ffxi-gcn` has an icon capture but no committed name template (its label is culled at max-out); it is excluded from the provisional catalogue and recorded as a data gap for the atlas-native build — the detector tests use synthetic templates, not the real bridge. Travel-able ids in this bridge are the entries the build returns; Task 5 treats a missing catalogue id as unknown-location.

- [ ] **Step 1: Write the failing tests** in `tests/nav-detect.test.ts` with a synthetic 1920x1080 image: stamp a target icon and name at known screen positions at level 1; assert the pair is found, `tapPoint` is within 4 px of the icon centre, `confidence >= 0.85` at component floors 0.82/0.80, and `measureLevel` returns 1; a name present but icon absent returns null; an icon-only frame returns null when a title is required; a wrong-site banner is not the target; a name score below floor + 0.04 is rejected (findTemplate returns one score, not a second-best margin — do not invent a margin API); both `nameScaleMode` values are exercised; the provisional catalogue returns exactly the entries with both an icon and a name source, every entry has an entry kind, and `ffxi-gcn` is absent with a comment naming the data gap.
- [ ] **Step 2: Run the test** and verify it fails.
- [ ] **Step 3: Implement `catalogue.ts` and `detect.ts`** per spec §8.3-§8.5. Detection order: name search over the strip at the art scale(s) the site declares; icon search near the expected centre at `factor(L) * [0.96,0.98,1.0,1.02,1.04]`; pair geometry check with the selected `nameScaleMode`; confidence formula; level from the icon scale divided by `iconScaleAtLevel0`; reject a name score below `minNameScore + 0.04` (the detector has no second-best margin from findTemplate); no atlas/registration call.
- [ ] **Step 4: Run the test** and `pnpm typecheck`; verify pass.
- [ ] **Step 5: Commit** `git add src/navigation/worldmap/catalogue.ts src/navigation/worldmap/detect.ts tests/nav-detect.test.ts && git commit -m "feat(nav): catalogue bridge, pair detector and level measurement"`.

### Task 3: Planner and state machine

**Files:**
- Create: `src/navigation/worldmap/plan.ts`
- Create: `src/navigation/worldmap/machine.ts`
- Test: `tests/nav-plan.test.ts`

**Interfaces:**
- Consumes: Task 1 contract/geometry, Task 2 `detectTarget`/`measureLevel` types; `SessionState`, `WorldMapView`, `Decision`, `NavOpEnvelope`.
- Produces: `createSessionState(target, purpose, now, budgetMs?): SessionState`; `type Step = { state: SessionState; decision: Decision }`; `next(state, view): Step` (pure: returns the next state plus the decision, never mutates the input); `coverageGrid(content): Point[]`; `planSeek`, `planConfirm`, `canonicalizeLevel` helpers as needed. The state must carry the phase, measured level, attempts, coverage and last evidence forward, because Task 4 drives it one op per observation.
- The reducer is pure: no `actuator`, `sleep`, `Date.now` (time comes from `view.atMs`), no I/O. Phase order: `ensure-map → seek → plan-view → set-level → pan → confirm → tap → tap-retry → left`; budgets and attempt counts live in state.

- [ ] **Step 1: Write failing tests** in `tests/nav-plan.test.ts`: a fake view sequence drives (a) target visible at level 1 → a tap op with the detected point; (b) target not visible, pose known → a drag toward the target cell; (c) no pose → a coverage drag; (d) all cells covered → `not-found`; (e) canonicalization from each starting level emits N zoom-in ops, then step-out ops to tapLevel; (f) a stale/swallowed drag with a live liveness probe marks a boundary, without the probe it becomes input-ignored; (g) a projected L1 point outside `tapArea` after the best reachable placement returns `target-not-confirmed`; (h) unknown level with no detection returns `input-ignored`; (i) no decision can emit a target tap without a pair in its view.
- [ ] **Step 2: Run the test** and verify it fails.
- [ ] **Step 3: Implement `plan.ts` and `machine.ts`** per spec §9. The coverage grid comes from `content` and `clampQAtLevel`; the projection is `projectionAtLevel`; CONFIRM implements "tap now / zoom and tap / bring it in / fail"; TAP polls via a `wait` op, then retries only after a stable map and a fresh pair; LEFT classifies the expected screen and returns `unexpected-arrival` otherwise. Budgets: seek 45 s, set-level 6 s, centre 6 s, confirm+tap 20 s, left 8 s; the 90 s global is checked in `next`.
- [ ] **Step 4: Run the test** and `pnpm typecheck`; verify pass.
- [ ] **Step 5: Commit** `git add src/navigation/worldmap/plan.ts src/navigation/worldmap/machine.ts tests/nav-plan.test.ts && git commit -m "feat(nav): planner and travel state machine"`.

### Task 4: Executor and session driver

**Files:**
- Create: `src/navigation/worldmap/execute.ts`
- Create: `src/navigation/worldmap/session.ts`
- Test: `tests/nav-session.test.ts`

**Interfaces:**
- Consumes: Task 1-3; `Actuator`, `Frame`, `Observation`, `ActionResult` from `src/contracts.ts`; `buildCatalogue`, `detectTarget`.
- Produces: `OpExecutor` with `execute(op: NavOpEnvelope): Promise<ActionResult>` (foreground-guarded primitive + settle; abort check; calls `progress` and `log`); `TravelSession` with `observeNext(): Promise<WorldMapView>` (fresh capture + decode + screen + detect + geometry) and `next(view): Step` (Task 3's Step: state + decision); `runTravel(target, env, purpose): Promise<NavOutcome>` (the Phase-1 loop: observe → next → execute → progress → repeat, 90 s budget). Mapping to `TravelResult` belongs to Task 5.
- `env` shape: `{ actuator, capture, observe, sleep, now, abort?, log?, progress?, clientSize?, perceive? }`; `perceive?` is the test seam (`(frame, screen) -> Promise<WorldMapView>`); production omits it and `observeNext` runs the real capture→gate→detect→geometry pipeline. No game process in tests.

- [ ] **Step 1: Write failing tests** in `tests/nav-session.test.ts` with a fake game and a fake `perceive` sequence (so the loop is tested without image fixtures): drags move the view by a settable gain; keys change the level; tap near the target leaves the map; test the full loop reaches `entered: dungeon-select` for a dungeon target and `entered: town` for a town target; a swallowed first tap retries after the stable poll; a not-foreground refusal returns `input-refused`; an abort between ops returns `cancelled`; `progress` is called after every op; a 91 s clock returns `budget`; the executor's drag uses >= 80 px and the settle.
- [ ] **Step 2: Run the test** and verify it fails.
- [ ] **Step 3: Implement `execute.ts` and `session.ts`** per spec §12.2. `runTravel` is the Phase-1 adapter: destination-kind dispatch is Task 5's job; here it runs a session for a resolved target. Every op: execute, `progress?.()`, emit a `NavEvent` line, observe next view; abort before the op and between polls; deadline = startedAt + budgetMs.
- [ ] **Step 4: Run the test** and `pnpm typecheck`; verify pass.
- [ ] **Step 5: Commit** `git add src/navigation/worldmap/execute.ts src/navigation/worldmap/session.ts tests/nav-session.test.ts && git commit -m "feat(nav): op executor and travel session driver"`.

### Task 5: Integration as the single travel path

**Files:**
- Modify: `src/actions/worldmap.ts` (replace `travelTo` body with the dispatcher; keep `openWorldMap`, `selectDungeon`, and the measured open controls)
- Modify: `src/tasks/runner.ts` (one env builder; pass purpose `'entry'` for entry steps, `'leave'/'orient'` as appropriate)
- Modify: `src/main.ts` (one `createTravelEnvironment`; delete the WVD_LOCALISER/WVD_ATLAS/WVD_NAV navigation switches from the travel binding)
- Modify: `src/contracts.ts` (`TravelFailure` gains `target-not-confirmed`, `input-ignored`, `unexpected-arrival`, `unsupported-resolution`; `TravelOutcome` gains optional `entered` / `alreadyPastEntry`)
- Modify: `docs/specs/2026-10-24-contracts.md` §10 in the same commit
- Test: `tests/travel-adapter.test.ts` (new), and update `tests/task-run.test.ts` if the binding changes

**Interfaces:**
- Consumes: `runTravel`/`NavOutcome`, `buildCatalogue`, existing `selectDungeon` and `openWorldMap`.
- Produces: `travelTo(id, env, purpose)` dispatch order: unknown/control -> unknown-location; `entry.kind === 'dungeon-select'` -> `selectDungeon(entry, env)`; screen dungeon/dungeonmap -> typed past-entry (entry purpose ok only for a dungeon target; a town target and every other purpose unexpected-arrival), and this screen rule runs before the catalogue lookup; a world-map id missing from the provisional catalogue -> unknown-location; otherwise `openWorldMap(env)` (the EntryFlow) then `runTravel(target, navEnv, purpose)` and map the NavOutcome per spec §11. `WorldMapEnv` gains an optional `purpose?: 'entry' | 'leave' | 'orient'` (default 'entry'); the task runner passes 'entry', the main travel binding passes 'orient'. One navigation-env builder in session.ts is used by both callers. Old navigators stay compiled but unreachable.

- [ ] **Step 1: Write failing tests** in `tests/travel-adapter.test.ts`: `travel ffxi-zone3` from Dungeon Select calls `selectDungeon` and never opens the world map; a town target while the screen is dungeon returns `unexpected-arrival`, not ok; a world-map site opens the map then dispatches to `runTravel`; a missing catalogue id becomes unknown-location; a control id refuses; an unknown id refuses; both bindings pass the same actuator/capture/purpose through the one env builder.
- [ ] **Step 2: Run the test** and verify it fails.
- [ ] **Step 3: Implement the dispatcher and env changes** per spec §11-§12.2. Do not delete the old navigators yet; the dispatcher simply never calls them. Keep the old exports compiling for one more task.
- [ ] **Step 4: Run the new test, `pnpm typecheck`, and the existing travel tests that still compile**; verify pass.
- [ ] **Step 5: Commit** `git add src/actions/worldmap.ts src/tasks/runner.ts src/main.ts src/contracts.ts docs/specs/2026-10-24-contracts.md tests/travel-adapter.test.ts && git commit -m "feat(nav): one travel dispatcher and environment"`.

### Task 6: Retire the old navigators, full suite, docs

**Files:**
- Modify: `src/actions/worldmap.ts` (delete `travelViaAtlas`, `travelBySenses`, `locateView`, `clampToNorthWest`, `zoomToMaxOut`, `zoomInOneStep`, `confirmAt`, `iconTemplateFor`, `iconScalesAt`, `labelScalesAt`, the template spiral; keep `openWorldMap`/`openFrom` as the EntryFlow and `selectDungeon`)
- Delete: `src/actions/map-travel.ts` and its test `tests/map-travel.test.ts`
- Modify/Delete: `tests/worldmap-action.test.ts`, `tests/worldmap-atlas-travel.test.ts`, `tests/worldmap-registration.test.ts`, `tests/map-localiser.test.ts` (remove tests of deleted paths; keep only what still has a caller)
- Modify: `src/world.ts` (remove whole-travel retries; travel failures are typed and not retried as a whole)
- Modify: `docs/status.md` (record what landed and what waits on Phase 0)
- Test: full suite

**Interfaces:**
- Consumes: Task 5's dispatcher.
- Produces: no import of a deleted module; full suite green; `tsc --noEmit` green.

- [ ] **Step 1: Run the current full suite** and record the baseline (expected 1048+ tests).
- [ ] **Step 2: Delete the old paths and their tests**, leaving no dangling imports; update `src/world.ts` retry policy and `docs/status.md`.
- [ ] **Step 3: Run `pnpm typecheck` and the full suite**; fix only breakage caused by the deletion. If an old test asserts a deleted function's behavior, delete it with the function; if it asserts a survive behavior, rewrite it against the new path.
- [ ] **Step 4: Commit** `git add -A src tests docs/status.md && git commit -m "refactor(nav): retire the old world-map navigators"`.

## Self-Review

- Spec coverage: Tasks 1-4 cover §7-§10; Task 5 §11-§12; Task 6 the one-path requirement. The atlas/catalogue build and live M1-M8 are explicitly out of scope (data project) and named in the spec.
- Step scan: each task has one failing test, one run, one implementation, one pass, one commit; no undecided steps.
- Type consistency: `SiteTemplate`, `PairMatch`, `Pose`, `SessionState`, `Decision`, `NavOpEnvelope` are defined in Task 1/2 and consumed by name in Tasks 3-5.
- Review Focus: five risk rows, each with a test in Task 3/4/5.
- Proportion: plan ~300 lines for a multi-file module; code is not transcribed.

## Execution Handoff

Subagent-driven development is the chosen method (operator instruction). Implement tasks in order; one implementer and one fresh reviewer per task; fix loop per the skill; final whole-branch review on the most capable model; live validation remains operator-gated.
