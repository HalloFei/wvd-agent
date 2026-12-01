import { describe, expect, it } from 'vitest';
import { DANGER_CONFIRM_FRAMES, DANGER_HOLD_MS, DANGER_LIFT_MS, dangerLicence } from '../src/policy/danger.ts';
import type { GameMode } from '../src/contracts.ts';

/**
 * The licence to heal on a frame the loop cannot name (2026-12-01).
 *
 * The game dims and reddens the whole screen while a party member is under its danger floor, and the
 * only cure is the heal — which needs a named farm view to start. This predicate is the door: it
 * opens exactly once per owed heal, only on an unnamed frame whose strip carries the danger ink, and
 * never inside the lift window after a heal (the operator: ~3 s is enough for the vignette to go).
 */
/** Every field at its licensed value, so a case varies exactly one fact. */
const licensed = (over: Partial<Parameters<typeof dangerLicence>[0]> = {}) => ({
  unnamed: true, danger: true, owed: true, dangerFrames: DANGER_CONFIRM_FRAMES,
  dangerForMs: 0, mode: 'dungeon' as GameMode, sinceHealMs: null as number | null, ...over,
});

describe('the danger licence', () => {
  it('does not licence while the battle owns the screen, and takes it once the mark has held', () => {
    // Operator's rule (2026-12-02): the heal must happen AFTER the battle — a tap into a battle's
    // frames opens nothing, and the episode then waits on a page that cannot exist (00:29:00 started
    // one while the mode was battle). The mode machine holds `battle` through unnamed frames, so the
    // release is the frame's own evidence held long enough: no battle is drawn for 3 s, which no
    // battle animation survives.
    expect(dangerLicence(licensed({ mode: 'battle', dangerForMs: DANGER_HOLD_MS - 1 }))).toBe(false);
    expect(dangerLicence(licensed({ mode: 'battle', dangerForMs: DANGER_HOLD_MS }))).toBe(true);
  });

  it('treats the chest flow the same way, and the open farm view at once', () => {
    expect(dangerLicence(licensed({ mode: 'chest', dangerForMs: 1_000 }))).toBe(false);
    expect(dangerLicence(licensed({ mode: 'chest', dangerForMs: DANGER_HOLD_MS }))).toBe(true);
    expect(dangerLicence(licensed({ mode: 'dungeon', dangerForMs: 0 }))).toBe(true);
    expect(dangerLicence(licensed({ mode: 'unknown', dangerForMs: 0 }))).toBe(true);
  });
  it('licenses the heal on an unnamed, owed frame whose strip is in the danger ink', () => {
    expect(dangerLicence(licensed())).toBe(true);
  });

  it('waits for the mark to hold: one frame is not the answer', () => {
    // The operator's rule for every read that licenses an act (2026-11-14): one frame may not be the
    // answer. The debt arms exactly when the battle ends and the screen is a transition, so the first
    // frame the licence could see is the one least like the farm view (2026-12-01 00:29: a chest lid,
    // licensed on one frame, healed nothing and held the loop for two minutes).
    expect(dangerLicence(licensed({ dangerFrames: 1 }))).toBe(false);
    expect(dangerLicence(licensed())).toBe(true);
  });

  it('does not licence a frame that is named', () => {
    // A named screen starts the heal by its own route (dungeon, dungeonmap, character-page); the
    // licence exists only for the frame no recogniser can name.
    expect(dangerLicence(licensed({ unnamed: false }))).toBe(false);
  });

  it('does not licence a heal nobody owes', () => {
    expect(dangerLicence(licensed({ owed: false }))).toBe(false);
  });

  it('does not licence a strip that carries no danger ink', () => {
    expect(dangerLicence(licensed({ danger: false }))).toBe(false);
  });

  it('withholds the licence while the last heal is still lifting', () => {
    // The red outlives the heal by ~3 s. Inside that window the strip is not new evidence: the page
    // is closing and a second episode would take the frame from its own close.
    expect(dangerLicence(licensed({ sinceHealMs: 0 }))).toBe(false);
    expect(dangerLicence(licensed({ sinceHealMs: DANGER_LIFT_MS - 1 }))).toBe(false);
    expect(dangerLicence(licensed({ sinceHealMs: DANGER_LIFT_MS }))).toBe(true);
  });
});
