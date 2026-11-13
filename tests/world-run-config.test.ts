import { describe, expect, it } from 'vitest';
import { WVD_DEFAULTS } from '../src/config.ts';
import { resolveHealAfterChests, resolveOpenerSlot, resolveSimplifiedRest } from '../scripts/world-run-config.ts';

/**
 * `WVD_OPENER_SLOT` is the standalone World harness's config path for the opener slot; the app's is
 * `worlds.wvd.openerSlot`. The override must pass only an id the fixed grid addresses: a typo has to
 * warn and keep the shipped default, because the configured slot is the whole opener policy and a
 * different card than the operator named would spend the chest.
 */

describe('WVD_OPENER_SLOT', () => {
  it('passes the default when the variable is unset', () => {
    expect(resolveOpenerSlot(undefined)).toEqual({ slot: 'bottom-middle', warning: null });
    expect(WVD_DEFAULTS.openerSlot).toBe('bottom-middle');
  });

  it('passes every valid slot id unchanged', () => {
    for (const id of ['top-left', 'top-middle', 'top-right', 'bottom-left', 'bottom-middle', 'bottom-right']) {
      expect(resolveOpenerSlot(id)).toEqual({ slot: id, warning: null });
    }
  });

  it('refuses an invalid id with a warning and keeps the default', () => {
    const resolved = resolveOpenerSlot('top_right');
    expect(resolved.slot).toBe(WVD_DEFAULTS.openerSlot);
    expect(resolved.warning).toContain('top_right');
    expect(resolved.warning).toContain(WVD_DEFAULTS.openerSlot);
  });

  it('refuses an empty or padded value: only an exact id is a slot', () => {
    for (const value of ['', ' ', ' top-right', 'top-right ']) {
      const resolved = resolveOpenerSlot(value);
      expect(resolved.slot).toBe(WVD_DEFAULTS.openerSlot);
      expect(resolved.warning).not.toBeNull();
    }
  });
});
describe('WVD_SIMPLIFIED_REST', () => {
  it('passes the default (on) when the variable is unset', () => {
    expect(resolveSimplifiedRest(undefined)).toEqual({ enabled: true, warning: null });
    expect(WVD_DEFAULTS.simplifiedRest).toBe(true);
  });

  it('accepts 1/true and 0/false', () => {
    for (const raw of ['1', 'true']) expect(resolveSimplifiedRest(raw)).toEqual({ enabled: true, warning: null });
    for (const raw of ['0', 'false']) expect(resolveSimplifiedRest(raw)).toEqual({ enabled: false, warning: null });
  });

  it('refuses an invalid value and keeps the default', () => {
    for (const raw of ['', 'yes', '2', ' true']) {
      const resolved = resolveSimplifiedRest(raw);
      expect(resolved.enabled).toBe(WVD_DEFAULTS.simplifiedRest);
      expect(resolved.warning).not.toBeNull();
    }
  });
});

describe('WVD_HEAL_AFTER_CHESTS', () => {
  it('passes the default when unset', () => {
    expect(resolveHealAfterChests(undefined)).toEqual({ count: WVD_DEFAULTS.healAfterChests, warning: null });
  });

  it('accepts 0 and 99', () => {
    expect(resolveHealAfterChests('0')).toEqual({ count: 0, warning: null });
    expect(resolveHealAfterChests('99')).toEqual({ count: 99, warning: null });
    expect(resolveHealAfterChests('100')).toEqual({ count: 100, warning: null });
  });

  it('refuses an out-of-range or non-integer value', () => {
    for (const raw of ['-1', '101', '3.5', 'many', '']) {
      const resolved = resolveHealAfterChests(raw);
      expect(resolved.count).toBe(WVD_DEFAULTS.healAfterChests);
      expect(resolved.warning).not.toBeNull();
    }
  });
});
