/**
 * The revive QTE, the decision: a fixed gate ring (F-ring) and a ring that scales through it (V-ring).
 *
 * ## The trial
 *
 * When a member falls, the game raises the prompt and then plays a timing trial: two concentric rings
 * about the frame centre. The V-ring starts at its largest and shrinks to its smallest, then snaps
 * back out and loops — the loop's length is `(R_max - R_min)/s` and the reset instants are irregular,
 * so the loop must be **detected, never predicted**. The F-ring is fixed and is the gate: the trial is
 * won by tapping while the V-ring is completely inside it. The F-ring's radius is set by the fallen
 * member's willpower (heart) — big heart, big gate — which is why its size is measured per encounter
 * and not assumed.
 *
 * ## Why the gate is learned by persistence (2026-12-02)
 *
 * The first tracker named the gate by motion — "the ring that did not move while another did" — and
 * that rule never fired once on the live trial: the V-ring moves ~30 px between two sampled frames
 * (and is detected in only 41 % of them), so no consecutive pair ever carried a *matched* moving peak
 * (0 of 237 pairs in the 2026-12-02 run). The gate stayed unknown, no press was ever allowed, and the
 * trial burned its whole budget. The fix is the witness the recording actually offers: the gate is the
 * ring **present in almost every frame** (219 of 238) at the same radius, while the V-ring is present
 * in less than half and at a different radius each time.
 *
 * ## Why the speed is fitted across loops (2026-12-02)
 *
 * A sweep is ~280 ms long and the sampler runs at ~12.5 Hz: a sweep yields one or two readings, so a
 * per-sweep least-squares fit (three samples) can never run. The ring is a periodic sawtooth, so its
 * samples pool across loops: for each candidate period and phase, fit `r = R_max - v*tau` to the
 * readings and keep the period whose fit explains them best. That is the number the press needs.
 *
 * ## The press
 *
 * The tap is judged at `t + L`, so the game sees the radius `L` later: the prediction is
 * `R_max - v*(phase + L)`, and the press is armed when that predicted radius is inside the gate band
 * `[R_min + w, R_F - w]`. A prediction that would cross the snap-back before the judgement is refused
 * outright — the ring resets to its largest there and the tap would be a certain miss.
 *
 * ## What bounds it
 *
 * Three warm-up sweeps, a gate that never appears, and a miss budget, because a miss spends HP and the
 * game's own mercy (a slower V-ring) is not this module's to gamble. Every refusal is a value, never a
 * throw: the loop decides.
 */

/** One frame's rings, as `perception/revive-ring.ts` measures them. */
export interface ReviveRingReading {
  readonly atMs: number;
  readonly peaks: readonly { readonly radius: number; readonly prominence: number }[];
}

/** What the tracker knows after a frame. `null` means "not measured yet", never zero. */
export interface ReviveRingSnapshot {
  readonly atMs: number;
  /** The fixed gate's radius, once one radius has been seen in most of the last frames. */
  readonly rF: number | null;
  /** The moving ring's radius on this frame; `null` when it is merged with the gate or absent. */
  readonly rV: number | null;
  /** Scaling speed in px/s, positive while the ring shrinks; fitted across loops. */
  readonly s: number | null;
  /** The sweep's period in ms, and how far into it this frame is. */
  readonly periodMs: number | null;
  readonly phaseMs: number | null;
  readonly rMin: number | null;
  readonly rMax: number | null;
  /** Completed sweeps: each snap back out ends one. Three is what a speed fit is given. */
  readonly loops: number;
  /** True on the frame the ring snapped back out. */
  readonly reset: boolean;
}

export interface ReviveTrackerOptions {
  /** Frames the gate must be present in, within `gatePx`, for the window to have seen it. */
  readonly gateFrames: number;
  /** Frames kept for the persistence vote. */
  readonly gateWindow: number;
  /** Two peaks closer than this are the same ring's radius, frame to frame. */
  readonly gatePx: number;
  /** The gate must be present in this fraction of the vote's frames. */
  readonly gateShare: number;
  /** A peak this far from the gate, at least, is the V-ring. */
  readonly ringPx: number;
  /** Readings kept for the period fit. */
  readonly fitSamples: number;
  /** Least period the fit tries, and greatest, in ms. */
  readonly minPeriodMs: number;
  readonly maxPeriodMs: number;
  /** A fit worse than this is not a measurement. */
  readonly minFit: number;
}

