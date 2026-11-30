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
 * ## Two facts, two sources
 *
 * Nothing here reads pixels. `ReviveRingTracker` takes per-frame ring readings (radius + prominence)
 * from `perception/revive-ring.ts` and answers the three questions the decision needs: which radius
 * is the gate, what radius the moving ring is at, and how fast it scales. The gate is told apart by
 * **motion**: the gate does not move. That is a property of the mechanic, not of a frame, and it is
 * what keeps the tracker honest when the two rings cross and the profile shows one edge.
 *
 * ## The press
 *
 * The tap is judged at `t + L`, so the radius the game sees is the radius *L later*: the carry is
 * `s·L` px, the chest QTE's carry in polar coordinates. The press is armed when the ring's predicted
 * radius reaches the gate band's midpoint, which is where both margins are widest. If the band is
 * empty — a gate smaller than the ring's smallest — the trial is impossible at that heart and the
 * caller closes the prompt instead of spending HP on a guess.
 *
 * ## What bounds it
 *
 * Three warm-up sweeps, because a speed needs a fit and a fit needs a sweep; a gate that never
 * appears; and a miss budget, because a miss spends HP and the game's own mercy (a slower V-ring) is
 * not this module's to gamble. Every refusal is a value, never a throw: the loop decides.
 */
/** One frame's rings, as `perception/revive-ring.ts` measures them. */
export interface ReviveRingReading {
  readonly atMs: number;
  readonly peaks: readonly { readonly radius: number; readonly prominence: number }[];
}

/** What the tracker knows after a frame. `null` means "not measured yet", never zero. */
export interface ReviveRingSnapshot {
  readonly atMs: number;
  /** The fixed gate's radius, once a frame has shown one ring still and another moving. */
  readonly rF: number | null;
  /** The moving ring's radius on this frame; `null` when it is merged with the gate or absent. */
  readonly rV: number | null;
  /** Scaling speed in px/s, positive while the ring shrinks; `null` before three samples fit. */
  readonly s: number | null;
  readonly rMin: number | null;
  readonly rMax: number | null;
  /** Completed sweeps: each snap back out ends one. Three is what a speed fit is given. */
  readonly loops: number;
  /** True on the frame the ring snapped back out. */
  readonly reset: boolean;
}

export interface ReviveTrackerOptions {
  /** Two peak radii closer than this, frame to frame, are the same ring. */
  readonly matchPx: number;
  /** Below this a matched ring is still; the gate is the still one. */
  readonly stillPx: number;
  /** Above this a matched ring is moving; the V-ring is the moving one. */
  readonly movingPxPerS: number;
  /** An outward jump at least this fast is a new sweep, not motion. */
  readonly resetPxPerS: number;
}

export const REVIVE_TRACKER_DEFAULTS: ReviveTrackerOptions = {
  matchPx: 6, stillPx: 2, movingPxPerS: 40, resetPxPerS: 600,
};

interface Delta {
  readonly peak: { readonly radius: number; readonly prominence: number };
  readonly deltaR: number | null;
  readonly speed: number | null;
}

/** The last `samples` sweeps' readings, plus the fit over the current one. */
export class ReviveRingTracker {
  readonly #options: ReviveTrackerOptions;
  #rF: number | null = null;
  #rV: number | null = null;
  #atMs = 0;
  #last: { atMs: number; peaks: ReviveRingReading['peaks'] } | null = null;
  #sweep: { atMs: number; r: number }[] = [];
  #rMin: number | null = null;
  #rMax: number | null = null;
  #loops = 0;
  #reset = false;

  constructor(options: Partial<ReviveTrackerOptions> = {}) {
    this.#options = { ...REVIVE_TRACKER_DEFAULTS, ...options };
  }

