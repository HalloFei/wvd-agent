/**
 * The composition root's chest wiring (plan 2026-11-13: the fixed opener slot).
 *
 * `ChestPerceiver` — the composite's first perceiver — is built in `main.ts` in `'fixed'` opener
 * mode: production names the 由谁打开? panel by its gate alone and the World taps the configured
 * `worlds.wvd.openerSlot`, so no opener OCR tier, OCR window or tier log is wired. `ChestPerceiver`
 * still accepts all three for the parser, which stays for tests and diagnostics.
 *
 * The R8/R9 history this file used to pin — the OCR tier as the opener's escalation — ended with the
 * fixed slot: there is no 陷阱 field in the production opener choice to escalate.
 */
import { describe, expect, it, vi } from 'vitest';
import { WVD_DEFAULTS } from '../src/config.ts';
import { createWvdWorld } from '../src/main.ts';

/** The composition root's own wiring, captured rather than run: `createWvdWorld` builds the chest perceiver. */
const openerOptions = vi.hoisted(
  () => [] as Array<{
    readonly openerMode?: unknown;
    readonly trapReader?: unknown;
    readonly onOpenerTiers?: unknown;
    readonly ocrWindowMs?: unknown;
  }>,
);

vi.mock('../src/perception/chest.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/perception/chest.ts')>();
  return {
    ...actual,
    ChestPerceiver: class {
      constructor(options: {
        openerMode?: unknown;
        trapReader?: unknown;
        onOpenerTiers?: unknown;
        ocrWindowMs?: unknown;
      } = {}) {
        openerOptions.push(options);
      }
      observe() {
        return Promise.resolve({ screen: 'unknown' as const, atMs: 0, confidence: 0 });
      }
    },
  };
});

describe('the composition root opens the chest with the fixed slot, not the parser', () => {
  it('constructs ChestPerceiver in fixed mode and wires no opener OCR read', () => {
    openerOptions.length = 0;
    createWvdWorld({ cfg: WVD_DEFAULTS, timezone: 'Asia/Shanghai' });

    expect(openerOptions).toHaveLength(1);
    expect(openerOptions[0]!.openerMode).toBe('fixed');
    expect(openerOptions[0]!.trapReader).toBeUndefined();
    expect(openerOptions[0]!.onOpenerTiers).toBeUndefined();
    expect(openerOptions[0]!.ocrWindowMs).toBeUndefined();
  });
});
