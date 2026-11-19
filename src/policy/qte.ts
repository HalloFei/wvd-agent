/**
 * QTE timing: planTap schedules the press that lands the marker on a zone centre (contracts §7), and
 * qteVelocity measures the marker's speed from three frames (research §8).
 *
 * The model, measured on the recorded chest (research §8, spec §3):
 *
 * ~~~
 * stop_x = markerX + v·delay + v·L + sign(v)·carry
 * ~~~
 *
 * L is the input latency — measured per press now (61-76 ms, median 64; the config value is the prior
 * for a bar's first press). The carry is the **slide past the press**: for a bar that has parked, the
 * time measured from its own park (tauS, fed back by the caller); on a bar's first press the measured
 * prior (0.05 s over the recorded parks). One term, one meaning: carry = |v|·tau, so a caller that
 * knows the time passes carryPx = v·tau and a caller that only has a distance passes carryPx itself.
 * There is no fixed brake constant in this module any more (2026-11-06): the old brake model was a
 * one-recording fit (0.1017 s) that the corpus falsified, and the plan's one slide term is measured.
 *
 * The bounce points are the marker's *core-centre* reversals, not the zone edges: 656.5 and 1261.5 on
 * the recorded bar, ~40 px outside each zone, off the bar's end caps (research §5, §12 item 1; spec
 * §3). A planner that clamps at the zone edges (694 / 1224, as measurements.json says) schedules taps
 * into a reversal it does not model.
 */
import type { Point, QteZone, TapPlan } from '../contracts.ts';

// ---------------------------------------------------------------------------------------------
// Measured constants
// ---------------------------------------------------------------------------------------------

/**
 * The marker's reversal points in 1920×1080 device pixels — the extreme core centres of the one
 * recorded bar (frames 28 and 58: 656.5 and 1261.5, research §11). **One recording**, and the bar's
 * own frame may move between chests; the plan therefore treats only targets outside these points
 * as unreachable, which is the conservative direction (it waits a pass rather than crossing one).
 *
 * Exported because the replay's plan check judges a plan against the same reversal the planner
 * used. The recorded bar rectangle's edges (694 / 1224) are the zone edges, ~40 px inside these
 * points; a check that used them would test a different reversal than the one the plan avoids.
 */
export const BOUNCE_LEFT_X = 656.5;
export const BOUNCE_RIGHT_X = 1261.5;

/** Three 30 fps frames span 66 ms; two carry a 5.8 % worst-case velocity error (research §8). */
const VELOCITY_MIN_BASELINE_MS = 66;

/**
 * A bar faster than this is pressed as a **probe** when no measured slide is known (operator,
 * 2026-11-07). Provenance: the corpus the stop model was fitted on ran at 488 and 610 px/s; a live run
 * on 2026-11-07 measured 880-1280 px/s, where every banded plan was refused and every fallback press
 * was early (30+ presses, two 6-pass guards). 750 sits in the gap between the corpus and the live
 * bars, so the model's own recordings still take the banded path. Above the gate the pass is spent
 * measuring the slide rather than guessing it: the press aims the marker at the zone centre on arrival
 * (no carry) so the park that follows is the slide at that speed.
 */
export const PROBE_SPEED_GATE_PX_PER_S = 750;

/**
 * Below this the marker is easing within ~5 frames of a bounce and v is not meaningful — the
 * research's |dx| < 10 px per 30 fps frame, expressed as a speed so a slower loop keeps the same
 * meaning. **One recording:** a chest that genuinely runs below 300 px/s (the slow chest measured
 * 488) would never yield a speed, and the policy would have to fall back to a fixed-speed estimate.
 *
 * Exported because the replay's plan check uses the same threshold to find where the recording's
 * marker left free flight: a plan whose window crosses a step this slow is not comparable with a
 * straight line, so the floor is one fact, not two copies that could drift.
 */
export const VELOCITY_EASED_FLOOR_PX_PER_S = 300;

