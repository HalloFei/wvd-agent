# The danger vignette is a party state, and the heal is its licence

2026-12-01. Card `t-mx4qxwkx-dzzdw6`.

## The observable that started it

A run that walked into the low-HP danger vignette answered `unknown 0.20` for 1 383 ticks, asked the
model five times, pressed Esc five times into a frame with no modal, and stopped on the 180 s stall
clock — with the heal owed the whole time. Run `.tmp/runs/2026-12-01-soak-100/seg-01`:

```
02:48:34 exit arrived: the screen is combat   -> a battle
02:49:09 STATE running | chest-opening | chest
02:49:20 STATE running | unknown | chest      <- the vignette frame; never named again
02:49:21 info wvd: the exit waits for the heal (owed)
...
02:52:25 STATE stopped | unknown | chest | nothing changed for 180 s
```

## The mechanism, in five clauses

**M1 — the cause is a party state, not a screen.** While a party member's HP is under the game's
floor, the game draws a full-screen danger vignette: the scene *and the HUD drawn over it* dim and
warm into a dark red-brown. Its cure is the party heal (一键恢复); when the HP is back the vignette
lifts and the frame looks normal again. (Operator's live knowledge; the lift is measured by the run
that lands the heal, not by this repository yet.)

**M2 — it lands on the evidence that names the frame.** `screens.ts` gives `dungeon` one evidence,
the minimap arrow, and `minimap.ts` tests it absolutely (`r>160, g>130, b<110`). On the committed
frame the arrow's brightest pixel is `(124,115,0)` against `(213,218,1)` on a normal 3-D view: same
hue, 0.55 of the level, **0 px** against a floor of 8. `dungeon` support 0.00, nothing wins, the HUD
perceiver refuses at 0.20.

**M3 — the dimming is the whole frame, UI included.** Party strip near-white ink above luma 200:
3 448 px → 394 px, p99 224 → 185. Minimap corner above 200: 263 px → 0 px. Every absolute threshold
in `facts.ts`/`minimap.ts` is out of its calibrated band while the vignette is up.

**M4 — the heal's own evidence survives it.** Template reads are Pearson correlations, invariant to
a gain: the character-page close tile scores **0.910** at gain 1.00/0.85/0.75/0.65 (floor 0.7), the
一键恢复 dialog **1.000** at every gain. The loop can prove every heal step under the vignette; it
cannot name the frame the episode would start from.

**M5 — so the cure is gated on the diagnosis.** The episode may only enter from a named
`dungeon`/`dungeonmap` frame with `mode === 'dungeon'`, or from a `character-page` frame
(`src/world.ts`), and its CARD step needs `settled` = mode dungeon && screen dungeon && stable ≥ 3.
The frame is unnamed and the mode is frozen at `chest` — a modal mode, which `advanceMode` leaves
only after two *named* frames. The stall ladder's fallback is Esc, wrong by construction on a frame
with no modal.

> **The defect in one sentence:** the heal is the only cure for the party state, and the heal can
> only start from a reading that the party state destroys.

## The decision

The frame must **not** be named. It is unnameable while the vignette is up, and forging a `dungeon`
from a structural anchor would name a dimmed *town* a farm view too (the town draws the same six
cards, and its own rule-out — the shop-band ink — is also dead under the vignette). The card's second
acceptance clause is the right one: **the reader reports a non-modal reason the loop can act on.**

The licence has four clauses, and the implementation is exactly them:

1. one frame answers *the party is in the game's danger ink* from evidence a global exposure change
   cannot move;
2. that answer licenses **one** act — the heal episode — and nothing else: no walk, no map, no
   route command;
3. every step after it still verifies itself by template read;
4. the licence dies with the heal (the lift window), so the next frames name the farm view again.

## The shape

| piece | module | answers |
| --- | --- | --- |
| the read | `src/perception/party-strip.ts` (new) | *is a party member's HP value drawn in the game's danger red?* |
| the door | `src/policy/danger.ts` (new) | *may this frame start an episode?* (unnamed + danger + owed + past the lift window) |
| the cure | `src/policy/heal-session.ts` | the CARD step starts on `settled` **or** `danger` |
| the wiring | `src/world.ts`, `src/main.ts` | one branch in the tick, one injected frame read |

