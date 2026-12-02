# The revive QTE — a shrinking ring judged against a fixed gate

Specimen: board card `t-mvy6dvsw-wadn9l`. Recorded 2026-11-30 22:23–22:25,
`.tmp/record/revive-live-20261130T222359/` (1371 frames at 73.4 ms, 38 stills).
Mechanic described by the operator 2026-11-30; the numbers below are measured from that recording
unless they carry an `open` tag.

## 1. The observable

A member falls. The game raises a modal over the battle view — the violet swirl over the fallen
member and the close ✕ bottom-right, already named `revive-qte` by `perception/revive-qte.ts`.
The prompt then plays a **timing trial**: two concentric rings about the frame's centre.

- **F-ring** (gate, `判定圈`): fixed radius for the encounter.
- **V-ring** (variable): loops — starts at its largest, shrinks to its smallest, snaps back to
  largest. The player must tap when the V-ring is **completely inside** the F-ring.
- A tap while the V-ring is outside the F-ring is a **miss**: HP is deducted and the V-ring's
  scaling is slowed. Enough misses kill the member.
- A tap inside resolves the revive.

Not pressing is free: the prompt sat 74.5 s in this recording before it ended, so there is no
expiry clock to beat — only the miss budget.

## 2. The model

### 2.1 Geometry (measured)

| fact | value | source |
| --- | --- | --- |
| ring centre `c` | (960, 539) ± 1 px — the frame's own centre, *not* the fallen member | circle fit on `stills/00027.jpg` |
| judgment ring radius | **214 px** (fit score 114 vs background) | same |
| second circular edge | r ≈ 71 px, soft (the amber hand-glow, not a crisp ring) | same |
| pre-tap swirl | violet px oscillate 307 → 1274, **period 3.01 s** (lag-41 autocorrelation) | frames 1–1010 |
| measured frame cadence | 73.4 ms (13.6 fps) | `frames.jsonl` |

A single scalar pixel count cannot separate a fixed ring from a scaling one; the next recording
measures **radii** per frame, which separates them by motion (see §2.6).

### 2.2 The two rings

```
F-ring:  R_F(t) = const = f(H)          H = willpower (heart) of the fallen member, 0..100
                                        f non-decreasing; f(H>=51) = the maximum (wiki, 角色死亡)

V-ring:  R_V(t) = R_max - s·(t - t_k)   t ∈ [t_k, t_k + T_k)
         R_V(t_k+) = R_max              T_k = (R_max - R_min)/s  (the loop length)
```

`t_k` (the resets) are unknown and irregular — "no fixed time". `R_max, R_min` are per-encounter
constants (probably global). `s` is the scaling speed in px/s.

### 2.3 Judgement

A tap at instant `τ` is judged at `t_j = τ + L`, with `L` the input + frame latency (`open`).

```
success  ⇔  R_min + w  <=  R_V(t_j)  <=  R_F - w        (w = stroke half-width, "completely inside")
miss     ⇔  R_V(t_j) > R_F - w                          ->  HP -= Δ,  s <- α·s   (α < 1)
free     ⇔  no tap                                      ->  nothing
```

The miss is a **penalty that also enlarges the next window** (`s` falls, so `T_win` grows): the
budget is HP, not attempts.

### 2.4 The press rule

```
carry  = s_hat · L                            (radius the ring loses while the tap is in flight)
target = (R_F + R_min)/2                      (mid-band: maximal margin on both sides)
press  when  R_hat_V(t) == target + carry     (falling)
i.e.   τ* = t_k + (R_max - target)/s - L
```

The structure is the chest QTE's, in polar coordinates: `stop = x + v·(delay + L) + v·τ` becomes
`press at radius = target + s·L`. One term, one meaning — the same carry book applies.

### 2.5 Window and error budget

```
T_win  = (R_F - R_min - 2w) / s
σ_R^2  = σ_fit^2 + (δs·L)^2 + (s·Δt)^2/12
σ_t    = σ_R / s
P_ok   ≈ Φ( T_win / (2σ_t) )
```

