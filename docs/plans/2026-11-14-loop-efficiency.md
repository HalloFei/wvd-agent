# Plan — loop efficiency: the stall clock, the cycle boundary, the OCR gate

Date: 2026-11-14. Owner: operator (HalloFei). Author: lead agent.
Source of the diagnosis: `.tmp/runs/2026-11-14-simple-rest-99cycles-3/module-audit.md` and the four module audits
of the same run, plus the measurements committed with this plan's discussion (no separate spec; the
binding requirements are the operator's rulings below and the existing contracts).

## Context

The 9-cycle run of 2026-11-14 took 113 min for 27 chests (242 s of wall clock per chest). The dossier
measured where it goes: travel and rest 65 %, and a ~4-5 s step floor that is a cold Python OCR spawn
inside `MapPerceiver.observe` on frames that are not maps. The operator ordered three changes, in this
order:

1. The heal must feed the stall clock, like the rest gate already does; the stall escalation must not
   fire because of a healthy heal (default: not asked).
2. The rest becomes one per N cycles (the operator wants 3). A farm cycle ends at the **Dungeon Select**
   page (after the harken's 归还), not in town; the cycle counter then decides: rest cycle -> the
   navigation module to town, inn, back; otherwise -> re-enter the floor from the select row. Chests
   respawn on each dungeon entry (operator, 2026-11-14).
3. OCR changes only after its function and usage are understood: gate the map-readout escalation to
   map-shaped frames first, and keep the real fallback.

## Global Constraints

- Repo: `wvd-agent` (the Cortico World package). Read `AGENTS.md` and follow it; `docs/specs/2026-10-24-contracts.md`
  is binding and `src/contracts.ts` mirrors it — a change to one is a change to the other in the same commit.
- Testing cadence: the **targeted** test file(s) for what changed, plus `pnpm typecheck` after every change.
  The full suite runs once, at the end of the branch, never after every edit. The commit message records the command
  that proved it.
- Commits: staged by **explicit path**; imperative subject. Task 1 and Task 3 are small, single-module changes:
  commit them on `main` (operator rule 2026-11-03, "for small changes you don't need a feature branch").
  Task 2 spans a contract, the schema, the policy, the World and the docs: it runs on the feature branch
  `feat/cycle-boundary` and is not merged without the operator's word.
- No new dependencies. No refactors outside the task. YAGNI: implement exactly the listed behaviour.
- The heal stays once per battle (operator ruling). The chest respawn behaviour is given, not to be re-measured.
- Every test must assert behaviour, not mocks. Test output must be pristine.
- Keep the operator's vocabulary: **exit-to-harken** (floor -> harken page), **exit-to-floor-select**
  (归还 -> Dungeon Select), **exit-to-town** (select -> world map -> town).

## Task 1: The heal feeds the stall clock (main, small)

**Why.** `#advanceRestGate` refreshes `#lastProgressAtMs` for a rest (world.ts:2945), but the heal branch
does not. A 62 s heal therefore trips the stall escalate (`#stallEscalateMs()` = `stallStopSeconds * 1000 / 4`
= 45 s), which is why all five `wvd.stuck` events of the last run fired 3-10 s after `healed the party`.

**Change.** In `src/world.ts`, in the heal branch (`if (this.#heal !== null)`, the `switch (decision.kind)`):
treat the heal's own progress as progress — set `this.#lastProgressAtMs = now` when the episode is created and
when the decision is `send`, `message` or `done`. Do not set it on a `wait`, and do not change the heal
session, its waits, its deadline, or the escalation code. Add a comment naming the rest gate as the precedent.

**Default the operator asked for.** No new config key. The escalation is simply not asked while a heal is
making progress; a heal that truly hangs is bounded by `HealSession.deadlineMs` (90 s), which is the heal's
own contract.

**Tests** (`tests/world.test.ts`): add a case in which a heal episode takes longer than the stall-escalate
threshold but keeps sending steps — the run must produce no `wvd.stuck` event and the heal must end. Keep an
existing stall test passing (a real dungeon hang still escalates).

**Acceptance.** `pnpm vitest run tests/world.test.ts` passes (RED first: the new test fails on the unfixed
code), `pnpm typecheck` clean, one commit on `main` touching only `src/world.ts` and `tests/world.test.ts`.

## Task 2: The cycle ends at Dungeon Select, with a rest every N cycles (branch feat/cycle-boundary)

**Why.** Today every cycle walks the party out to town (exit-to-town ~120 s), rests (62 s) and travels back
(~88 s + load), ~434 s of travel and rest per cycle. The operator's pipeline ends the cycle at the Dungeon
Select page (exit-to-floor-select) and re-enters unless a rest is due: ~111 s per non-rest cycle, ~393 s for a
rest cycle, ~205 s average at 1 rest in 3 — about 34 min of the 113 min run, measured stage by stage.

**Contract changes** (`src/contracts.ts` + `docs/specs/2026-10-24-contracts.md`, same commit):
- `TaskRest` gains `readonly every?: number` — "rest once per this many cycles", default 1 (today's behaviour).
- The leave's route context (`TaskLeaveRoute` / `policy/leave.ts` `LeaveContext`) gains
  `readonly arrivedAt: 'town' | 'dungeon-select'` — where this cycle's leave ends.
- `TaskLeave.to` is unchanged (the town site, used only by a rest cycle).
- `tasks/ffxi-4f.json`: `rest` gains `"every": 3` (the operator's configuration).

**Schema** (`src/tasks/schema.ts`): accept `rest.every` as an integer 1..100, default 1 when absent; keep
rejecting unknown fields; reject `every: 0` or non-integers with the existing `Problem` shape.
**Policy** (`src/policy/leave.ts`): when `observation.screen === 'dungeon-select'` and
`context.arrivedAt === 'dungeon-select'`, answer `arrived` instead of travelling to `context.to`.
Everything else is unchanged. Document the three exits in the module comment.
**World** (`src/world.ts`): build the leave context with the cycle's destination — a rest cycle (as decided
by the counter) keeps `to`/town, a non-rest cycle ends at the select. At the leave's arrival, the cycle-end
path (today `#beginRestGate`) decides: rest task absent -> finish the cycle as today; rest due
(`(#cyclesDone + 1) % every === 0` — the cycle now ending is `#cyclesDone + 1`, so `every: 3` rests on
cycles 3, 6 and 9) -> the current town + inn gate; not due -> `#finishCycle(false)` and re-arm
the orientation, which already travels from `dungeon-select` to the zone (`policy/orient.ts:90-92`).
The cycle counts when the select page is reached, exactly once per cycle.
**Tests**: schema (every accepted/rejected/defaulted); `tests/leave.test.ts` (arrived at the select when the
destination says so; travel when it says town); `tests/world.test.ts` (a three-cycle run with `every: 3`:
cycle 1 ends at the select with no inn visit, the third cycle visits the inn; the orientation re-enters the
floor from the select each non-rest cycle).

**Acceptance.** Targeted suites (`tests/task-schema.test.ts`, `tests/leave.test.ts`, `tests/world.test.ts`) pass,
`pnpm typecheck` clean; the branch is left unmerged for the operator's word; `git log` shows one commit per
logical step (contract/docs, schema, policy, world, tests may be one or two commits, not one per file).

## Task 3: The map-readout OCR escalates only on map-shaped frames (main, small)

**Why.** `MapPerceiver.#parse` (`src/perception/map.ts:662-666`) escalates to the Python OCR whenever the
refusal gate starts `readout-`, without any evidence that the frame is a map. Measured on saved frames
through the production perceiver: character page 4497 ms, 一键恢复 4061 ms, Dungeon Select 4344 ms, battle
panel 4405 ms, message 4016 ms, inn 4125 ms, town 4319 ms — all returning null. That is one cold OCR spawn
per tick on 7 of 9 real screens, the 4-5 s step floor.

**Change.** In `MapPerceiver.#parse`: before escalating, prove the readout is the **only** missing piece —
re-run the same pure parse with a placeholder readout (the parse already accepts a `{ readout }` override,
`parseImage(image, { readout })`); escalate only if that parse succeeds. A frame that is not structurally a
map must not spawn the process. Keep the escalation itself unchanged (same runner, same band, same bound,
same `null` on failure) so a real map with an unreadable readout still resolves.

**Blast radius.** One function in one file plus its tests. No contract change (`Observation`, `Frame`,
`MapState` and the `MapPerceiver` constructor are untouched), no schema, no report change, no config key.
The OCR process, its timeout and its env wiring are untouched.

**Tests** (`tests/map.test.ts` and/or a perception test): with an injected OCR runner that counts calls,
`observe` on the character-page, inn and town fixtures (committed under `testdata/screens/`) must make
**0** calls and answer `unknown`; the map fixture must make **0** calls and answer `dungeonmap` (its digits
parse); a map fixture whose readout cannot be read (the committed refused-readout fixtures) must make **1**
call. If no such fixture exists, say so in the report and assert the escalation decision at the `#parse`
boundary with a stub `parseImage` result instead of inventing pixels.

**Acceptance.** RED then GREEN for the "non-map frame makes no OCR call" test; `pnpm vitest run tests/map.test.ts`
(or the perception suite named) and `pnpm typecheck` clean; one commit on `main`.