**No `ScreenId`, no `Observation` change, no `contracts.ts` change.** The fact is a party state and
lives at the seam that owns it: perception reads it, the heal policy decides what it licenses, the
World dispatches.

### The read

Six fixed card rects (the 3-D view's strip; the town and a battle draw the same cards, so the strip is
never a claim about the screen). For each card, the HP value's band; its lit pixels are the brightest
fifth of that band — a percentile, so it follows the frame's own exposure — and the answer is the
chromaticity `(mean r − mean g) / mean luma`: a ratio, so a change of exposure cancels.

| frame | the marked card | the other five |
| --- | --- | --- |
| `testdata/screens/2026-12-01-danger/danger-0252.png` | **0.249** | 0.038–0.072 |
| `testdata/screens/2026-10-24-ffxi/view.jpg` (full health) | — | 0.010–0.022 |
| `testdata/frames/town-0.jpg` (in town, the same six cards) | — | 0.010–0.012 |

Floor `DANGER_REDNESS_MIN = 0.12`, between the mark and the warmest normal card, and the same frame
at 60 % exposure measures the same. *An absolute floor on the lit pixels was tried and rejected by
the invariance test*: with a luma floor of 60, the same frame at 60 % exposure mixed the white `HP`
label into the red value and measured 0.080 — under the floor, so the overlay would have hidden its
own mark.

**The band set is the evidence, not one band** (correction of 2026-12-02, from a live run). The first
cut asked *did any card read red*, and the six rects are read on **any** 1920×1080 frame: a chest lid
has no strip, and its glow happened to sit warm in two of the six rects. The strip is *one dark
neutral panel with six bands*, and the game marks a low HP value on it, so three clauses are required:

```
hottest >= 0.12   one band in the danger red
min >= -0.05      no band is cold: the panel is neutral, scenery is not
min <= 0.10       at least one band is NOT red: the five pale digits
```

Measured on the frames that settled it (per-card redness, six cards):

| frame | bands | verdict |
| --- | --- | --- |
| `screens/2026-12-01-danger/danger-0252.png` | 0.290 · 0.063 0.046 0.069 0.068 0.051 | danger |
| `chest/2026-10-24-live-qte/open-04.jpg` (no strip) | 0.121 · **-0.116 -0.104** 0.120 **-0.122 -0.112** | no: cold bands |
| `chest/2026-10-24-live-qte/open-00.jpg` | all ≤ -0.07 | no |
| `screens/2026-10-24-ffxi/view.jpg`, `frames/town-0.jpg`, the dim chamber | all ≤ 0.024 | no |

The refusal set is now: not the reference size; the battle's turn-order column drawn (a battle dims
the same way, a hurt member's HP is red there too, and its party panel sits on the same six rects —
a local **contrast** measure, 0 px on the committed frame against 4 672–6 656 on battle frames); and
the band set failing any of the three clauses above.

### The door

```
dangerLicence({ unnamed, danger, owed, dangerFrames, dangerForMs, mode, sinceHealMs })
  unnamed && danger && owed
    && dangerFrames >= DANGER_CONFIRM_FRAMES (2)
    && (mode is not modal || dangerForMs >= DANGER_HOLD_MS)
    && (sinceHealMs === null || sinceHealMs >= DANGER_LIFT_MS)
```

**The state machine comes first** (operator, 2026-12-02: *the heal needs to take place after the
battle*). A battle or a chest owns the screen until its own end, and a tap into their frames opens
nothing: at 00:29:00 the licence fired while the mode was `battle`, and the episode then waited two
minutes for a page that could not exist. So a **modal** mode (`policy/mode.ts`, now exported as
`MODAL_MODES`) refuses the licence until `DANGER_HOLD_MS = 3 000` of the mark has held with no battle
on screen.