At `s` = 300 px/s: 30 fps → `σ_t` ≈ 10 ms; 13.6 fps → `σ_t` ≈ 19 ms. **The frame rate is not the
binding constraint** — `R_F` (unknown per heart value) and `L` are. So the 13.6 fps recording is
enough to *formalize*, and 30 fps is enough to *measure*; what is missing is an encounter whose
F-ring is visible, plus press events to fit `L`.

If `R_F - w <= R_min + w` the window is **empty** — the QTE is impossible at that heart value and
the module must close the ✕ rather than gamble HP.

### 2.6 Estimator (per frame)

```
P(r) = mean luma on the circle of radius r about c  -  annulus background luma,   r ∈ [40, 260], 180 angles
peaks with prominence >= 25 are ring candidates
stationary peak (σ_r <= 2 px over >= 5 frames)        -> F-ring  (R_F)
peak moving with |dR/dt| >= 40 px/s                  -> V-ring  (R_V, s)
reset: a positive jump >= 0.5·(R_max - R_min)        -> new loop k
output: {atMs, rV, rF, sHat, reset, confidence}
```

Classification by **motion** rather than appearance is what makes the estimator viable while the
F-ring may or may not be drawn before the V-ring arrives.

### 2.7 Module state machine

```
ENGAGE  (prompt named)  -> TRACK   (V found)
TRACK   (V found)       -> ARMED   (F found, window non-empty)
ARMED                   -> PRESS   (carry rule met, misses < budget)
PRESS                   -> VERIFY  (screen leaves revive-qte: resolved)
                        -> RETRY    (still prompt, miss counted, s re-estimated with α)
                        -> CLOSE    (T_win empty / misses exhausted / no F after T_s)
```

`CLOSE` is the existing `closeReviveQte` (the ✕ at (1857, 1004)): the card's rule that a revive can
never stall a cycle.

## 3. Seam

| layer | module | change |
| --- | --- | --- |
| perception | `perception/revive-qte.ts` | keep the screen name; add the radial-profile measurement (`reviveRingFacts`) returning `{rV, rF, sHat, reset}` |
| policy | `policy/revive-qte.ts` (new) | carry rule §2.4, miss book §2.3, state machine §2.7, `f(H)` calibration |
| action | `actions/revive.ts` | `reviveQte` (tap at c) beside the existing `closeReviveQte` |
| world | `world.ts` revive branch (~1739) | with `stopOnDeath` off: engage the QTE instead of closing it |

No `src/contracts.ts` change: the sampler takes a `Frame` and returns numbers, like `bandSampler`.

## 4. Unknowns and the one recording that pins them

| unknown | symbol | pinned by | frames |
| --- | --- | --- | --- |
| F-radius vs heart | `f(H)` | 3 deaths at H ≈ 100 / 70 / 50, F-ring radius read while the V-ring is inside | 3 encounters |
| scaling speed, min/max | `s, R_min, R_max` | 2 full loops in one encounter, linear fit per loop | ≥ 6 s @ 30 fps |
| latency | `L` | ≥ 10 presses at varied phase; `errMs` from success/miss | 10 presses |
| miss penalty | `Δ, α` | 3–5 deliberate misses (HP must survive) | 1 encounter |
| stroke half-width | `w` | bisect the boundary press | 6–8 presses |
| prompt lifetime | — | already measured: ≥ 74.5 s | done |

## 5. Recording protocol (next live session)

30 fps desktop capture in a kill-safe container (`-f mpegts` or fragmented mp4 — an interrupted mp4
lost 38 MB to a missing `moov` on 2026-11-30), plus the engine recorder for per-frame radii.
The QTE lives **under 1 s**, so 30 fps yields < 30 frames: the desktop stream is the primary tape,
the engine stream the measurement.

## 6. Risk and tests

Risk: **medium-high** — live input, a timing sub-loop, and a penalty that spends HP.
Acceptance needs a live session: yes.

Tests: fixture — `reviveRingFacts` on `stills/00027.jpg` returns R = 214 ± 2 px at (960, 539);
synthetic series — a sawtooth with known `s, L` presses inside the band; policy — empty window
closes, miss budget stops, one press per loop. Live — the World's `revive-qte` line reports
`presses/resolved`. Full suite before and after (timing).

