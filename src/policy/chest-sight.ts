/**
 * How "the map shows no chest" becomes a fact the loop may act on.
 *
 * The map reader draws a floor's chest cells off a **single frame**. On the FFXI farm floor that read
 * misses now and then: measured 2026-11-14 on a 13-cycle soak, cycles 8 and 10 opened the map at the
 * doorstep, read no chest, and the route ordered the exit inside the same second — cycle 8's own exit
 * walk then put a `chest-opening` screen up nine seconds later, so the floor had a chest the read did
 * not report. The same read can be right for the wrong reason too: an unreadable frame, a drifted title
 * key and a genuinely empty floor all look alike.
 *
 * A frame that **shows** a chest is evidence as soon as it is seen. A frame that shows none is only the
 * absence of evidence, and the absence must hold before the policy is allowed to spend the floor on it.
 * Operator rule 2026-11-14: **one frame may not be the answer** — scan across frames, and publish "no
 * chest" only after the empty read has survived `CHEST_SIGHT_HOLD_MS`.
 *
 * The book below is the World's to hold: it is the one component that sees every tick, and the leaf
 * readers cannot keep it — `CompositePerceiver` returns at the first recogniser that names the frame
 * (`perception/composite.ts`), so `MapPerceiver` never sees the frames on which the map is closed and
 * cannot tell one map-open from the next. The rules stay here, the way `chest-probe.ts` and
 * `heal-schedule.ts` keep theirs, and the World only carries the book.
 */

/** The World's book for one map-open: the run of empty reads the current map has produced. */
export interface ChestSightBook {
  /** When the current run of empty reads began, ms; `null` before the first empty read of this map. */
  readonly emptySinceMs: number | null;
  /** How many consecutive empty reads the run has. */
  readonly emptyReads: number;
}

/** A map that has not been read yet: no empty run open, nothing held. */
export const NO_CHEST_SIGHT: ChestSightBook = { emptySinceMs: null, emptyReads: 0 };

/**
 * How long an empty map read must hold before "no chest" is published, ms (operator, 2026-11-14:
 * "over 3s span or so"). It is a constant, not a per-open budget: the cost is paid only on a map that
 * reads empty — once at the exit the farm ordered and, on a bad arrival, once at the doorstep.
 */
export const CHEST_SIGHT_HOLD_MS = 3_000;

/**
 * How many empty reads the span must contain. A tick can take seconds when the readout OCR escalates,
 * and a single slow look must not satisfy a three-second span by itself.
 */
export const CHEST_SIGHT_MIN_READS = 2;

/** What the map currently says about the floor's chests, after the hold. */
export type ChestSight =
  /** A chest is drawn: evidence now, no waiting. */
  | { readonly kind: 'chests'; readonly count: number }
  /** The map has shown no chest for the whole hold: the floor is done. */
  | { readonly kind: 'empty' }
  /** Nothing is published yet: an empty read that has not held, or no map on this frame. */
  | { readonly kind: 'unconfirmed' };

/**
 * One frame's contribution to the sight. `read` is `null` when the screen in hand is not a map at
 * all — the map closed, so the run ends with it and the next open starts a fresh one.
 *
 * Pure: the previous book and this frame's chest count in, the next book and the published sight out.
 */
export function nextChestSight(
  book: ChestSightBook,
  read: { readonly chests: number } | null,
  nowMs: number,
  holdMs: number = CHEST_SIGHT_HOLD_MS,
): { readonly book: ChestSightBook; readonly sight: ChestSight } {
  if (read === null) return { book: NO_CHEST_SIGHT, sight: { kind: 'unconfirmed' } };
  if (read.chests > 0) return { book: NO_CHEST_SIGHT, sight: { kind: 'chests', count: read.chests } };
  const emptySinceMs = book.emptySinceMs ?? nowMs;
  const emptyReads = book.emptyReads + 1;
  // A zero hold is the old behaviour on purpose (tests that are about anything else, and the config's
  // own `chestSightHoldMs: 0`): one read publishes, as the loop did before 2026-11-14.
  const minReads = holdMs <= 0 ? 1 : CHEST_SIGHT_MIN_READS;
  const held = emptyReads >= minReads && nowMs - emptySinceMs >= holdMs;
  return { book: { emptySinceMs, emptyReads }, sight: held ? { kind: 'empty' } : { kind: 'unconfirmed' } };
}