Why the hold, and not a hard refusal: the mode machine is *designed* to hold a modal mode through
unnamed frames, so a stale `battle` would block the heal exactly when the vignette is up for minutes —
the original deadlock again, from the other side. Three seconds is longer than a battle's animation
and its loot/EXP sequence (those frames are named; the unnamed gap is under a second) and shorter than
the stall clock's first escalation. The mode's claim, the frame's evidence, and the stall clock are
now three bounds in the right order.

**Two frames, not one** (correction of 2026-12-02). The operator's own rule — *one frame may not be
the answer* (2026-11-14) — and the debt arms on exactly the frame that is worst for this read: the
battle just left, the screen is a transition, and a second later it is the chest lid. On 2026-12-01
00:29 the licence fired on one such frame and the card opened nothing.

`DANGER_LIFT_MS = 3 000` is **data, not a wait** (operator, 2026-12-01: ~3 s is enough for the
vignette to lift). The red outlives the heal by about that long, so a strip still in the ink right
after a heal is not new evidence — the page is closing, and a second episode would take the frame from
its own close. Three seconds is far inside the stall clock's first escalation (a quarter of
`stallStopSeconds`, 30 s at the defaults), so the window cannot be mistaken for a stall. The debt
itself stays the schedule's: the licence opens no episode when nothing is owed.

### What it does not do

- it does not name the frame, and no screen table entry changes;
- it does not repair the exposure, so the minimap arrow, the title band and the button windows still
  read what they read under the vignette;
- it does not heal on the licence alone: the episode's four steps keep their own facts; a **licensed**
  episode whose card's taps open no page ends `failed` (*the licence opened no page*) instead of
  walking on to close a page it never opened — the 00:29 wedge, where it waited two minutes for one;
- it does not touch the route: on a licensed frame the only command is the heal's;
- it does not act while a battle or a chest owns the screen: the state machine is asked first, and only
  three seconds of the frame's own evidence may release it.

## Tests

| test | the break it catches |
| --- | --- |
| `tests/party-strip.test.ts` · the recorded frame reads danger | the read keying on the wrong band |
| · a full-health 3-D view, the town, a dim chamber read no danger | a read that keys on darkness |
| · the same frame at 60 % exposure still reads danger | an absolute threshold (the failure found live in this change) |
| · a cheat lid, the opening and the QTE bar read no danger (2026-12-02) | a read with no strip evidence: the live false licence of 00:29 |
| · a battle column over the strip refuses the licence | a tap into a dimmed battle |
| `tests/danger.test.ts` · the clauses, the two-frame hold, the modal-mode hold and the lift boundary | the door opening on one frame, during a battle or a chest, or when it must not |
| `tests/world.test.ts` · the battle holds the door shut for the hold, then it opens once | a heal started into a battle (the 00:29:00 defect) |
| `tests/heal-session.test.ts` · the card sends from a licensed frame; a licensed card that opens no page fails | the CARD step waiting for a settled view, and the 00:29 wedge |
| `tests/world.test.ts` · an unnamed, owed, dangerous frame heals and never escalates | the 1 383-tick stall itself |

Commands: `pnpm exec vitest run tests/party-strip.test.ts tests/danger.test.ts
tests/heal-session.test.ts tests/world.test.ts`, `pnpm typecheck`, and the full suite at the end of the
task (AGENTS.md §5).

## What remains open

- The 3 s lift is the operator's measurement; the acceptance run (`the heal starts (danger)` →
  `healed the party` → the next `STATE running | dungeon`) is what proves it live.
- The read answers *a member* is in the danger ink, not *which* member: the heal is party-wide, so the
  distinction buys nothing (operator, 2026-12-01). A party with two red values is still one licence.
- The live proof is still owed. The 2026-12-01 runs (soak-99 and soak-100c) record the failure and the
  correction, not the cure: the vignette itself was never captured, because the loop's own snapshots
  fire only on an escalation and this frame escalates nothing.
- A dimmed *battle* whose column is somehow unreadable would be a false licence. The column is a
  contrast measure and reads 4 672–6 656 on every recorded battle frame, so the margin is wide, but the
  guard is one of two barriers now (the band set is the other) and it is worth re-measuring if a
  battle ever stalls unnamed.