## 7. Observations that change neighbouring docs

- The close-✕ window is **not exclusive to the revive prompt**: today's battle command screen scores
  **0.0557** on it (the 技能切换 / 队列 hint text at bottom right), above `REVIVE_CLOSE_X_MIN` =
  0.03, where the 11-02 frames measured 0.000. The screen name stays correct because it also
  requires the ring, but the doc sentence "0.000 on every other recorded screen" is now false and
  must be corrected where it is quoted.

## 8. The input model (operator, 2026-12-01)

- **The prompt is engaged by a tap.** The first tap is the Right Hand of Reversal interaction; it
  starts the trial. Without it the screen shows the swirl and no rings at all, which is why the
  recording looked like a 74.5 s prompt followed by a 0.5 s trial. `reviveQte` therefore taps the
  frame centre once before it samples (`engage: true`).
- **Every tap inside the trial is a judged try**, so there is no "one press per life": a press that
  misses may be followed by another.
- **But the game ignores taps less than ~1 s apart** (operator: three taps in a second are one tap,
  and only the first counts). The press book carries `lastAtMs` and `chooseRevivePress` refuses
  inside `tapCooldownMs` = 1 000 ms; the engage tap starts that clock, so the first timing press is
  at least a second behind it.
- A tap outside the gate spends HP and slows the sweep (`s <- α·s`); a tap inside resolves the
  revive. Not tapping is free — the prompt waited 74.5 s.

Still unmeasured, in the order the module needs them: `f(heart)` (the gate's radius against the
willpower value), `s` (the sweep's speed), `L` (the judgement latency), `α` (how much a miss slows
the sweep), and the stroke half-width `w`.

## 9. What the World does with a death now

`world.ts`'s revive branch, with `stopOnDeath` off: two frames of `revive-qte` → `reviveQte()`
(engage, sample, press, verify) → on success the farm continues with the member back; on any failure
the ✕ closes the prompt exactly as before. The sub-loop may hold the tick for up to 20 s, which is a
death's cost, not a cycle's.

## 10. The trial's recorder (2026-12-01)

The 22:22 soak met three deaths and every one fell back to the ✕ (12–15 s each, no press landed). The
reason was not in the log, and no pixels of the trial existed — so the module now records itself, in
the chest QTE recorder's shape (`actions/qte-record.ts`, `WVD_RECORD_QTE`):

- `WVD_RECORD_REVIVE_QTE=1` turns it on; **unset is off**, so an ordinary farm pays nothing.
- One directory per death, `.tmp/record/revive-<stamp>/`: `frames.jsonl` (every sample: peaks plus
  the tracker's whole snapshot), `frames/NNNNN.rgba` (every frame, half scale, lossless — a JPEG
  encode at 1080p costs ~150 ms and would halve the sampling rate of the loop being measured),
  `events.jsonl` (engage, decisions, presses, misses, end) and `summary.json` (the result).
- The sink is a function passed to `reviveQte`; a throwing or failing sink disables itself and never
  costs the trial.
- `world.ts` now logs **why** a play failed (`reason`, presses, sweeps, misses) before the ✕.

## 11. The trial logs its own steps (2026-12-01)

A scratch recording is not enough to grade a play: the run log has to say why, at the moment it
happens, in the chest QTE's own style (`chest QTE pressed: v=… target=… carry=… errMs=…`).
`reviveQte` therefore takes a log sink and the World passes its logger through, so every line lands
in `world.log` with the run's timestamp:

| line | what it carries |
| --- | --- |
| `begin` | engage yes/no, budget, the latency prior, warm-up sweeps, miss budget, the game's cooldown |
| `engaged` | the engage tap's frame clock |
| `frame` | `atMs`, the measured peaks, `rF`, `rV`, `s`, sweeps, empty-run — one per sample |
| `gate` | the proposed function, once per completed sweep: `rF`, `rMin`, `s px/s`, the window in px **and ms**, the target, the carry |
| `decide` | on every change: `wait(reason)`, `press(target, predicted)`, `close(reason)` |
| `pressed` | `rV`, target, predicted, carry, latency, `gapMs` since the last accepted tap, the actuator's answer |
| `miss` | the verify window that proved the press outside the gate |
| `end` | the reason, presses, misses, sweeps, elapsed, the engage and first-press clocks |