// ---------------------------------------------------------------------------------------------
// planTap (contracts §7)
// ---------------------------------------------------------------------------------------------

export interface PlanTapInput {
  readonly markerX: number;
  readonly v: number;
  readonly zones: readonly QteZone[];
  readonly latencyMs: number;
  readonly horizonMs: number;
  /**
   * The bar's post-press slide, px, along v's sign: carryPx = |v|·tau. A bar that has parked gives
   * its measured tau; a bar's first press gives the measured prior. **The only carry input**: the
   * module has no fixed brake model (2026-11-06).
   */
  readonly carryPx?: number;
  /** ± uncertainty of the input leg, ms; widens the stop band. */
  readonly latencySpreadMs?: number;
  /** ± uncertainty of the carry, px. */
  readonly carrySpreadPx?: number;
  /** ± uncertainty of the marker's speed, px/s. */
  readonly velocitySpreadPxPerS?: number;
  /**
   * The share of the predicted stop's band that must lie inside a zone for the plan to be returned.
   * 0 (default) is the old exact-point plan; 0.95 is the operator's rule (2026-11-05).
   */
  readonly minOverlap?: number;
}

/**
 * Solve markerX + v·delay + lead = zone centre for the soonest reachable zone, where lead is v·L plus
 * the carry.
 *
 * Refusal (null) means "no pass is feasible in this horizon": the marker is not moving, every centre
 * is behind it, every centre lies past a bounce in the direction of travel, the press would fall
 * beyond horizonMs, or the stop band does not fit a zone to minOverlap — in which case the caller
 * waits for the next pass (spec §8a: the marker bounces forever and passes are free until an attempt
 * is spent) or re-rolls the bar.
 */
export function planTap(input: PlanTapInput): TapPlan | null {
  const {
    markerX, v, zones, latencyMs, horizonMs,
    carryPx, latencySpreadMs = 0, carrySpreadPx = 0, velocitySpreadPxPerS = 0, minOverlap = 0,
  } = input;

  // A non-answer from perception must not become a NaN press.
  if (!Number.isFinite(markerX) || !Number.isFinite(v) || v === 0) return null;
  if (!Number.isFinite(latencyMs)) return null;
  if (!Number.isFinite(horizonMs) || horizonMs < 0) return null;

  // The one slide term: the measured carry for this bar when the caller has one, else nothing.
  const carry = carryPx !== undefined && Number.isFinite(carryPx) ? Math.sign(v) * Math.abs(carryPx) : 0;
  const lead = v * (latencyMs / 1_000) + carry;
  const reversal = v > 0 ? BOUNCE_RIGHT_X : BOUNCE_LEFT_X;
  const horizonS = horizonMs / 1_000;
  const banded = Number.isFinite(minOverlap) && minOverlap > 0;

  let soonest: TapPlan | null = null;
  for (const zone of zones) {
    if (!Number.isFinite(zone.from) || !Number.isFinite(zone.to)) continue;
    const target = (zone.from + zone.to) / 2;

    // The marker travels from where it is to the target without crossing a reversal: the current
    // pass is the half-line it is moving along, ending at the bounce.
    if (v > 0 ? target < markerX || target > reversal : target > markerX || target < reversal) continue;

    const delayS = (target - markerX - lead) / v;
    if (!Number.isFinite(delayS) || delayS < 0 || delayS > horizonS) continue;

    // The predicted stop's band (operator rule 2026-11-05): the input leg's spread over the time it
    // moves, the carry's own spread, and the speed error over the whole lead time. The plan aims the
    // centre, so the band is symmetric about it; a plan is only sent when the band is inside the
    // zone to the required share.
    let bandPx = 0;
    let overlap = 1;
    if (banded) {
      const totalS = delayS + latencyMs / 1_000;
      bandPx = Math.abs(v) * (Math.max(0, latencySpreadMs) / 1_000)
        + Math.max(0, carrySpreadPx)
        + Math.abs(totalS) * Math.max(0, velocitySpreadPxPerS);
      const lo = Math.max(target - bandPx, zone.from);
      const hi = Math.min(target + bandPx, zone.to);
      overlap = bandPx === 0 ? 1 : Math.max(0, hi - lo) / (2 * bandPx);
      if (overlap < minOverlap) continue;
    }
    if (soonest === null || delayS * 1_000 < soonest.atMs) {
      // The zone rides with the plan: the landing can only be judged against the width this encounter
      // actually drew (39 px live, 194–229 in the corpus — and the operator's 20–600 range, 2026-11-18).
      soonest = { atMs: delayS * 1_000, target, zone: { from: zone.from, to: zone.to }, bandPx, overlap };
    }
  }

  return soonest;
}

