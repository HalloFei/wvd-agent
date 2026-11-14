/**
 * The party's revive QTE (operator rule 2026-11-14: *resume* — the loop answers it, it does not stop).
 *
 * When a member falls in battle the game puts a modal up: the battle view with the boss's HUD, a
 * pale-violet ring over the fallen member, and a **close X** in the bottom-right corner. The
 * perception has named the screen since 2026-11-05 (`perception/revive-qte.ts`: the ring and the X's
 * bright window), but the loop deliberately pressed nothing and stopped the session — a party death
 * was Coo's decision. The operator's ruling for the unattended farm is the opposite: close the prompt
 * and carry on.
 *
 * The X's point is **measured, not guessed**: the bright-pixel centroid in the bottom-right 7 % window
 * of both recorded frames — `testdata/battle-2026-11-02/revive-qte.jpg` and the escalation snapshot of
 * the 2026-11-14 20:26 death — is (1857,1004) at 1920x1080, within 1 px of each other.
 */
import type { ActionResult, Actuator, Point } from '../contracts.ts';

/** The revive modal's close X, the bright centroid of its window on both recorded frames. */
export const REVIVE_CLOSE_AT: Point = { x: 1_857, y: 1_004 };

/** Close the revive QTE: one tap on the modal's X, the only control the screen offers. */
export async function closeReviveQte(actuator: Actuator): Promise<ActionResult> {
  return actuator.tap(REVIVE_CLOSE_AT);
}