Nothing in these lines is inferred: each number is the value the decision itself used.

## 12. 2026-12-02 — the first live trial, and the rule it falsified

One death, 238 frames at 12.5 Hz (`.tmp/runs/2026-12-02-soak-100/seg-01`, fixture
`testdata/revive-2026-12-02-trial/`), and **zero presses**: the trial burned its budget and the run
stopped, because `#learnGate` never named the gate.

What the recording measures:

- the **gate** is the ring at **68–70 px**, present in **219 of 238 frames (92 %)**;
- the **V-ring** sweeps **259 → 42 px**, detected in **97 of 238 frames (41 %)** — a ~3.5-frame stride
  between detections, ~30 px of travel per sampled frame;
- a sawtooth fit over all samples prefers a **280 ms** loop (R² 0.66 against 0.03–0.06 for every other
  candidate), **~820–950 px/s**, `R_max ≈ 266`, `R_min ≈ 36` → the gate band is open ~30 ms a loop;
- the "214 px judgment ring" of §2.1 is the **V-ring near its top**, not the gate.

Why it never pressed: the motion rule needed a peak matched within `matchPx = 6` that was moving. With
the ring moving ~30 px per frame and often undetected, **0 of 237 frame pairs** carried one — the
still peak matched 169 times, the moving one never. `rF` stayed `null`, the decision stayed
`wait(no-gate)`, and the trial timed out.

The rules that replace it (2026-12-02):

| what | now |
| --- | --- |
| the gate | **persistence**: the radius in ≥55 % of the last 16 frames (the gate is in 92 %, the V-ring in 41 %) |
| the speed and period | a **sawtooth fit across loops**, period grid 150–2000 ms, least squares of radius against phase |
| the press | predicted radius at `phase + L` inside `[R_min + w, R_F − w]`; refused when the snap-back lands before the judgement |
| the profile band | 320 px, so the ring's top is measured instead of clipped at 260 |
| the budget | 8 s (the rings appear ~1.7 s after the engage tap; 20 s was 20 s of blocked tick) |

Replayed through the fixture the tracker now learns `rF = 69` at +2.5 s, fits `period ≈ 280 ms`,
reads the ring's range **from the observed extremes** (`R_min ≈ 42–46`, `R_max ≈ 255`, so `s ≈ 750 px/s`),
and the press rule fires on 26 of the 238 frames (the game's 1 s tap interval is the real limiter, not
the rule). The range is observed, not extrapolated: a fit whose period is a millisecond out puts
`R_min` at −115 px, which then *widens the band* and lets a press through where none belongs.

## 13. 2026-12-03 — a failed attempt is the probe

The 23:23 trial (fixture `testdata/revive-2026-12-02-2323-trial/`) ended the second run: the gate was
learned (71 px) and the fit was strong (279 ms, 1.54 px/ms, R² 0.91), but the ring was never *seen*
inside the gate — its visible floor was 91 px — so the band `[rMin + w, rF − w]` was empty and the
policy closed the trial at 4.5 s. A scan of all 53 recorded frames found no ring anywhere in the
40–90 px band, and the fit's own line crosses the gate halfway through the loop: the empty band is a
**measurement floor**, not proof of an unwinnable trial.

The operator's ruling (2026-12-03): *allow failed attempts, like the chest open's probe, because a
miss slows the V-ring and makes the next window wider.* The policy is now:

| rule | value |
| --- | --- |
| empty observed band | **probe**: press so the judgement lands in the last 60 ms of the loop, where the ring is lowest |
| attempts | **5**, one per second (the game's own interval) — the legacy autoscript's count, and the budget the operator set |
| budget | 12 s (the rings appear ~1.7 s after the engage tap; five attempts fit behind that) |
| closing | only on spent attempts; a failed trial still ends the session (operator rule 2026-12-02) |

A probe is not a guess about the gate: it is the only press that can win when the ring's bottom is
unobservable, and under "a failed trial stops the run" it costs nothing that closing did not already
cost — while each miss widens the window for the next attempt.
