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
- Full suite after the post-review fixes: 1161 passed / 1173 total, exit 0, 273 s; focused nav/travel 150/150 + travel-adapter 21/21; tsc --noEmit clean.
- Task 6 (delete the old navigators, flip the default, remove the World whole-travel retry) is deferred until after live validation.

## Not yet ready for the full live acceptance

The final whole-branch review (9c3d219..8c1b1ec, before the C1/C2/C3 fix) said the session path was not live-ready. C1/C2/C3 are fixed, and the 2026-11-12 post-review fixes close I1/I2/I3/I5. These Important items remain:
- I6: progress is not supplied by the bindings; the World's whole-travel retry is still on (Task 6).
- I7: ffxi-gcn is absent from the catalogue; the spec's live matrix is ffxi-gcn-based.
- I8: low-ink drag start, liveness probe, and gain fitting are live load-bearing but deferred.
- C1 caveat: the literal pair.level == tapLevel gate was not added; the effective gate uses the same-frame measured level. Safe against the stale-hint route, but make it literal before full acceptance.

## Narrow live smoke test only (not the 25-travel acceptance)

If the operator chooses to run:
- Start in a town near vnh / city-royal / city-port; use one of those three targets only.
- The map is now held stable after opening before the first zoom press; still wait for the visual fade before issuing the travel command.
- Keep WVD_NAV=legacy ready as the escape; the task runner honours it.
- Do not travel to ffxi-gcn yet: its live label crop is saved (see below), but its catalogue nameAtlas/iconAtlas bridge is not wired.
- Capture the console log and every tap; a nav event must carry the pair evidence for each target tap.
- The machine needs one measurable catalogue icon at max-in; a map opened away from all three sites fails typed 'view.level is unmeasured'. This is a known Phase 0 data limitation, not a safe pass.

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
