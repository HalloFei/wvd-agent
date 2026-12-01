/**
 * The party wipe's **full revival**: one tap on 再起, and the budget that bounds it.
 *
 * Operator ruling (2026-12-01): *"tap 再起 as default option; if 再起 is not available, and all chances
 * consumed, just power off. Otherwise the party will revive and all back to normal farm."*
 *
 * So this module does exactly one thing and refuses everything else:
 *
 * 1. read the screen (the perceiver's own facts, not a second opinion);
 * 2. if it is not the wipe screen any more, say so and press nothing;
 * 3. if the counter reads **0**, press nothing and return `exhausted` — the World ends the session on
 *    that value, and the runner powers the machine down;
 * 4. otherwise press **再起 once** at its measured centre, then wait for the screen to stop being the
 *    wipe screen — the game plays a first-person rise animation (measured 2026-12-01 22:43: the rise,
 *    then `combat` at confidence 1.0), so "the wipe is gone" is the success test, not a screenshot.
 *
 * ## Bounds
 *
 * `budgetMs` caps the whole call. A capture that throws, a press the actuator refuses and a screen that
 * is still the wipe at the deadline are all **values** — never a throw into the control loop — and the
 * caller has its own stall clock and settle window as the outer bound.
 *
 * ## Order, and why nothing races this
 *
 * - The World runs one tick at a time (`#ticking`), and the tick that calls this module has already
 *   classified the frame: no chest, map, battle or heal branch can be mid-action in the same tick,
 *   because the screen branches return before they are reached.
 * - The World calls this **once per wipe** (a two-frame debounce and an answered flag), so a lingering
 *   screen cannot become a tap loop.
 * - The tap is the only input this module sends. The accept-death point is measured but **not bound**:
 *   giving up is the operator's decision, not the loop's.
 */
import type { Actuator, FrameSource, Point } from '../contracts.ts';
import { isPartyWipe, partyWipeFacts } from '../perception/party-wipe.ts';

/** 再起: the outlined default row, measured (696,484)-(1222,529) on the 2026-12-01 frames. */
export const RISE_AGAIN_AT: Point = { x: 959, y: 506 };

/**
 * 接受死亡, measured at (915,573)-(1003,593) on the same frames. Exported so the numbers live in one
 * place, and **deliberately not pressed** by this module.
 */
export const ACCEPT_DEATH_AT: Point = { x: 959, y: 583 };

export type ReviveFullReason = 'rose' | 'exhausted' | 'not-a-wipe' | 'capture-failed' | 'press-refused';

export interface ReviveFullResult {
  readonly ok: boolean;
  readonly reason: ReviveFullReason;
  /** The charges read before the press; 0 when the screen was exhausted. */
  readonly charges: number;
}

export interface ReviveFullEnv {
  readonly source: FrameSource;
  readonly actuator: Actuator;
  /** Whole-call cap. Default 8 s: one press and the rise animation. */
  readonly budgetMs?: number;
  /** Pause between the frames read while waiting for the rise animation. Default 250 ms. */
  readonly sampleMs?: number;
}

const DEFAULT_BUDGET_MS = 8_000;
const DEFAULT_SAMPLE_MS = 250;

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Spend one 再起之火 and come back up. Never throws; every exit is a value.
 */
export async function riseAgainFull(env: ReviveFullEnv): Promise<ReviveFullResult> {
  const budgetMs = env.budgetMs ?? DEFAULT_BUDGET_MS;
  const sampleMs = env.sampleMs ?? DEFAULT_SAMPLE_MS;

  let charges = 0;
  let deadline: number | null = null;
  let pressed = false;

  for (;;) {
    let frame;
    try {
      frame = await env.source.capture();
    } catch {
      return { ok: false, reason: 'capture-failed', charges };
    }
    let wipe: boolean;
    try {
      const facts = partyWipeFacts(await frame.toRgba());
      wipe = isPartyWipe(facts);
      if (!pressed && wipe) charges = facts.charges;
    } catch {
      return { ok: false, reason: 'capture-failed', charges };
    }

    if (!pressed) {
      if (!wipe) return { ok: false, reason: 'not-a-wipe', charges };
      // No charges left: press nothing. The World ends the session; the runner powers down.
      if (charges < 1) return { ok: false, reason: 'exhausted', charges };
      let answer;
      try {
        answer = await env.actuator.tap(RISE_AGAIN_AT);
      } catch {
        return { ok: false, reason: 'press-refused', charges };
      }
      if (!answer.ok) return { ok: false, reason: 'press-refused', charges };
      pressed = true;
      deadline = frame.atMs + budgetMs;
      continue;
    }

    if (!wipe) return { ok: true, reason: 'rose', charges };
    if (deadline !== null && frame.atMs >= deadline) return { ok: false, reason: 'press-refused', charges };
    await delay(sampleMs);
  }
}