export const REVIVE_TRACKER_DEFAULTS: ReviveTrackerOptions = {
  // 16 frames ≈ 1.3 s at the engine's 12.5 Hz: long enough for the vote to be unambiguous (the gate
  // is in 92 % of frames, the V-ring in 41 %), short enough that the gate is known inside the budget.
  gateFrames: 8, gateWindow: 16, gatePx: 2, gateShare: 0.55, ringPx: 3,
  fitSamples: 60, minPeriodMs: 150, maxPeriodMs: 2_000, minFit: 0.3,
};

/** One sample of the V-ring's radius, on the frame's clock. */
interface RingSample { readonly atMs: number; readonly r: number; }

/** A sawtooth fit: r(tau) = rMax - speed*tau/1000 for tau in [0, periodMs). */
interface SweepFit {
  readonly periodMs: number;
  /** The loop's start (radius = rMax) in the clock the samples are on. */
  readonly anchorMs: number;
  readonly speed: number;
  readonly rMax: number;
  readonly rMin: number;
  readonly rSquared: number;
}

export class ReviveRingTracker {
  readonly #options: ReviveTrackerOptions;
  #history: { atMs: number; peaks: ReviveRingReading['peaks'] }[] = [];
  #samples: RingSample[] = [];
  #rF: number | null = null;
  #rV: number | null = null;
  /** The ring's own range, observed rather than extrapolated: a fit's intercept at `tau = period`
   *  drifts negative when the period is a millisecond off, and that drift then *widens the band*. */
  #observedMin: number | null = null;
  #observedMax: number | null = null;
  /** The last radius actually seen, kept across the frames the ring was not detected: a reset is
   *  measured ring-to-ring, not frame-to-frame, so a sparse detection cannot hide one. */
  #lastRing: number | null = null;
  #fit: SweepFit | null = null;
  #fitAtMs = -Infinity;
  #atMs = 0;
  #loops = 0;
  #reset = false;

  constructor(options: Partial<ReviveTrackerOptions> = {}) {
    this.#options = { ...REVIVE_TRACKER_DEFAULTS, ...options };
  }

