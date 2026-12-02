/**
 * The party's revive QTE, the actions: play the timing trial, and close the prompt when the trial is
 * not worth playing.
 *
 * Two taps, one screen. `reviveQte` engages the trial (2026-11-30): it holds one clock over the two
 * rings until a press lands or the budget is spent. `closeReviveQte` taps the modal's ✕ and leaves the
 * member down: since the operator's 2026-12-02 ruling (**no session may run with a dead member**) the
 * World no longer presses it — a failed trial stops the run — and it remains a measured control for a
 * hand or a probe, not a policy.
 *
 * The ✕'s point is **measured, not guessed**: the bright-pixel centroid in the bottom-right 7 % window
 * of both recorded frames — `testdata/battle-2026-11-02/revive-qte.jpg` and the escalation snapshot of
 * the 2026-11-14 20:26 death — is (1857,1004) at 1920x1080, within 1 px of each other. That window is
 * not exclusive to this prompt (the battle command screen scores 0.0557 on it, measured 2026-11-30);
 * the ring is what names the screen.
 *
 * ## Why this is an action and not a policy
 *
 * `policy/revive-qte.ts` is pure — a snapshot in, a decision out. This module owns the things a
 * decision cannot: the sampling loop, the one tap, and the verify window after it. Keeping the loop
 * here is what lets the policy be tested with hand-built snapshots and this loop with a scripted
 * tape of readings, no pixels either side.
 *
 * ## The seam
 *
 * `ReviveSampler` is one reading of the trial on the frame's own clock, exactly like the chest QTE's
 * `QteSampler`: `ringSampler` is the production one (frame -> `reviveRingFacts`), and the tests feed
 * the readings a trial would have produced. A sampler that cannot look returns `null`; that is the
 * capture failure, and it is not retried here — the World's next tick decides.
 *
 * ## What counts as resolved
 *
 * The trial is over when the rings are gone: after a press that is success, before a press that is
 * the prompt closing itself. Both are read from the pixels' own answer (no peaks for two frames), not
 * from the screen name — the name needs the swirl and the ✕, and the ✕'s window false-positives on
 * the battle command screen (measured 2026-11-30).
 *
 * ## What counts as a miss
 *
 * A press whose rings are still drawn `verifyMs` later. The judgement is immediate, the animation
 * that redraws the ring is not, so the verify window is the animation's own length and not a guess at
 * the latency. A miss spends HP and the next press is taken at the slower speed the tracker re-fits.
 *
 * ## The bounds
 *
 * `budgetMs` caps the whole call, the policy caps the warm-up and the misses, and every exit is a
 * value. The caller decides whether the ✕ follows; this module never presses it.
 */
import type { ActionResult, Actuator, Frame, FrameSource, Point, RgbaImage } from '../contracts.ts';
import { reviveRingFacts } from '../perception/revive-ring.ts';
import type { RingPeak } from '../perception/revive-ring.ts';
import {
  NEW_REVIVE_PRESS_BOOK, REVIVE_DEFAULTS, ReviveRingTracker, chooseRevivePress,
  type ReviveDecision, type RevivePressOptions, type ReviveRingReading, type ReviveRingSnapshot,
} from '../policy/revive-qte.ts';

/** Where the trial's tap goes: the frame centre, the point the two rings are drawn around. */
export const REVIVE_TAP_AT: Point = { x: 960, y: 540 };

/** The revive modal's close X, the bright centroid of its window on both recorded frames. */
export const REVIVE_CLOSE_AT: Point = { x: 1_857, y: 1_004 };

/** Close the revive QTE: one tap on the modal's X — the bounded fallback when the trial is not played. */
export async function closeReviveQte(actuator: Actuator): Promise<ActionResult> {
  return actuator.tap(REVIVE_CLOSE_AT);
}

/** One reading of the trial, on the frame's own clock. `null` is a capture that could not look. */
export interface ReviveSample {
  readonly atMs: number;
  readonly peaks: readonly RingPeak[];
  /** The pixels the reading was taken from, for the recorder only; the trial never reads them. */
  readonly image?: RgbaImage;
}

export interface ReviveSampler {
  sample(): Promise<ReviveSample | null>;
}

