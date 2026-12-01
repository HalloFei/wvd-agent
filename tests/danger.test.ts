import { describe, expect, it } from 'vitest';
import { DANGER_LIFT_MS, dangerLicence } from '../src/policy/danger.ts';

/**
 * The licence to heal on a frame the loop cannot name (2026-12-01).
 *
 * The game dims and reddens the whole screen while a party member is under its danger floor, and the
 * only cure is the heal — which needs a named farm view to start. This predicate is the door: it
 * opens exactly once per owed heal, only on an unnamed frame whose strip carries the danger ink, and
 * never inside the lift window after a heal (the operator: ~3 s is enough for the vignette to go).
 */
describe('the danger licence', () => {
  it('licenses the heal on an unnamed, owed frame whose strip is in the danger ink', () => {
    expect(dangerLicence({ unnamed: true, danger: true, owed: true, sinceHealMs: null })).toBe(true);
  });

  it('does not licence a frame that is named', () => {
    // A named screen starts the heal by its own route (dungeon, dungeonmap, character-page); the
    // licence exists only for the frame no recogniser can name.
    expect(dangerLicence({ unnamed: false, danger: true, owed: true, sinceHealMs: null })).toBe(false);
  });

  it('does not licence a heal nobody owes', () => {
    expect(dangerLicence({ unnamed: true, danger: true, owed: false, sinceHealMs: null })).toBe(false);
  });

  it('does not licence a strip that carries no danger ink', () => {
    expect(dangerLicence({ unnamed: true, danger: false, owed: true, sinceHealMs: null })).toBe(false);
  });

  it('withholds the licence while the last heal is still lifting', () => {
    // The red outlives the heal by ~3 s. Inside that window the strip is not new evidence: the page
    // is closing and a second episode would take the frame from its own close.
    expect(dangerLicence({ unnamed: true, danger: true, owed: true, sinceHealMs: 0 })).toBe(false);
    expect(dangerLicence({ unnamed: true, danger: true, owed: true, sinceHealMs: DANGER_LIFT_MS - 1 })).toBe(false);
    expect(dangerLicence({ unnamed: true, danger: true, owed: true, sinceHealMs: DANGER_LIFT_MS })).toBe(true);
  });
});
