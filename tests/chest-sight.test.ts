/**
 * The chest sight's hold (policy/chest-sight.ts, operator rule 2026-11-14): one frame may not answer
 * "this floor has no chest". A drawn chest is evidence at once; an empty map has to survive three
 * seconds of reads before the route is allowed to spend the floor on it.
 */
import { describe, expect, it } from 'vitest';
import {
  CHEST_SIGHT_HOLD_MS,
  CHEST_SIGHT_MIN_READS,
  NO_CHEST_SIGHT,
  nextChestSight,
  type ChestSightBook,
} from '../src/policy/chest-sight.ts';

const empty = { chests: 0 };
const one = { chests: 1 };

/** Feed the same frame `times` ticks `stepMs` apart, from `atMs`, returning the final answer. */
function run(
  read: { readonly chests: number } | null,
  times: number,
  stepMs: number,
  atMs = 1_000,
): { readonly book: ChestSightBook; readonly sight: unknown; readonly lastMs: number } {
  let book = NO_CHEST_SIGHT;
  let sight: unknown = { kind: 'unconfirmed' };
  let now = atMs;
  for (let index = 0; index < times; index += 1) {
    const step = nextChestSight(book, read, now);
    book = step.book;
    sight = step.sight;
    now += stepMs;
  }
  return { book, sight, lastMs: now - stepMs };
}

describe('the chest sight', () => {
  it('publishes a drawn chest on the frame that draws it', () => {
    expect(run(one, 1, 100).sight).toEqual({ kind: 'chests', count: 1 });
    expect(run({ chests: 3 }, 1, 100).sight).toEqual({ kind: 'chests', count: 3 });
  });

  it('holds the first empty frame back instead of answering "no chest"', () => {
    // The measured failure: one frame at the doorstep read empty and the route left the floor inside
    // the same second. The first frame may not be the answer.
    expect(run(empty, 1, 100).sight).toEqual({ kind: 'unconfirmed' });
  });

  it('still holds before the span is spent, however many reads it takes', () => {
    // 2.9 s of empty reads at 10 Hz: 29 looks, none of them the answer.
    const { sight } = run(empty, Math.floor((CHEST_SIGHT_HOLD_MS - 100) / 100), 100);
    expect(sight).toEqual({ kind: 'unconfirmed' });
  });

  it('publishes "empty" once the span and the read count are both spent', () => {
    const { sight } = run(empty, Math.ceil(CHEST_SIGHT_HOLD_MS / 100) + 1, 100);
    expect(sight).toEqual({ kind: 'empty' });
  });

  it('counts reads, not only the clock: one slow look is not a span', () => {
    // The readout OCR can make a tick 4 s long. One look then must not publish an empty floor.
    expect(run(empty, 1, 5_000).sight).toEqual({ kind: 'unconfirmed' });
    expect(CHEST_SIGHT_MIN_READS).toBeGreaterThan(1);
  });

  it('ends the run when a chest appears, and re-arms the hold after it', () => {
    let book = NO_CHEST_SIGHT;
    book = nextChestSight(book, empty, 0).book;
    expect(nextChestSight(book, one, 3_000).sight).toEqual({ kind: 'chests', count: 1 });
    // The chest is gone again: this is a fresh run, so the hold starts over rather than inheriting the
    // earlier empty reads (they belonged to a map that still had a chest on it).
    expect(nextChestSight(NO_CHEST_SIGHT, empty, 4_000).sight).toEqual({ kind: 'unconfirmed' });
  });

  it('forgets the run when the map closes, so the next open cannot inherit it', () => {
    const first = run(empty, Math.ceil(CHEST_SIGHT_HOLD_MS / 100) + 1, 100);
    expect(first.sight).toEqual({ kind: 'empty' });
    const closed = nextChestSight(first.book, null, first.lastMs + 100);
    expect(closed.book).toEqual(NO_CHEST_SIGHT);
    expect(closed.sight).toEqual({ kind: 'unconfirmed' });
    // A day of reading the same map is not a licence for the next one.
    expect(nextChestSight(closed.book, empty, first.lastMs + 200).sight).toEqual({ kind: 'unconfirmed' });
  });
});
