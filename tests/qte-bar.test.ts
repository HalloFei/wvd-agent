/**
 * The bar's own book (policy/qte.ts, operator rule 2026-11-15): press while the bar is live, click
 * 解除 as the second attempt, and once the presses are spent poke it blind once a second until the
 * screen moves. Kept out of the loop on purpose — what a bar has spent is a fact about the QTE.
 */
import { describe, expect, it } from 'vitest';
import {
  NEW_QTE_BAR,
  nextQteBarStep,
  QTE_BLIND_TAP_AT,
  QTE_BLIND_TAP_MS,
  QTE_FALLBACK_AFTER,
  QTE_MAX_TRIES_PER_BAR,
  type QteBarBook,
} from '../src/policy/qte.ts';

const BUTTON = { x: 958, y: 662 };

/** Walk the book the way the loop does, one tick at a time. */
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
    book = step.book;
  }
  return { kinds, book, points };
}

describe('the bar book', () => {
  it('presses while the bar has budget, and counts only presses', () => {
    const { kinds, book } = run([0]);
    expect(kinds).toEqual(['press']);
    expect(book.presses).toBe(1);
    expect(book.fallbackDone).toBe(false);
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