/** The production sampler: the engine's newest frame, measured for rings. */
export function ringSampler(source: FrameSource): ReviveSampler {
  return {
    async sample(): Promise<ReviveSample | null> {
      let frame: Frame;
      try {
        frame = await source.capture();
      } catch {
        return null;
      }
      try {
        const image = await frame.toRgba();
        return { atMs: frame.atMs, peaks: reviveRingFacts(image).peaks, image };
      } catch {
        return null;
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The recorder (the chest QTE recorder's shape, operator 2026-12-01)
// ---------------------------------------------------------------------------------------------

/**
 * Everything the trial saw and did, as one event per line. The sink is a function, like the chest
 * QTE's `QteRecordSink`: `actions/revive-record.ts` is the file sink, and a test may pass its own.
 * A frame carries the pixels only when the sink wants them — the trial never looks at the image.
 */
export type ReviveRecordEvent =
  | { readonly kind: 'engage'; readonly atMs: number }
  | {
    readonly kind: 'frame'; readonly atMs: number; readonly peaks: readonly RingPeak[];
    readonly snapshot: ReviveRingSnapshot; readonly image?: RgbaImage;
  }
  | { readonly kind: 'decision'; readonly atMs: number; readonly decision: ReviveDecision }
  | {
    readonly kind: 'press'; readonly atMs: number;
    readonly targetRadius: number; readonly predictedRadius: number;
  }
  | { readonly kind: 'miss'; readonly atMs: number }
  | { readonly kind: 'end'; readonly atMs: number; readonly result: ReviveQteResult };

export type ReviveRecordSink = (event: ReviveRecordEvent) => void;

/** One line of the trial, for the run log. The caller supplies the destination and the prefix. */
export type ReviveLogSink = (line: string) => void;

/** A number as the log quotes it: one decimal, no exponent, `-` where there is no measurement yet. */
function f1(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '-' : value.toFixed(1);
}

/** The measured peaks as the log quotes them: `214:113,71:38`, or `-` when the frame had none. */
function peaksText(peaks: readonly RingPeak[]): string {
  return peaks.length === 0 ? '-' : peaks.map((peak) => peak.radius + ':' + peak.prominence).join(',');
}

export interface ReviveQteEnv {
  readonly sampler: ReviveSampler;
  readonly actuator: Actuator;
  /** Whole-call cap: the trial, three warm-up sweeps and the presses have to fit in this. */
  readonly budgetMs?: number;
  /** How long the rings may still be drawn after a press before that press is a miss. */
  readonly verifyMs?: number;
  /**
   * Tap once before sampling: the Right Hand of Reversal interaction that starts the trial
   * (operator, 2026-12-01). Without it a prompt that has not been engaged shows no rings at all and
   * the trial would never be seen.
   */
  readonly engage?: boolean;
  /**
   * The trial's own recording (operator, 2026-12-01): when present, every sampled frame, every event
   * and the result go to it. Absent by default — a run that does not ask pays nothing for the pixels.
   */
  readonly record?: ReviveRecordSink;
  /**
   * The run log, one line per step (operator, 2026-12-01): every frame's state, every decision, the
   * gate the model computed, the press with its carry and latency, a miss, and the reason it ended.
   * Same shape as the chest QTE's press line — numbers only, nothing inferred.
   */
  readonly log?: ReviveLogSink;
  readonly options?: RevivePressOptions;
}

export type ReviveQteReason =
  | 'resolved' | 'closed' | 'misses-spent' | 'budget-spent' | 'capture-failed' | 'press-refused';

export interface ReviveQteResult {
  readonly ok: boolean;
  readonly reason: ReviveQteReason;
  readonly presses: number;
  readonly misses: number;
  /** Completed sweeps the tracker counted when the call ended. */
  readonly loops: number;
  /** The engage tap's frame clock, and the first timing press's — the audit of their gap. */
  readonly engagedAtMs: number | null;
  readonly firstPressAtMs: number | null;
}

/**
 * Whole-call cap. The rings appear ~1.7 s after the engage tap, the gate is known ~1 s later, and a
 * press may be spent once a second (the game's own interval): five attempts — the operator's budget,
 * and the legacy autoscript's — fit in 12 s with the appearance delay in front of them.
 */
const DEFAULT_BUDGET_MS = 12_000;
const DEFAULT_VERIFY_MS = 800;
/** Empty frames that end the trial: one is a frame mid-animation, two is the trial gone. */
const EMPTY_FRAMES = 2;

/**
 * Play one revive trial, from the first ring to the press that lands or the budget that runs out.
 * Never throws: a sampler that cannot look, an actuator that refuses and every bound are reasons.
 */
export async function reviveQte(env: ReviveQteEnv): Promise<ReviveQteResult> {
  const options = env.options ?? REVIVE_DEFAULTS;
  const budgetMs = env.budgetMs ?? DEFAULT_BUDGET_MS;
  const verifyMs = env.verifyMs ?? DEFAULT_VERIFY_MS;
  const tracker = new ReviveRingTracker();

  let book = NEW_REVIVE_PRESS_BOOK;
  let presses = 0;
  let misses = 0;
  let firstAtMs: number | null = null;
  let engagedAtMs: number | null = null;
  let firstPressAtMs: number | null = null;
  let emptyRun = 0;
  let pendingUntil: number | null = null;
  let lastAtMs = 0;
  let gateLoops = -1;
  let lastDecision = '';

  // The recording is scratch: a sink that throws must not cost the trial, exactly as the chest's.
  const note = (event: ReviveRecordEvent): void => {
    if (env.record === undefined) return;
    try {
      env.record(event);
    } catch {
      // nothing a recorder does may change a death's outcome
    }
  };

  // The run log gets one line per step: what the frame showed, what the model computed, what it did.
  const say = (line: string): void => {
    if (env.log === undefined) return;
    try {
      env.log(line);
    } catch {
      // the log must never cost the trial either
    }
  };
  say(
    'revive QTE: begin engage=' + (env.engage === true ? 'yes' : 'no')
    + ' budgetMs=' + budgetMs + ' latencyMs=' + options.latencyMs
    + ' warmupLoops=' + options.warmupLoops + ' missBudget=' + options.missBudget
    + ' cooldownMs=' + options.tapCooldownMs,
  );

  const result = (ok: boolean, reason: ReviveQteReason): ReviveQteResult => {
    const outcome: ReviveQteResult = {
      ok, reason, presses, misses, loops: tracker.snapshot().loops, engagedAtMs, firstPressAtMs,
    };
    note({ kind: 'end', atMs: lastAtMs, result: outcome });
    say(
      'revive QTE: end reason=' + reason + ' presses=' + presses + ' misses=' + misses
      + ' sweeps=' + outcome.loops
      + ' elapsedMs=' + (firstAtMs === null ? 0 : Math.round(lastAtMs - firstAtMs))
      + ' engagedAtMs=' + (engagedAtMs === null ? '-' : engagedAtMs)
      + ' firstPressAtMs=' + (firstPressAtMs === null ? '-' : firstPressAtMs),
    );
    return outcome;
  };

  for (;;) {
    const reading = await env.sampler.sample();
    if (reading === null) return result(false, 'capture-failed');
    const snapshot = tracker.observe(reading);
    lastAtMs = reading.atMs;
    note({ kind: 'frame', atMs: reading.atMs, peaks: reading.peaks, snapshot, image: reading.image });
    if (firstAtMs === null) firstAtMs = reading.atMs;
    if (reading.atMs - firstAtMs > budgetMs) return result(false, 'budget-spent');
    emptyRun = reading.peaks.length === 0 ? emptyRun + 1 : 0;

    say(
      'revive QTE: frame atMs=' + reading.atMs + ' peaks=' + peaksText(reading.peaks)
      + ' rF=' + f1(snapshot.rF) + ' rV=' + f1(snapshot.rV) + ' s=' + f1(snapshot.s)
      + ' period=' + (snapshot.periodMs === null ? '-' : snapshot.periodMs)
      + ' phase=' + f1(snapshot.phaseMs)
      + ' loops=' + snapshot.loops + ' empty=' + emptyRun,
    );
    // Only after one sweep has finished: before that `rMin` is the ring's *start*, and the window it
    // would print is negative by the whole diameter. The model's real window is a completed sweep's.
    if (
      snapshot.rF !== null && snapshot.rMin !== null && snapshot.rMax !== null
      && snapshot.s !== null && snapshot.periodMs !== null && snapshot.loops !== gateLoops
    ) {
      gateLoops = snapshot.loops;
      const windowPx = snapshot.rF - snapshot.rMin - 2 * options.strokeHalfWidth;
      say(
        'revive QTE: gate rF=' + f1(snapshot.rF) + ' rMin=' + f1(snapshot.rMin)
        + ' rMax=' + f1(snapshot.rMax)
        + ' s=' + f1(snapshot.s) + 'px/s period=' + snapshot.periodMs + 'ms'
        + ' window=' + f1(windowPx) + 'px'
        + ' windowMs=' + (snapshot.s > 0 ? Math.round((windowPx / snapshot.s) * 1000) : '-')
        + ' target=' + f1((snapshot.rF + snapshot.rMin) / 2)
        + ' carry=' + f1((snapshot.s * options.latencyMs) / 1000) + 'px',
      );
    }

    // The engage tap comes first and starts the game's own interval: the first timing press is at
    // least a second behind it, whatever the rings do.
    if (env.engage === true && engagedAtMs === null) {
      const answer = await env.actuator.tap(REVIVE_TAP_AT);
      if (!answer.ok) return result(false, 'press-refused');
      engagedAtMs = reading.atMs;
      book = { presses, misses, lastAtMs: reading.atMs };
      note({ kind: 'engage', atMs: reading.atMs });
      say('revive QTE: engaged atMs=' + reading.atMs);
    }

    if (pendingUntil !== null) {
      if (emptyRun >= EMPTY_FRAMES) return result(true, 'resolved');
      if (reading.atMs >= pendingUntil) {
        // The rings are still drawn after the animation's own length: the press was outside the gate.
        misses += 1;
        book = { presses, misses, lastAtMs: book.lastAtMs };
        pendingUntil = null;
        note({ kind: 'miss', atMs: reading.atMs });
        say('revive QTE: miss atMs=' + reading.atMs + ' verifyMs=' + verifyMs);
      }
      continue;
    }

    if (emptyRun >= EMPTY_FRAMES && snapshot.rF !== null) return result(false, 'closed');

    const decision = chooseRevivePress(snapshot, book, options);
    note({ kind: 'decision', atMs: reading.atMs, decision });
    const decisionText = decision.kind === 'press'
      ? 'press target=' + f1(decision.targetRadius) + ' predicted=' + f1(decision.predictedRadius)
      : decision.kind === 'close' ? 'close(' + decision.reason + ')' : 'wait(' + decision.reason + ')';
    if (decisionText !== lastDecision) {
      lastDecision = decisionText;
      say('revive QTE: decide ' + decisionText + ' atMs=' + reading.atMs);
    }
    if (decision.kind === 'close') {
      return result(false, decision.reason === 'misses-spent' ? 'misses-spent' : 'closed');
    }
    if (decision.kind !== 'press') continue;

    const gapMs = book.lastAtMs === null ? null : reading.atMs - book.lastAtMs;
    const answer = await env.actuator.tap(REVIVE_TAP_AT);
    presses += 1;
    if (firstPressAtMs === null) firstPressAtMs = reading.atMs;
    book = { presses, misses, lastAtMs: reading.atMs };
    say(
      'revive QTE: pressed atMs=' + reading.atMs + ' rV=' + f1(snapshot.rV)
      + ' target=' + f1(decision.targetRadius) + ' predicted=' + f1(decision.predictedRadius)
      + ' carry=' + f1(snapshot.s === null ? null : (snapshot.s * options.latencyMs) / 1000) + 'px'
      + ' latencyMs=' + options.latencyMs
      + ' gapMs=' + (gapMs === null ? '-' : Math.round(gapMs))
      + (decision.probe === true ? ' probe=yes' : '')
      + ' answer=' + (answer.ok ? 'ok' : answer.reason),
    );
    note({
      kind: 'press', atMs: reading.atMs,
      targetRadius: decision.targetRadius, predictedRadius: decision.predictedRadius,
    });
    if (!answer.ok) return result(false, 'press-refused');
    pendingUntil = reading.atMs + verifyMs;
  }
}
