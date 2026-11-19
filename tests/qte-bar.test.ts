/**
 * The bar's own book (policy/qte.ts, operator rule 2026-11-15): press while the bar is live, click
 * 解除 as the second attempt, and once the presses are spent poke it blind once a second until the
 * screen moves. Kept out of the loop on purpose — what a bar has spent is a fact about the QTE.
 */
import { describe, expect, it } from 'vitest';
import {
  NEW_QTE_BAR,
  nextQteBarStep,
  noteQtePress,
  noteQteResolved,
  NEW_QTE_CARRY,
  noteQteCarry,
  QTE_BLIND_TAP_AT,
  QTE_BLIND_TAP_MS,
  QTE_CARRY_ALPHA,
  QTE_CARRY_MAX_PX,
  QTE_CARRY_PRIOR_PX,
  QTE_FALLBACK_AFTER,
  QTE_MAX_TRIES_PER_BAR,
  type QteBarBook,
} from '../src/policy/qte.ts';

const BUTTON = { x: 958, y: 662 };

/**
 * Walk the book the way the loop does, one tick at a time. A `press` step is followed by the sub-loop's
 * `ok` — the pass is spent only then (`noteQtePress`), which is the 2026-11-18 correction.
 */
function run(ticks: readonly number[], button: { x: number; y: number } | null = BUTTON): {
  readonly kinds: string[];
  readonly book: QteBarBook;
  readonly points: { x: number; y: number }[];
} {
  let book = NEW_QTE_BAR;
  const kinds: string[] = [];
  const points: { x: number; y: number }[] = [];
  for (const now of ticks) {
    const step = nextQteBarStep(book, button, now);
    kinds.push(step.kind === 'click' ? `click:${step.why}` : step.kind);
    if (step.kind === 'click') points.push(step.at);
    book = step.kind === 'press' ? noteQtePress(step.book) : step.book;
  }
  return { kinds, book, points };
}

describe('the carry book (2026-11-19)', () => {
  it('starts at the measured prior: 34 px, a distance, with no samples', () => {
    expect(NEW_QTE_CARRY.px).toBe(QTE_CARRY_PRIOR_PX);
    expect(NEW_QTE_CARRY.samples).toBe(0);
  });

  it('learns the truth a press saw: the applied carry plus the miss that remained', () => {
    // The plan applied 62 px and the marker parked 1 px past the target, so the game added 63 px.
    const next = noteQteCarry(NEW_QTE_CARRY, 62, 1);
    expect(next.px).toBeCloseTo(34 + QTE_CARRY_ALPHA * (63 - 34), 9);
    expect(next.samples).toBe(1);
    // A negative truth (an *early* park) pulls the book down: the offset can be either sign.
    const early = noteQteCarry(NEW_QTE_CARRY, 62, -65);
    expect(early.px).toBeLessThan(NEW_QTE_CARRY.px);
  });

  it('is clamped, and ignores a press whose park could not be read', () => {
    expect(noteQteCarry(NEW_QTE_CARRY, 1_000, 1_000).px).toBe(QTE_CARRY_MAX_PX);
    expect(noteQteCarry(NEW_QTE_CARRY, -1_000, -1_000).px).toBe(-QTE_CARRY_MAX_PX);
    expect(noteQteCarry(NEW_QTE_CARRY, Number.NaN, 1)).toBe(NEW_QTE_CARRY);
    expect(noteQteCarry(NEW_QTE_CARRY, 62, Number.POSITIVE_INFINITY)).toBe(NEW_QTE_CARRY);
  });

  it('settles on the offset every press shows', () => {
    // Every press reveals the same truth: the plan applied `book.px`, and the park came back
    // `30 - book.px` past the target — i.e. applied + rest = 30 px of real carry each time.
    let book = NEW_QTE_CARRY;
    for (let press = 0; press < 40; press += 1) book = noteQteCarry(book, book.px, 30 - book.px);
    expect(book.samples).toBe(40);
    expect(book.px).toBeGreaterThan(29.9);
    expect(book.px).toBeLessThanOrEqual(30.001);
  });
});

describe('the bar book', () => {
  it('presses while the bar has budget, and counts only presses', () => {
    const { kinds, book } = run([0]);
    expect(kinds).toEqual(['press']);
    expect(book.presses).toBe(1);
    expect(book.fallbackDone).toBe(false);
  });

  it('does not spend a pass on a bar that answered, and never clicks 解除 at it', () => {
    // The 2026-11-18 run's 7-of-7 "press failed 2 times": the decision after our own press met a bar
    // that had already resolved (a dimmed 解除 is what the press itself leaves for ~3 s), the book
    // counted it, and the fallback clicked a bar that was done. A resolved read starts the book over.
    let book = NEW_QTE_BAR;
    book = noteQtePress(nextQteBarStep(book, BUTTON, 0).book);          // one real press
    book = noteQteResolved();                                            // the bar dims: answered
    const resolved = nextQteBarStep(book, BUTTON, 100);
    expect(resolved.kind).toBe('press');
    expect(resolved.book.presses).toBe(0);
    expect(resolved.book.fallbackDone).toBe(false);
  });

  it('counts only the presses the sub-loop sent, never the decisions', () => {
    // Two decisions that end without a press (a bar with no plan, a budget spent waiting) spend nothing:
    // the second attempt is still ahead of the bar, not behind it.
    let book = NEW_QTE_BAR;
    book = nextQteBarStep(book, BUTTON, 0).book;
    book = nextQteBarStep(book, BUTTON, 100).book;
    expect(book.presses).toBe(0);
    expect(nextQteBarStep(book, BUTTON, 200).kind).toBe('press');
  });

  it('clicks 解除 as the second attempt, once', () => {
    const { kinds, points } = run([0, 100, 200, 300]);
    expect(kinds.slice(0, QTE_FALLBACK_AFTER + 1)).toEqual([
      'press', 'press', 'click:second-attempt',
    ]);
    expect(points[0]).toEqual(BUTTON);
  });

  it('pokes blind once the presses are spent, once a pace, for ever', () => {
    const ticks = Array.from({ length: 21 }, (_, index) => index * 100);
    const capped = run(ticks);
    // Six presses and the second-attempt click, then the pokes start.
    expect(capped.book.presses).toBe(QTE_MAX_TRIES_PER_BAR);
    const first = ticks.findIndex((_, index) => capped.kinds[index] === 'click:spent');
    expect(first).toBeGreaterThan(0);
    const later = capped.kinds.slice(first);
    // The first poke, then one per QTE_BLIND_TAP_MS; a tick inside the pace is a wait.
    // One poke on the tick the budget ends, another a second later, and waits in between.
    expect(later.filter((kind) => kind === 'click:spent').length).toBeGreaterThanOrEqual(2);
    expect(QTE_BLIND_TAP_MS).toBe(1_000);
    expect(later).toContain('wait');
  });

  it('falls back to the measured 解除 point when the frame could not place it', () => {
    const { points } = run([0, 100, 200], null);
    expect(points[0]).toEqual(QTE_BLIND_TAP_AT);
  });

  it('keeps poking a spent bar even when the parse never places the button', () => {
    const ticks = Array.from({ length: 12 }, (_, index) => index * 400);
    const { kinds } = run(ticks, null);
    const pokes = kinds.filter((kind) => kind === 'click:spent').length;
    expect(pokes).toBeGreaterThanOrEqual(2);
  });
});