/** The inputs of predictRest: where the marker is, how fast, how old the reading is, and the slide. */
export interface PredictRestInput {
  readonly markerX: number;
  readonly v: number;
  /** How old the reading is when the press would be issued: now() - reading.atMs, milliseconds. */
  readonly ageMs: number;
  readonly latencyMs: number;
  /** The bar's post-press slide, px, along v's sign (the same term planTap takes). */
  readonly carryPx?: number;
}

/**
 * Where the marker parks if the press is issued now: the frame's own age, the input leg and the
 * carry, so
 *
 *   markerX + v·(ageMs + latencyMs)/1000 + sign(v)·|carryPx|
 *
 * The same slide term planTap uses, so a press decided here and a press the planner scheduled answer
 * the same physics: the marker's own speed and the zone it has to land in, never a clock. null is a
 * non-answer (a bad input), never a guess.
 */
export function predictRest(input: PredictRestInput): number | null {
  const { markerX, v, ageMs, latencyMs, carryPx } = input;
  if (!Number.isFinite(markerX) || !Number.isFinite(v) || v === 0) return null;
  if (!Number.isFinite(ageMs) || ageMs < 0) return null;
  if (!Number.isFinite(latencyMs) || latencyMs < 0) return null;
  const carry = carryPx !== undefined && Number.isFinite(carryPx) ? Math.sign(v) * Math.abs(carryPx) : 0;
  return markerX + v * ((ageMs + latencyMs) / 1_000) + carry;
}

// ---------------------------------------------------------------------------------------------
// qteVelocity (research §8)
// ---------------------------------------------------------------------------------------------

/** A marker reading, on the frame's clock. */
export interface QteSample {
  readonly atMs: number;
  readonly markerX: number;
}

/**
 * The marker's speed in px/s from three frames spanning at least 66 ms, or null when the samples
 * cannot support a number: a baseline shorter than 66 ms, a reversal between them, a marker that is
 * easing near a bounce, or a duplicated frame (which a naive two-point estimator turns into 0 then
 * 1215 px/s — research §5's duplicate frames 9 and 101).
 *
 * The velocity is signed: its sign is the direction of travel, which is what the plan's slide term
 * needs.
 */
export function qteVelocity(previous: QteSample, last: QteSample, now: QteSample): number | null {
  if (!Number.isFinite(previous.atMs) || !Number.isFinite(last.atMs) || !Number.isFinite(now.atMs)) {
    return null;
  }
  const firstS = (last.atMs - previous.atMs) / 1_000;
  const secondS = (now.atMs - last.atMs) / 1_000;
  // The clock must strictly advance; a repeated timestamp carries no interval to divide by.
  if (!(firstS > 0) || !(secondS > 0)) return null;
  if (now.atMs - previous.atMs < VELOCITY_MIN_BASELINE_MS) return null;

  const first = last.markerX - previous.markerX;
  const second = now.markerX - last.markerX;
  // A sign change, or a zero step from a duplicated frame, is not a speed — wait a frame.
  if (first * second < 0) return null;
  if (Math.abs(first) / firstS < VELOCITY_EASED_FLOOR_PX_PER_S) return null;
  if (Math.abs(second) / secondS < VELOCITY_EASED_FLOOR_PX_PER_S) return null;

  return (now.markerX - previous.markerX) / (firstS + secondS);
}

// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// The carry, as a **distance** (2026-11-19)
// ---------------------------------------------------------------------------------------------
//
// The model's carry is one number: how far past the press the marker keeps going before it parks.
// Until 2026-11-19 it was modelled as a *time* (`carryTauS`) and turned into pixels by multiplying by
// the current bar's speed. Measured over the 62 presses of run `.tmp/runs/2026-11-18-soak-99c`:
//
// - tau itself is not a function of speed: a linear fit gives R2 0.21, a quadratic 0.25 (75-79 % of the
//   variance unexplained), so "for this velocity, that tau" is not a prediction the data supports;
// - the **distance** v*tau is flat: median 33.6 px, fitted slope -0.009 px per px/s, **R2 0.01**.
//
// So the residual is a fixed spatial offset in the direction of travel — the marker we read, or the
// zone centre we aim at, sits ~34 px from where the game counts it — and multiplying a tau measured on
// one bar by another bar's speed is the wrong shape: it over-corrects fast bars by the speed ratio
// (the two *early* misses of that run, at 993 and 1214 px/s, are exactly that).
//
// The book below carries the distance. It starts at the measured prior and refits from every press:
// the plan applied `carry`, the park landed `err` past the target, so the truth that press saw was
// `carry + err` (along the travel direction).

/**
 * The carry distance before this session has measured one, screen px. Measured 2026-11-19: the median
 * of v*tau over 62 presses of one session, 33.6 px. One night, one machine — a prior, not a constant.
 */
export const QTE_CARRY_PRIOR_PX = 34;

/** The book's clamp: a carry outside this is a misread, not a slide. */
export const QTE_CARRY_MAX_PX = 120;

/** How much each press moves the estimate: a bar's park is noisy (±40 px), so no single one decides. */
export const QTE_CARRY_ALPHA = 0.25;

/** The carry distance this session has learned, and how many presses taught it. */
export interface QteCarryBook {
  readonly px: number;
  readonly samples: number;
}

/** A session that has measured nothing yet: the prior, with a sample count of 0 (the probe still runs). */
export const NEW_QTE_CARRY: QteCarryBook = { px: QTE_CARRY_PRIOR_PX, samples: 0 };

/**
 * One press's evidence: the carry the plan applied, and where the marker actually parked relative to
 * the target, both **along the direction of travel** in screen px. The truth that press saw is
 * `appliedPx + restPx`; it is folded in as an exponential average so one noisy park cannot swing it.
 */
export function noteQteCarry(book: QteCarryBook, appliedPx: number, restPx: number): QteCarryBook {
  if (!Number.isFinite(appliedPx) || !Number.isFinite(restPx)) return book;
  const truth = appliedPx + restPx;
  const px = book.px + QTE_CARRY_ALPHA * (truth - book.px);
  return { px: Math.max(-QTE_CARRY_MAX_PX, Math.min(QTE_CARRY_MAX_PX, px)), samples: book.samples + 1 };
}

// The bar's own book: presses, the second attempt, and the blind poke
// ---------------------------------------------------------------------------------------------
//
// Operator rule 2026-11-15: *if the press budget is all spent, do a blind tap — regardless of state,
// just press the 解除 control, to get over the chest QTE; waste no more time on it.* The book below is
// the whole of that policy, and it lives here rather than in the loop: what a bar has spent, when the
// control is clicked instead of pressed, and when a spent bar is poked blind are facts about the QTE,
// not about the farm. The World carries the book and executes the step it names.

/**
 * Presses a bar may take before the loop stops timing it (the spin guard, 2026-11-06): a bar that
 * resolves takes one; only a bar that stays on screen reaches this.
 */
export const QTE_MAX_TRIES_PER_BAR = 6;

/**
 * Presses before the 解除 control is clicked rather than waited on (operator, 2026-11-15). A press
 * resolved 34 of 46 chests over a 15-cycle run; clicking once two passes were spent changed nothing
 * measurable, but it costs nothing either.
 */