  /** Take one frame's rings and return what is known now. */
  observe(reading: ReviveRingReading): ReviveRingSnapshot {
    this.#atMs = reading.atMs;
    this.#reset = false;
    if (reading.peaks.length === 0) {
      this.#rV = null;
      this.#last = { atMs: reading.atMs, peaks: reading.peaks };
      return this.snapshot();
    }
    const deltas = this.#deltas(reading);
    if (this.#rF === null) this.#learnGate(deltas);
    if (this.#rF !== null) this.#track(reading, deltas);
    this.#last = { atMs: reading.atMs, peaks: reading.peaks };
    return this.snapshot();
  }

  snapshot(): ReviveRingSnapshot {
    return {
      atMs: this.#atMs, rF: this.#rF, rV: this.#rV, s: this.#fitSpeed(),
      rMin: this.#rMin, rMax: this.#rMax, loops: this.#loops, reset: this.#reset,
    };
  }

  /** Each peak against the nearest peak of the previous frame, within `matchPx`. */
  #deltas(reading: ReviveRingReading): Delta[] {
    const previous = this.#last;
    const dt = previous === null ? 0 : reading.atMs - previous.atMs;
    return reading.peaks.map((peak) => {
      if (previous === null) return { peak, deltaR: null, speed: null };
      let nearest: number | null = null;
      let best = this.#options.matchPx + 1;
      for (const candidate of previous.peaks) {
        const distance = Math.abs(candidate.radius - peak.radius);
        if (distance <= this.#options.matchPx && distance < best) {
          best = distance;
          nearest = candidate.radius;
        }
      }
      if (nearest === null) return { peak, deltaR: null, speed: null };
      const deltaR = peak.radius - nearest;
      return { peak, deltaR, speed: dt > 0 ? (deltaR / dt) * 1000 : null };
    });
  }

  /**
   * The gate is the ring that did not move while the other did — one frame is enough to name it, and
   * a frame where both move (before the trial settles) simply does not teach it yet.
   */
  #learnGate(deltas: readonly Delta[]): void {
    const matched = deltas.filter((delta) => delta.speed !== null);
    const moving = matched.filter((delta) => Math.abs(delta.speed!) >= this.#options.movingPxPerS);
    const still = matched.filter((delta) => Math.abs(delta.speed!) < this.#options.stillPx);
    if (moving.length === 0 || still.length === 0) return;
    // Two still rings would be ambiguous (the hand-glow is circular too); the drawn gate is the
    // crisper of them, and the glow measured 38 against the gate's 113.
    const gate = still.reduce((a, b) => (b.peak.prominence > a.peak.prominence ? b : a));
    this.#rF = gate.peak.radius;
  }

  #track(reading: ReviveRingReading, deltas: readonly Delta[]): void {
    const gateRadius = this.#rF!;
    const others = reading.peaks.filter((peak) => Math.abs(peak.radius - gateRadius) > 3);
    if (others.length === 0) {
      // One edge: the rings have crossed into each other, or the trial is not drawn yet.
      this.#rV = null;
      return;
    }
    const speedOf = (peak: { radius: number }): number => {
      const delta = deltas.find((d) => d.peak.radius === peak.radius);
      return delta?.speed === null || delta?.speed === undefined ? 0 : Math.abs(delta.speed);
    };
    const moving = others.reduce((a, b) => (speedOf(b) > speedOf(a) ? b : a));
    const previous = this.#rV;
    const dt = this.#last === null ? 0 : reading.atMs - this.#last.atMs;
    const outward = previous !== null && dt > 0 ? ((moving.radius - previous) / dt) * 1000 : 0;
    const jumped = previous !== null && (Math.abs(moving.radius - previous) > this.#options.matchPx);
    if (previous !== null && (outward >= this.#options.resetPxPerS || (jumped && moving.radius > previous))) {
      // The ring snapped back out: the sweep that was being fitted is over.
      this.#loops += 1;
      this.#reset = true;
      this.#sweep = [];
      this.#rV = moving.radius;
      this.#note(moving.radius);
      return;
    }
    this.#sweep.push({ atMs: reading.atMs, r: moving.radius });
    if (this.#sweep.length > 12) this.#sweep.shift();
    this.#rV = moving.radius;
    this.#note(moving.radius);
  }

  #note(radius: number): void {
    this.#rMin = this.#rMin === null ? radius : Math.min(this.#rMin, radius);
    this.#rMax = this.#rMax === null ? radius : Math.max(this.#rMax, radius);
  }

  /** Least squares of radius against time over the current sweep; positive = shrinking. */
  #fitSpeed(): number | null {
    const samples = this.#sweep;
    if (samples.length < 3) return null;
    const n = samples.length;
    let st = 0;
    let sr = 0;
    let stt = 0;
    let str = 0;
    for (const sample of samples) {
      st += sample.atMs;
      sr += sample.r;
      stt += sample.atMs * sample.atMs;
      str += sample.atMs * sample.r;
    }
    const denominator = n * stt - st * st;
    if (denominator === 0) return null;
    const slope = (n * str - st * sr) / denominator;
    return -slope * 1000;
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
}

export const REVIVE_DEFAULTS: RevivePressOptions = {
  latencyMs: 64, warmupLoops: 3, missBudget: 2, strokeHalfWidth: 4, tapCooldownMs: 1_000,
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
  | { readonly kind: 'wait'; readonly reason: 'no-gate' | 'no-speed' | 'warming-up' | 'outside-window' | 'cooldown' }
  | { readonly kind: 'press'; readonly targetRadius: number; readonly predictedRadius: number }
  | { readonly kind: 'close'; readonly reason: 'empty-window' | 'misses-spent' };

/**
 * Press, wait or close. The target is the band's midpoint and the press is armed when the radius
 * arrives at it `L` early, so the judgement instant lands on the midpoint and both margins are equal.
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
  if (snapshot.rMin === null || snapshot.s === null) return { kind: 'wait', reason: 'no-speed' };
  // Three sweeps first: `rMin` is only the ring's bottom once a sweep has finished below the gate,
  // and judging the window before that would read the first sweep's start as the ring's minimum.
  if (snapshot.loops < options.warmupLoops) return { kind: 'wait', reason: 'warming-up' };
  const target = (snapshot.rF + snapshot.rMin) / 2;
  const windowHalf = (snapshot.rF - snapshot.rMin) / 2 - options.strokeHalfWidth;
  if (windowHalf <= 0) return { kind: 'close', reason: 'empty-window' };
  if (snapshot.rV === null) return { kind: 'wait', reason: 'outside-window' };
  const carry = (snapshot.s * options.latencyMs) / 1000;
  const inside = snapshot.rV <= target + carry;
  const notPast = snapshot.rV - carry >= snapshot.rMin + options.strokeHalfWidth;
  if (inside && notPast) {
    return { kind: 'press', targetRadius: target, predictedRadius: snapshot.rV - carry };
  }
  return { kind: 'wait', reason: 'outside-window' };
}