  /** Take one frame's rings and return what is known now. */
  observe(reading: ReviveRingReading): ReviveRingSnapshot {
    this.#atMs = reading.atMs;
    this.#reset = false;
    this.#history.push({ atMs: reading.atMs, peaks: reading.peaks });
    if (this.#history.length > this.#options.gateWindow) this.#history.shift();

    if (this.#rF === null) this.#learnGate();
    if (this.#rF !== null) this.#track(reading);
    if (this.#samples.length >= 12 && reading.atMs - this.#fitAtMs >= 200) this.#fitSweep(reading.atMs);
    return this.snapshot();
  }

  snapshot(): ReviveRingSnapshot {
    const period = this.#fit === null ? null : this.#fit.periodMs;
    const rMin = this.#observedMin;
    const rMax = this.#observedMax;
    // The speed the press quotes is the average across the fitted loop, from the observed range.
    const s = period !== null && period > 0 && rMin !== null && rMax !== null && rMax > rMin
      ? ((rMax - rMin) * 1000) / period
      : null;
    return {
      atMs: this.#atMs, rF: this.#rF, rV: this.#rV, s,
      periodMs: period,
      phaseMs: this.#fit === null ? null : this.#phaseAt(this.#atMs),
      rMin, rMax,
      loops: this.#loops, reset: this.#reset,
    };
  }

  /** How far into the fitted loop `atMs` sits, measured from the winning fit's own anchor. */
  #phaseAt(atMs: number): number | null {
    if (this.#fit === null) return null;
    const period = this.#fit.periodMs;
    return ((atMs - this.#fitAnchorMs) % period + period) % period;
  }

  #fitAnchorMs = 0;

  /**
   * The gate is the radius most of the recent frames carry at the same place. A vote over the window,
   * not a motion test: the V-ring is elsewhere every frame, so it cannot win the vote.
   */
  #learnGate(): void {
    if (this.#history.length < this.#options.gateFrames) return;
    const candidates = new Map<number, number>();
    for (const frame of this.#history) {
      for (const peak of frame.peaks) {
        for (let radius = peak.radius - this.#options.gatePx; radius <= peak.radius + this.#options.gatePx; radius += 1) {
          candidates.set(radius, (candidates.get(radius) ?? 0) + 1);
        }
      }
    }
    let bestRadius = -1;
    let bestSupport = 0;
    for (const [radius, support] of candidates) {
      if (support > bestSupport) { bestSupport = support; bestRadius = radius; }
    }
    const needed = Math.max(this.#options.gateFrames, Math.ceil(this.#history.length * this.#options.gateShare));
    if (bestSupport < needed) return;
    // The median of the matched radii is the gate's own centre, not a bin edge.
    const matched: number[] = [];
    for (const frame of this.#history) {
      for (const peak of frame.peaks) {
        if (Math.abs(peak.radius - bestRadius) <= this.#options.gatePx) matched.push(peak.radius);
      }
    }
    matched.sort((a, b) => a - b);
    this.#rF = matched[Math.floor(matched.length / 2)]!;
  }

  /** The V-ring is the peak farthest from the gate; its radius feeds the period fit. */
  #track(reading: ReviveRingReading): void {
    const gate = this.#rF!;
    const others = reading.peaks.filter((peak) => Math.abs(peak.radius - gate) > this.#options.ringPx);
    if (others.length === 0) {
      this.#rV = null;
      return;
    }
    const moving = others.reduce((a, b) => (Math.abs(b.radius - gate) > Math.abs(a.radius - gate) ? b : a));
    if (this.#lastRing !== null && moving.radius - this.#lastRing > 60) {
      // The snap back out: the ring jumped to its largest.
      this.#loops += 1;
      this.#reset = true;
    }
    this.#lastRing = moving.radius;
    this.#rV = moving.radius;
    this.#observedMin = this.#observedMin === null ? moving.radius : Math.min(this.#observedMin, moving.radius);
    this.#observedMax = this.#observedMax === null ? moving.radius : Math.max(this.#observedMax, moving.radius);
    this.#samples.push({ atMs: reading.atMs, r: moving.radius });
    if (this.#samples.length > this.#options.fitSamples) this.#samples.shift();
  }

  /**
   * Fit the sawtooth across loops: for each candidate period and phase, least squares of the radius
   * against the phase, and keep the best explanation. Cheap enough at ~12 Hz (the grid is ~9 k fits
   * over at most 60 samples) and refitted four times a second, not every frame.
   */
  #fitSweep(atMs: number): void {
    // Three cheap passes rather than one fine grid: a 5 ms period sweep over 30 samples (≈3 ms),
    // a 1 ms refinement around its winner with every sample, then a 1 ms anchor scan at that period.
    // The full fine grid this replaces cost ~28 ms inside an 80 ms sampling loop.
    // Every sample, not a shorter window: fewer than one loop of samples cannot identify a period,
    // and the synthetic fixtures' loop is 1.3 s (a 30-sample window was 0.77 of it).
    const coarse = this.#scanRange(this.#options.minPeriodMs, this.#options.maxPeriodMs, 5, 12, this.#options.fitSamples);
    if (coarse === null) { this.#fitAtMs = atMs; return; }
    const period = this.#scanRange(coarse.periodMs - 5, coarse.periodMs + 5, 1, 12, this.#options.fitSamples) ?? coarse;
    const best = this.#scanAnchors(period.periodMs) ?? period;
    this.#fit = best;
    // The anchor belongs to the fit that won, not to the last one tried: the phase (and so the
    // prediction the press is built on) is measured from it.
    this.#fitAnchorMs = best.anchorMs;
    this.#fitAtMs = atMs;
  }

  /** Least squares of radius against phase for each period and phase in the range; the best wins. */
  #scanRange(minPeriodMs: number, maxPeriodMs: number, stepMs: number, phases: number, samples: number): SweepFit | null {
    let best: SweepFit | null = null;
    for (let period = minPeriodMs; period <= maxPeriodMs; period += stepMs) {
      if (period < 40) continue;
      for (let k = 0; k < phases; k += 1) {
        const fit = this.#fitAt(period, (k / phases) * period, samples);
        if (fit !== null && (best === null || fit.rSquared > best.rSquared)) best = fit;
      }
    }
    return best;
  }

  /** The anchor (loop start) scanned at 1 ms for one period. */
  #scanAnchors(periodMs: number): SweepFit | null {
    let best: SweepFit | null = null;
    for (let anchor = 0; anchor < periodMs; anchor += 1) {
      const fit = this.#fitAt(periodMs, anchor, this.#options.fitSamples);
      if (fit !== null && (best === null || fit.rSquared > best.rSquared)) best = fit;
    }
    return best;
  }

  /** One least-squares fit of `r = a + b*tau` at a given period and anchor. */
  #fitAt(period: number, anchor: number, limit: number): SweepFit | null {
    const samples = this.#samples.slice(-limit);
    const n = samples.length;
    if (n < 6) return null;
    let st = 0, sr = 0, stt = 0, str_ = 0, ssTot = 0;
    for (const sample of samples) {
      const tau = ((sample.atMs - anchor) % period + period) % period;
      st += tau; sr += sample.r; stt += tau * tau; str_ += tau * sample.r;
    }
    const denominator = n * stt - st * st;
    if (denominator === 0) return null;
    const slope = (n * str_ - st * sr) / denominator;
    if (slope >= 0) return null;
    const intercept = (sr - slope * st) / n;
    const mean = sr / n;
    let residual = 0;
    for (const sample of samples) {
      const tau = ((sample.atMs - anchor) % period + period) % period;
      residual += (sample.r - (intercept + slope * tau)) ** 2;
      ssTot += (sample.r - mean) ** 2;
    }
    if (ssTot === 0) return null;
    const rSquared = 1 - residual / ssTot;
    if (rSquared < this.#options.minFit) return null;
    return {
      periodMs: period, anchorMs: anchor, speed: -slope * 1000,
      rMax: intercept, rMin: intercept + slope * period, rSquared,
    };
  }
}

// ---------------------------------------------------------------------------------------------
// The press rule
// ---------------------------------------------------------------------------------------------

export interface RevivePressOptions {
  /** Input latency: instant of the tap to instant of the judgement (the chest's measured median). */
  readonly latencyMs: number;
  /** Sweeps to watch before the first press: three is the fit the spec asks for. */
  readonly warmupLoops: number;
  /** Taps allowed to miss before the prompt is closed: a miss costs HP. */
  readonly missBudget: number;
  /** The ring's stroke half-width: "completely inside" is `rV + w <= rF`. */
  readonly strokeHalfWidth: number;
  /**
   * The game's own interval between accepted taps (operator, 2026-12-01): a tap less than ~1 s after
   * the last accepted one is ignored, so three taps in a second are one tap. Pressing inside it would
   * spend an attempt the game never saw.
   */
  readonly tapCooldownMs: number;
  /**
   * How close to the loop's bottom a probe aims (operator, 2026-12-03). When the ring has never been
   * *seen* inside the gate, the press is aimed so the judgement lands in the last `probeTailMs` of
   * the loop — where the ring is at its lowest — and a miss is the price of the measurement.
   */
  readonly probeTailMs: number;
}

/**
 * Five attempts: the operator's ruling is that a failed attempt is a probe, not a loss (2026-12-03),
 * and the legacy autoscript's own revive routine taps five times, a second apart, for the same
 * reason — every miss makes the V-ring slower, so the next window is wider.
 */
export const REVIVE_DEFAULTS: RevivePressOptions = {
  latencyMs: 64, warmupLoops: 3, missBudget: 5, strokeHalfWidth: 4, tapCooldownMs: 1_000,
  probeTailMs: 60,
};

/**
 * Presses and misses for one death, and when the last tap the game accepted was taken. The engage
 * tap (the Right Hand interaction) is the one that opens the trial; it starts this clock too.
 */
export interface RevivePressBook {
  readonly presses: number;
  readonly misses: number;
  readonly lastAtMs: number | null;
}

export const NEW_REVIVE_PRESS_BOOK: RevivePressBook = { presses: 0, misses: 0, lastAtMs: null };

export type ReviveDecision =
  | {
    readonly kind: 'wait';
    readonly reason: 'no-gate' | 'no-speed' | 'warming-up' | 'outside-window' | 'cooldown'
    | 'reset-before-judgement';
  }
  | {
    readonly kind: 'press'; readonly targetRadius: number; readonly predictedRadius: number;
    /** True when the band was empty and the press is the probe aimed at the loop's bottom. */
    readonly probe?: boolean;
  }
  | { readonly kind: 'close'; readonly reason: 'misses-spent' };

/**
 * Press, wait or close. The prediction is where the ring will be when the tap is judged
 * (`phase + L`); the press is armed when that radius is inside the gate band, and refused when the
 * loop would snap back first — a tap judged after the reset is a certain miss.
 */
export function chooseRevivePress(
  snapshot: ReviveRingSnapshot,
  book: RevivePressBook,
  options: RevivePressOptions = REVIVE_DEFAULTS,
): ReviveDecision {
  if (book.misses >= options.missBudget) return { kind: 'close', reason: 'misses-spent' };
  if (book.lastAtMs !== null && snapshot.atMs - book.lastAtMs < options.tapCooldownMs) {
    return { kind: 'wait', reason: 'cooldown' };
  }
  if (snapshot.rF === null) return { kind: 'wait', reason: 'no-gate' };
  if (
    snapshot.rMin === null || snapshot.s === null
    || snapshot.periodMs === null || snapshot.phaseMs === null || snapshot.rMax === null
  ) {
    return { kind: 'wait', reason: 'no-speed' };
  }
  // Three sweeps first: the fit is the number the press is built on.
  if (snapshot.loops < options.warmupLoops) return { kind: 'wait', reason: 'warming-up' };

  const bandTop = snapshot.rF - options.strokeHalfWidth;
  const bandBottom = snapshot.rMin + options.strokeHalfWidth;

  // A press whose judgement falls past the snap-back lands on the ring at its largest: certain miss.
  const judgedAtMs = snapshot.phaseMs + options.latencyMs;
  if (judgedAtMs >= snapshot.periodMs) return { kind: 'wait', reason: 'reset-before-judgement' };

  // The ring traverses its observed range once per loop: the prediction is that line, not a
  // re-extrapolation of the fit's own intercept.
  const predicted = snapshot.rMax - ((snapshot.rMax - snapshot.rMin) * judgedAtMs) / snapshot.periodMs;

  if (bandTop > bandBottom) {
    const target = (snapshot.rF + snapshot.rMin) / 2;
    if (predicted >= bandBottom && predicted <= bandTop) {
      return { kind: 'press', targetRadius: target, predictedRadius: predicted };
    }
    return { kind: 'wait', reason: 'outside-window' };
  }

  // The visible band is empty: the ring never showed itself inside the gate. That is a measurement
  // floor far more often than an unwinnable trial — on 2026-12-02 the ring's floor read 91 px against
  // a 71 px gate while the fit's own line crosses the gate halfway through the loop — so refusing to
  // press throws away the only chance. The probe aims the judgement at the bottom of the loop, where
  // the ring is lowest; a miss is not wasted, because the game slows the V-ring after one and the
  // next window is wider (operator, 2026-12-03: "allow failed attempts, like the chest's probe").
  if (judgedAtMs >= snapshot.periodMs - options.probeTailMs) {
    return { kind: 'press', targetRadius: bandTop, predictedRadius: predicted, probe: true };
  }
  return { kind: 'wait', reason: 'outside-window' };
}