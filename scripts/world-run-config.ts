/**
 * The standalone World harness's config layer: the environment overrides `scripts/world-run.ts`
 * applies to `WVD_DEFAULTS` for one run.
 *
 * The app's opener choice is the config row `worlds.wvd.openerSlot`; this harness has no app
 * config, so one run names the slot in `WVD_OPENER_SLOT`. The resolution lives here, not in the
 * harness, because `world-run.ts` starts a World and its loop on import — a test can read this
 * module, and the override is the part worth testing without a game.
 */
import { WVD_DEFAULTS } from '../src/config.ts';
import { OPENER_SLOTS, openerSlotIndex } from '../src/perception/opener.ts';

const SLOT_IDS = OPENER_SLOTS.map((slot) => slot.id).join(', ');

/**
 * The opener slot for one run: `raw` (`WVD_OPENER_SLOT`) when it names a card, otherwise the
 * default.
 *
 * An **unset** variable is the default silently — nothing was asked for. Any value that is not one
 * of the six exact ids is refused by name and the default is kept: the configured slot is the whole
 * opener policy, so a typo must not tap a different card than the operator named.
 */
export function resolveOpenerSlot(raw: string | undefined): { slot: string; warning: string | null } {
  if (raw === undefined) return { slot: WVD_DEFAULTS.openerSlot, warning: null };
  if (openerSlotIndex(raw) !== null) return { slot: raw, warning: null };
  return {
    slot: WVD_DEFAULTS.openerSlot,
    warning: 'WVD_OPENER_SLOT=' + JSON.stringify(raw) + ' is not a card slot (' + SLOT_IDS
      + '); keeping ' + WVD_DEFAULTS.openerSlot,
  };
}
