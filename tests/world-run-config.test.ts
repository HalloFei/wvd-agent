import { describe, expect, it } from 'vitest';
import { WVD_DEFAULTS } from '../src/config.ts';
import { resolveOpenerSlot } from '../scripts/world-run-config.ts';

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
