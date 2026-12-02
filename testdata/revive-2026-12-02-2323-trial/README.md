# The 23:23 trial: the ring was never seen inside the gate

The death at 2026-12-02 23:23:31 in `.tmp/runs/2026-12-02-soak-100/seg-03` (13 cycles in, right after a
failed heal). 53 frames, taken from the run's own recorder
(`.tmp/record/revive-2026-12-02T15-23-31-627Z/frames.jsonl`, `WVD_RECORD_REVIVE_QTE=1`), so the peaks are
exactly what the sampler measured.

What it shows, measured:

- the gate is learned at **71 px** (persistence), +3 s after the engage tap;
- the V-ring is seen only between **91 and 319 px** — and a scan of the **53 recorded half-scale frames**
  finds nothing but the 70 px rim anywhere in the 40–90 px band, at any prominence;
- a sawtooth fit over the 12 V-samples is strong (**R² 0.91**): **279 ms**, **1.54 px/ms**, the line
  running 306 → −123 px across the loop. The samples cover only the first ~140 ms of the loop; the
  other half is unobserved;
- because the observed floor (91) sits **above** the gate (71), the band `[91+w, 71−w]` is empty. The
  module used to close on that at 4.5 s of an 8 s budget — and the run stopped, since the ✕ is retired.

This fixture exists because an empty *observed* band is a measurement floor far more often than an
unwinnable trial: the fit's own line crosses the gate halfway through the loop. The rule it now pins
is the probe — press at the bottom of the loop, five times at most, a second apart (operator,
2026-12-03: *allow failed attempts, like the chest's probe*); each miss slows the V-ring, so the next
window is wider.