export const QTE_FALLBACK_AFTER = 2;

/**
 * How often a spent bar's 解除 control is poked blind, ms. The 2026-11-15 13:07 hang was a bar whose
 * single press missed: six passes went on dim readings in 1.2 s, nothing was ever tapped again, and
 * the stall clock ended the session 180 s later. A tap on a disabled button costs nothing; doing
 * nothing costs a run.
 */
export const QTE_BLIND_TAP_MS = 1_000;

/** Where 解除 sits when the frame's own parse could not place it (measured: 960,662 at 1920x1080). */
export const QTE_BLIND_TAP_AT: Point = { x: 960, y: 662 };

/** One bar, as the loop has spent it. Replaced, never mutated: a step answers with the next book. */
export interface QteBarBook {
  /** Sub-loops that actually pressed; a dimmed reading is not a press. */
  readonly presses: number;
  /** The 解除 click has been spent on this bar. */
  readonly fallbackDone: boolean;
  /** When the last blind poke went out, or null before the first. */
  readonly blindAtMs: number | null;
}

/** A bar nothing has been spent on yet. */
export const NEW_QTE_BAR: QteBarBook = { presses: 0, fallbackDone: false, blindAtMs: null };

/** What this tick does with the bar. */
export type QteBarStep =
  /** Send the disarm press: the bar is live and has budget left. */
  | { readonly kind: 'press'; readonly book: QteBarBook }
  /** Tap 解除 at a point: the second attempt, or the blind poke of a spent bar. */
  | {
    readonly kind: 'click';
    readonly at: Point;
    readonly why: 'second-attempt' | 'spent';
    readonly book: QteBarBook;
  }
  /** Nothing this tick: a poke went out less than one pace ago. */
  | { readonly kind: 'wait'; readonly book: QteBarBook };

/**
 * The next thing to do with the bar, from its own book. `button` is the point the frame's parse put
 * 解除 on, or null when it could not; the blind poke falls back to the measured (960,662).
 */
export function nextQteBarStep(book: QteBarBook, button: Point | null, nowMs: number): QteBarStep {
  const at = button ?? QTE_BLIND_TAP_AT;
  if (book.presses >= QTE_MAX_TRIES_PER_BAR) {
    if (book.blindAtMs !== null && nowMs - book.blindAtMs < QTE_BLIND_TAP_MS) return { kind: 'wait', book };
    return { kind: 'click', at, why: 'spent', book: { ...book, blindAtMs: nowMs } };
  }
  if (book.presses >= QTE_FALLBACK_AFTER && !book.fallbackDone) {
    return { kind: 'click', at, why: 'second-attempt', book: { ...book, fallbackDone: true } };
  }
  // The decision is **not** a press: the caller reports the press after the timing sub-loop has sent
  // it (`noteQtePress`), because a decision can end without one — a bar that has already resolved, a
  // pass with no plan, a budget spent waiting. Counting decisions as presses is what made a healthy
  // bar look like two failed presses and tap 解除 at itself on every chest (live 2026-11-18: 7 presses
  // logged, 7 "failed 2 times" clicks, every press landed 2-74 px from a 224-px zone's centre).
  return { kind: 'press', book };
}

/**
 * The press went: one pass is spent. Called by the loop **after** `actions/qte.ts` has actually pressed
 * (its outcome is `ok`), never when the press was decided.
 */
export function noteQtePress(book: QteBarBook): QteBarBook {
  return { ...book, presses: book.presses + 1 };
}

/**
 * The bar is answered — a dimmed 解除 is what our own successful press leaves for ~3 s, and a bar that
 * left is answered too. The book starts over, so the decisions the resolved bar still provokes cannot
 * spend an attempt or fire the 解除 fallback at a bar that is already done.
 */
export function noteQteResolved(): QteBarBook {
  return NEW_QTE_BAR;
}
