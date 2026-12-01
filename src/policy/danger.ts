/**
 * The licence to heal on a frame the loop cannot name (operator's mechanism, 2026-12-01).
 *
 * The game dims and reddens the whole screen while a party member is under its danger floor. The
 * vignette destroys the evidence the loop names a farm view by (perception/party-strip.ts carries the
 * measurement), so the frame reads unknown - and the heal is the only cure for the state that hides
 * it. The heal's next steps do not have that problem: the character page and the 一键恢复 dialog are
 * Pearson templates, which a change of exposure cannot move (measured: the page scores 0.910 at
 * 0.65-1.00 gain, the dialog 1.000 throughout). So the episode can start from the frame it cannot
 * name, verify every step by its own material, and hand back a farm view the loop can read.
 *
 * This predicate is that door, and nothing else. The heal is a debt, and the debt is the schedule's
 * (policy/heal-schedule.ts): the licence opens no new episode when nothing is owed.
 *
 * The window is **data, not a wait**: the red outlives the heal by about 3 s while the vignette
 * lifts (operator, 2026-12-01), so a strip still in the danger ink right after a heal is not new
 * evidence - the page is closing, and a second episode would take the frame from its own close.
 * Three seconds is far inside the stall clock's first escalation (a quarter of stallStopSeconds,
 * 30 s at the defaults), so waiting it out cannot be mistaken for a stall.
 */

/** How long the danger ink may outlive a finished heal, ms (operator, 2026-12-01: ~3 s). */
export const DANGER_LIFT_MS = 3_000;

/** What one tick knows about a licence. Every field is a fact the caller already holds. */
export interface DangerFacts {
  /** The frame no recogniser named. A named screen starts the heal by its own route. */
  readonly unnamed: boolean;
  /** The party strip's danger ink (perception/party-strip.ts). */
  readonly danger: boolean;
  /** The heal's debt (policy/heal-schedule.ts). */
  readonly owed: boolean;
  /** Since the last episode ended, ms; null when none has ended this session. */
  readonly sinceHealMs: number | null;
}

/** Whether this frame licenses starting the heal episode. */
export function dangerLicence(facts: DangerFacts): boolean {
  if (!facts.unnamed || !facts.danger || !facts.owed) return false;
  if (facts.sinceHealMs !== null && facts.sinceHealMs < DANGER_LIFT_MS) return false;
  return true;
}
