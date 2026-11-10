import { readFile } from 'node:fs/promises';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import type { Frame, RgbaImage } from '../src/contracts.ts';
import { CombatPerceiver } from '../src/perception/combat.ts';
import {
  AUTO_BUTTON,
  BUTTON_INK_MIN,
  readFacts,
  SHOP_BAND_INK_MIN,
  SPEED_BUTTON,
  TURN_ORDER_DETAIL_MIN,
  WINDOW_RADIUS,
} from '../src/perception/facts.ts';
import { screenStandings, settlesAgainst } from '../src/perception/screens.ts';

const TOWN_LIVE = new URL('../testdata/screens/2026-11-07-town-live/', import.meta.url);
const BATTLE = new URL('../testdata/battle-2026-11-02/', import.meta.url);
const LIVE = new URL('../testdata/screens/2026-10-25-live/', import.meta.url);
const FFXI = new URL('../testdata/screens/2026-10-24-ffxi/', import.meta.url);
const NAV_4F = new URL('../testdata/nav-2026-10-24-ffxi4f/', import.meta.url);
const NAV = new URL('../testdata/nav-1024-0213/', import.meta.url);
const HARKEN = new URL('../testdata/screens/2026-11-11-harken-blessing/', import.meta.url);

/** The five committed frames the old measurement named combat, on both HUD layouts. */
const BATTLES = [
  [BATTLE, 'command-phase.jpg'],
  [BATTLE, 'alice-command-phase.jpg'],
  [LIVE, 'combat-command.jpg'],
  [FFXI, 'combat.jpg'],
  [NAV_4F, 'combat.jpg'],
] as const;

async function imageAt(dir: URL, name: string): Promise<RgbaImage> {
  const decoded = jpeg.decode(await readFile(new URL(name, dir)), { useTArray: true });
  return { data: decoded.data, width: decoded.width, height: decoded.height };
}

async function frameAt(dir: URL, name: string): Promise<Frame> {
  const image = await imageAt(dir, name);
  return { atMs: 0, width: image.width, height: image.height, toRgba: async () => image };
}

describe('CombatPerceiver and the live town page (2026-11-07 21:14)', () => {
  it('lights both button windows on the town, so the ink gate alone cannot separate it', async () => {
    // Measured on the live client's own capture: 0.0239 on the speed window and 0.0288 on the auto
    // window, both over BUTTON_INK_MIN, and inside the recorded battle range (0.0086-0.0314 and
    // 0.0107-0.0153). The party panel's sparkle and the sunlit street sit in the two windows.
    const facts = readFacts(await imageAt(TOWN_LIVE, 'town-1920.jpg'));
    expect(facts.speedInk).toBeGreaterThanOrEqual(BUTTON_INK_MIN);
    expect(facts.autoInk).toBeGreaterThanOrEqual(BUTTON_INK_MIN);
    expect(facts.shopBandInkPx).toBeGreaterThanOrEqual(SHOP_BAND_INK_MIN);
  });

  it('refuses the town page instead of naming it a battle at confidence 1.0', async () => {
    // Live consequence: named combat at 1.0, the World pressed 自動 and 倍速 on the town, and the
    // presses opened 每日任务 and the character page - two stalls the same night.
    const frame = await frameAt(TOWN_LIVE, 'town-1920.jpg');
    const image = await frame.toRgba();
    expect(settlesAgainst(screenStandings(readFacts(image)), 'combat')).toBe(true);
    expect((await new CombatPerceiver().observe(frame)).screen).toBe('unknown');
  });

  it('still names the five committed battle frames', async () => {
    for (const [dir, name] of BATTLES) {
      const observation = await new CombatPerceiver().observe(await frameAt(dir, name));
      expect(observation.screen, name).toBe('combat');
      expect(observation.confidence, name).toBeGreaterThanOrEqual(0.8);
    }
  });

  it('still refuses a map whose walls fill both button windows', async () => {
    const observation = await new CombatPerceiver().observe(await frameAt(NAV, 'popup.jpg'));
    expect(observation.screen).toBe('unknown');
  });
});

/**
 * The battle's bright band and nothing else: the 2026-11-11 00:21:11 arrival at the harken was named
 * combat at confidence 1.0 because the page's obelisk glow lit both button windows, and the reader had
 * no other evidence. The paste puts exactly that band on the page's own frame.
 */
function withBattleWindows(image: RgbaImage): RgbaImage {
  const data = Uint8Array.from(image.data);
  for (const centre of [SPEED_BUTTON, AUTO_BUTTON]) {
    for (let y = centre.y - WINDOW_RADIUS; y <= centre.y + WINDOW_RADIUS; y += 1) {
      for (let x = centre.x - WINDOW_RADIUS; x <= centre.x + WINDOW_RADIUS; x += 1) {
        const offset = (y * image.width + x) * 4;
        data[offset] = 250;
        data[offset + 1] = 250;
        data[offset + 2] = 250;
        data[offset + 3] = 255;
      }
    }
  }
  return { data, width: image.width, height: image.height };
}

describe('the battle anchor: the turn-order column (2026-11-11)', () => {
  it('refuses a harken page even when a bright band lights both button windows', async () => {
    // Live 2026-11-11 00:21:11: the exit's F walk arrived at the harken and the frame was named
    // combat for ~10 s - no battle existed. The two ink windows were the reader's only evidence.
    for (const name of ['blessing.jpg', 'floor-list.jpg']) {
      const pasted = withBattleWindows(await imageAt(HARKEN, name));
      const facts = readFacts(pasted);
      // The paste clears the ink gate: without an anchor this frame is combat at 1.0.
      expect(facts.speedInk, name).toBeGreaterThanOrEqual(BUTTON_INK_MIN);
      expect(facts.autoInk, name).toBeGreaterThanOrEqual(BUTTON_INK_MIN);
      const frame: Frame = { atMs: 0, width: 1920, height: 1080, toRgba: async () => pasted };
      expect((await new CombatPerceiver().observe(frame)).screen, name).toBe('unknown');
      // The page rules nothing out; it simply carries no battle HUD.
      expect(settlesAgainst(screenStandings(facts), 'combat'), name).toBe(false);
      expect(screenStandings(facts).find((s) => s.screen === 'combat')?.support, name).toBe(0);
    }
  });

  it('measures the turn-order column on the battle and not on a page', async () => {
    for (const [dir, name] of BATTLES) {
      expect(readFacts(await imageAt(dir, name)).turnOrderDetailPx, name)
        .toBeGreaterThanOrEqual(TURN_ORDER_DETAIL_MIN);
    }
    for (const name of ['blessing.jpg', 'floor-list.jpg']) {
      expect(readFacts(await imageAt(HARKEN, name)).turnOrderDetailPx, name).toBe(0);
    }
  });
});
