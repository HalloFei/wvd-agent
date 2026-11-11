# World-map navigation redesign — handoff

Branch/worktree: feat/nav-redesign at wvd-agent/.worktrees/nav-redesign.
Base: main @ 9c3d219. Spec: docs/specs/2026-11-12-worldmap-navigation-redesign.md.
Plan: docs/plans/2026-11-12-worldmap-navigation-redesign.md.

## State at handoff

- Task 1 (geometry/contracts): complete, reviewed. ZoomLevel 0|1|2; ladder [1, 1.52, 2.4].
- Task 2 (catalogue/detector/level): complete, reviewed. Provisional catalogue: vnh, city-royal, city-port.
- Task 3 (planner/machine): complete, reviewed. Canonicalization saturates at level 2, then steps to the tap level; pair-only confirmation; reachable placement; typed failures.
- Task 4+5 (session/executor + opt-in dispatcher): complete, reviewed after a capture-retry fix. Commits 9834eca, 5a6fe6a, 8c1b1ec. The session path is opt-in via WorldMapEnv.navigation == 'session'; the task runner and main travel binding set it. The old paths remain compiled and default for callers that omit the flag.
- Task 6 (delete the old navigators, flip the default, remove the World's whole-travel retry): deferred until after live validation.
- Live Phase 0 measurements (M1-M8) and the 25-travel acceptance are not done.

## Known gaps before a live run

1. ffxi-gcn is absent from the provisional catalogue (icon capture exists, committed name template does not; its label is culled at max-out). A task that travels to ffxi-gcn returns unknown-location. Test a town site first, or add the atlas-native name crop.
2. The detector is pair-only; there is no icon-only SEEK fallback. The machine canonicalizes to the site's tap level before SEEK, so off-screen targets rely on panning at that level; the spec's preferred pan-at-level-0 + icon-only detection is not what landed.
3. The atlas/catalogue is the legacy/capture bridge, not the validated atlas-native catalogue. Frames and measured factors are still Phase 0 data.
4. The World's whole-travel retry (ORIENT_TRAVEL_TRIES=2) still exists; Task 6 removes it. A typed session failure is attempted twice today.
5. progress is plumbed but neither production binding supplies it; the stall clock is only reset when the blocking travel returns (Phase 1). The clientSize guard has no production source yet, so a non-1920x1080 client reports capture-unavailable rather than unsupported-resolution.
6. Trace is thinner than spec 12.4: driver-originated failures do not log an outcome line, op lines carry no atMs/detection evidence.
7. Deferred Minors are in the SDD ledger; the important ones are the liveness probe, gain fitting, +/-4% levelForScale edge, key-envelope next-rung expectation, low-ink drag start, and no test of the production detect+pose branch.

## Offline checks

    cd wvd-agent/.worktrees/nav-redesign
    pnpm vitest run tests/nav-geometry.test.ts tests/nav-detect.test.ts tests/nav-plan.test.ts tests/nav-session.test.ts tests/travel-adapter.test.ts
    pnpm typecheck

Full suite at merge only.

## Live run (tomorrow)

- Operator must explicitly request the session and remain present; the game window must be foreground; the agent never starts/stops the game.
- The branch is not merged. Do not merge before the live review/acceptance. The session path is already what the two production bindings pass (navigation:'session'); WVD_NAV=legacy is the escape.
- Start with vnh / city-royal / city-port. ffxi-gcn will fail until its name template is added.
- Capture the console log and every tap; a nav event must carry the pair evidence for each target tap.
