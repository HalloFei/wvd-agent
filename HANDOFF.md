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
- Full suite at b297832: 1159 passed / 1171 total, exit 0, 273 s; focused nav/travel 150/150; tsc --noEmit clean.
- Task 6 (delete the old navigators, flip the default, remove the World whole-travel retry) is deferred until after live validation.

## Not yet ready for the full live acceptance

The final whole-branch review (9c3d219..8c1b1ec, before the C1/C2/C3 fix) said the session path was not live-ready. The fix addresses C1/C2/C3, but these Important items remain and were not fixed:
- I1: no stable-map hold after openWorldMap before the first zoom press (fade can swallow keys).
- I2: the past-entry screen rule is checked after the catalogue lookup.
- I3: an entry-purpose travel to a town returns ok when the party is in a dungeon; spec 9.6.1 says unexpected-arrival.
- I5: open failures are flattened to world-map-control-not-found.
- I6: progress is not supplied by the bindings; the World's whole-travel retry is still on (Task 6).
- I7: ffxi-gcn is absent from the catalogue; the spec's live matrix is ffxi-gcn-based.
- I8: low-ink drag start, liveness probe, and gain fitting are live load-bearing but deferred.
- C1 caveat: the literal pair.level == tapLevel gate was not added; the effective gate uses the same-frame measured level. Safe against the stale-hint route, but make it literal before full acceptance.

## Narrow live smoke test only (not the 25-travel acceptance)

If the operator chooses to run:
- Start in a town near vnh / city-royal / city-port; use one of those three targets only.
- Wait for the map to be visibly stable after it opens; the first zoom press is not held by a settle.
- Keep WVD_NAV=legacy ready as the escape; the task runner now honours it.
- Do not travel to ffxi-gcn (unknown-location until its name template lands).
- Capture the console log and every tap; a nav event must carry the pair evidence for each target tap.
- The machine needs one measurable catalogue icon at max-in; a map opened away from all three sites fails typed 'view.level is unmeasured'. This is a known Phase 0 data limitation, not a safe pass.

## Offline checks

    cd wvd-agent/.worktrees/nav-redesign
    pnpm vitest run tests/nav-geometry.test.ts tests/nav-detect.test.ts tests/nav-plan.test.ts tests/nav-session.test.ts tests/nav-production.test.ts tests/travel-adapter.test.ts
    pnpm typecheck

Full suite at merge only.

## Merge

Do not merge until the remaining Important items and the live validation are done. The branch is opt-in; the two production bindings pass navigation:'session', WVD_NAV=legacy is the escape.
