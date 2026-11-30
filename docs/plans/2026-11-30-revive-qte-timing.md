# Revive QTE timing — implementation plan (feat/revive-qte-timing)

Spec: `docs/specs/2026-11-30-revive-qte-design.md`. Method A (approved 2026-11-30): a radial
tracker plus a press policy in the chest QTE's shape. The tap is judged by **time only**, anywhere on
screen; the action taps the frame centre.

## Files

| file | responsibility |
| --- | --- |
| `src/perception/revive-ring.ts` (new) | radial profile about the frame centre -> ring peaks (pure) |
| `src/policy/revive-qte.ts` (new) | tracker (classify stationary vs moving, s, loops, reset) and the press rule (pure) |
| `src/actions/revive.ts` | `ringSampler` over a `FrameSource`; `reviveQte` bounded loop, one press per loop |
| `src/world.ts` (~1763) | with `stopOnDeath` off: engage the QTE, ✕ only as the bounded fallback |
| `testdata/revive-2026-11-30/` (new) | the two committed stills + `measurements.json` |

## Tasks (each one TDD cycle)

1. **Fixture** — commit `qte-circle.jpg` (the judgment circle, fit R = 214 px at (960,539)) and
   `command-screen.jpg` (the ✕ window's 0.0557 false positive), with `measurements.json`.
2. **Perception** — `reviveRingFacts` returns a 214 ± 3 px peak, prominence > 25, centre ± 2 px on
   the circle frame; on the command screen no peak inside 40..260 px clears the same prominence.
3. **Tracker** — synthetic series (F = 120 fixed; V 300 -> 40 at 200 px/s, three loops) classifies
   F and V, fits `s` within 5 %, counts three resets.
4. **Press rule** — no press before 3 loops (or the fixed warm-up); press when
   `rV <= target + sHat*L`; an empty window closes; the miss book stops at the budget.
5. **Action** — `ringSampler` over a scripted source; `reviveQte` presses the centre once per loop,
   bounded by the budget, and reports `landed`/`errMs`.
6. **World** — engage on `revive-qte`, fall back to the ✕ when the action closes or gives up.
7. **Docs** — spec §2.6/§2.7 updated with the shipped names; the close-✕ paragraph corrected.

## Bounds

- `L` prior: 64 ms (the chest's measured median), replaced by the action's own `inputMs` once a
  press has been measured.
- Warm-up: 3 V-ring loops, or `REVIVE_WARMUP_MS` = 12 000 ms, whichever comes first.
- Miss budget: 2, then the ✕.
