# Simple chest opener — fixed configurable slot

Status: implementation plan, 2026-11-13. Base: `main` at `6c5ea8e` (the navigation
redesign merged). Branch: `feat/simple-chest-module`.

## Why

The live 2026-11-13 opener panel needed 11 template fields plus 1 OCR field
(薇薇安娜's `陷阱发现 85`), and Alice's `心 90` was below the partial heart
atlas's identity floor. The current parser refuses the whole panel when one
trap field is unread, and the 2.5 s second-OCR window cannot survive a ~6.8 s
OCR call. The panel stayed up; the stall fallback pressed Esc; the chest was
lost.

The opener panel geometry is fixed: two rows by three columns, the card centres
are constants. Choosing an opener needs **one slot**, not a state read. The
legacy wvd module did exactly this. This branch replaces the production
opener *choice* with a configured fixed slot and leaves the parser module for
tests and diagnostics.

## Decisions / Global Constraints

- Config key: `worlds.wvd.openerSlot`.
- Values: `top-left`, `top-middle`, `top-right`, `bottom-left`,
  `bottom-middle`, `bottom-right`. Default: `bottom-middle`. The operator's
  example is `top-right`.
- The fixed slot is the **whole opener policy**. There is no automatic
  card-value eligibility, no heart reading and no automatic "main character
  fallback": to use the main character, set `openerSlot` to the slot that
  character occupies. (Ruling: fixed-slot simplicity supersedes the parser's
  partial-data eligibility/fallback rules. Cost if wrong: the operator must
  change one config value instead of the loop detecting the main.)
- Production opener path must **not** read trap fields, hearts or OCR. The
  `由谁打开?` panel is recognised by its existing dark-band/title gate **plus
  the configured card's border** (layout readiness, no value reads); only when
  that card is drawn does the `chest-open` observation carry
  `opener: { members: [] }`.
- No contract change to `OpenerMember` is required on this branch. The parser
  and its tests remain as-is for diagnostics; they are not in the production
  opener path.
- A gate match with the configured card drawn is `chest-open`; while that
  card is still missing the answer is `unknown` at 0 (never a tap), and an
  undefined/invalid configured slot keeps the gate-only answer. QTE, loot and
  the rest of the chest flow are unchanged.
- `ChestPerceiver` keeps `openerMode: 'parse'` as its default so existing
  parser tests keep their behaviour. `src/main.ts` uses `'fixed'`.
- The QTE/loot path remains on the existing parser; only the opener choice
  changes.
- TDD for both tasks: write the failing test first, then implement.
- Per-task checks: focused tests plus `tsc --noEmit`; full suite once before
  the task commit and once at the branch end.
- Live acceptance is a lead-run, one-cycle FFXI farm run from the current
  paused dungeon. It is not a subagent task.

## Task 1: Add the configurable opener slot

**Goal:** the World config names the opener card slot, and the slot id maps to
a fixed card centre. No chest-tapping behaviour changes in this task.

**Files:**
- `src/config.ts`
- `src/perception/opener.ts`
- `scripts/world-run.ts`
- `tests/config.test.ts` (or the existing config test file)
- `tests/opener.test.ts`
- `docs/specs/2026-10-24-contracts.md`

**Requirements:**
1. Add `openerSlot: string` to `WvdConfigSection`; default
   `'bottom-middle'` in `WVD_DEFAULTS`.
2. Add the `worlds.wvd.openerSlot` property to `WVD_CONFIG_GROUP` as an enum
   with the six ids and Chinese/English labels. Keep it in the same config
   group as the other chest settings.
3. Add `openerSlotIndex(slot: string): number | null` to `src/perception/opener.ts`.
   It returns the row-major `OPENER_SLOTS` index for a valid id, null for an
   unknown id. Do not invent a fallback index.
4. `scripts/world-run.ts` accepts `WVD_OPENER_SLOT` as an optional override of
   `WVD_DEFAULTS.openerSlot`. It must pass only a valid id; an invalid value
   prints a warning and keeps the default. This is the World harness's config
   path for the live acceptance run.
5. Update the config section of `docs/specs/2026-10-24-contracts.md` with the
   key, values and default.
6. Tests:
   - default is `bottom-middle`;
   - every valid id maps to the expected index and card centre;
   - an unknown id returns null;
   - the config schema exposes the key with the six values;
   - `WVD_OPENER_SLOT` valid override and invalid fallback (test the helper or
     the script's config builder; do not spawn a game).
7. TDD evidence: the RED test must fail before the code; report it.

**Acceptance:** focused tests pass; `tsc --noEmit` clean; no production
opener behaviour change yet.

## Task 2: Use the fixed slot in the production chest path

**Goal:** on the production `由谁打开?` panel, the World recognises the panel
cheaply, waits for the configured card's border, and taps that card centre. It
never parses member values for the opener choice.

**Files:**
- `src/perception/chest.ts`
- `src/perception/opener.ts` (export the panel gate and card-border check)
- `src/main.ts`
- `src/world.ts`
- `tests/opener.test.ts`
- `tests/world.test.ts`
- `tests/readers-wiring.test.ts`
- `docs/status.md`

**Requirements:**
1. Export the existing `isOpenerPanel(data, width)` gate and a cheap
   `openerCardPresent(data, width, index)` (the parser's own card-border check)
   from `src/perception/opener.ts`; do not change their anchors and read no
   card value.
2. Add `openerMode?: 'parse' | 'fixed'` and `openerSlot?: string` to
   `ChestPerceiverOptions`, default `'parse'`. In `'fixed'` mode:
   - decode the frame once;
   - if `isOpenerPanel` passes **and** the configured card's border is drawn,
     return `{ screen: 'chest-open', confidence: 1, opener: { members: [] } }`;
   - if the gate passes but the configured card's border is absent, return
     `{ screen: 'unknown', confidence: 0 }` and do not tap; an undefined or
     invalid `openerSlot` keeps the gate-only `chest-open` for diagnostics and
     the World's invalid-slot refusal;
   - do not call `parseOpenerDetailed`, do not read trap/heart fields, do not
     call OCR;
   - otherwise continue to the existing QTE parse.
3. `src/main.ts` constructs its production `ChestPerceiver` with
   `openerMode: 'fixed'` and `openerSlot: cfg.openerSlot`. The opener OCR
   options may be removed from that construction; the map OCR and every other
   reader stay.
4. In `src/world.ts`'s `#open-chest` for `fromScreen === 'chest-open'`:
   - when `#lastObservation.opener.members.length === 0`, resolve the configured
     `cfg.openerSlot` with `openerSlotIndex`;
   - if valid, log the chosen fixed slot and tap that card's centre via
     `tapOpenerCard` under the existing pacer, and count the chest as opened on
     success;
   - if invalid, log a warning and do not tap blindly; the existing failure
     path owns the stop;
   - the existing parsed-members branch stays for tests and must not run in
     production.
5. Screen semantics: a fixed panel whose configured card is drawn is
   `chest-open`; while the card is missing it is `unknown` at 0, so the
   panel's entrance is never tapped. The panel can be tapped without reading a
   single value.
6. Tests:
   - fixed mode returns `chest-open` with empty members on an intact panel
     frame and does not call the trap reader/OCR (inject a thrower reader and
     assert it was not called);
   - a gate-true frame with the configured card's border erased is `unknown`
     at 0, not `chest-open`, and still calls no reader or tier log;
   - fixed mode still parses a QTE bar on a QTE frame;
   - parse mode remains the default and keeps the existing opener fixture
     readable;
   - World taps the configured slot (e.g. `top-right`) for an empty-member
     `chest-open` observation and never calls `chooseOpener`;
   - invalid slot warns and does not tap;
   - the production composition uses `'fixed'` and passes
     `openerSlot: cfg.openerSlot` (main wiring test or an assertion at the
     composition seam).
7. Update `docs/status.md` with the fixed-slot production path, the config
   key, and the fact that the opener parser is diagnostic/test-only.
8. TDD evidence: failing tests before code; report RED and GREEN.

**Acceptance:** focused tests and full suite pass, `tsc --noEmit` clean, and
the production World path opens the opener panel with a fixed tap.

## Final acceptance (lead)

- Full suite on the branch and on the branch's final tree.
- One live FFXI farm cycle with `WVD_CYCLES=1` and
  `WVD_OPENER_SLOT=top-right` (the config's example), from the paused dungeon.
- The live log must show the fixed-slot tap and the chest opening without an
  opener OCR read.
