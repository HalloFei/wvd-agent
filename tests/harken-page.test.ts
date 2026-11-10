import { readFile } from 'node:fs/promises';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import type { Frame, RgbaImage } from '../src/contracts.ts';
import { AUTO_BUTTON, SPEED_BUTTON, WINDOW_RADIUS } from '../src/perception/facts.ts';
import {
  classifyHarkenWords,
  HarkenPagePerceiver,
  readHarkenPage,
  rowsOfLines,
} from '../src/perception/harken-page.ts';

/**
 * The harken's pages by their **words** (operator rule 2026-11-11: the words are the solo decider; luma
 * and layout are supporting evidence). The two live views' strips do not read (归还 0.73 on the floor
 * list, 什么也不做 0.11), while the OCR reads both views' rows exactly:
 *
 *   blessing: 魔力加护, 玛纳加护, 土攻加护, 什么也不做
 *   floors:   第一区-城外-, 第二区-城内1F-, 第四区-城内2F深处-, 归还, 获得加护, 什么也不做
 */
describe('the harken page, by its words', () => {
  it('names the floor list from 归还 + 什么也不做', () => {
    expect(classifyHarkenWords(['第一区-城外-', '第二区-城内1F-', '第四区-城内2F深处-', '归还', '获得加护', '什么也不做']))
      .toBe('harken-menu');
  });

  it('names the blessing choice from its 加护 rows + 什么也不做, whatever the choices are', () => {
    // The choices change daily: the rule is the shape (a 加护 ending, no 归还), never the words.
    expect(classifyHarkenWords(['魔力加护', '玛纳加护', '土攻加护', '什么也不做'])).toBe('blessing-choice');
    expect(classifyHarkenWords(['炎击加护', '铁壁加护', '什么也不做'])).toBe('blessing-choice');
    // OCR sometimes spaces the glyphs; the rule reads the words, not the whitespace.
    expect(classifyHarkenWords(['魔 力 加 护', '什 么 也 不 做'])).toBe('blessing-choice');
  });

  it('is not a page on any other words', () => {
    expect(classifyHarkenWords(['攻击', '技能', '咒文', '防御', '道具', '逃跑'])).toBeNull();
    expect(classifyHarkenWords(['什么也不做'])).toBeNull();
    expect(classifyHarkenWords([])).toBeNull();
  });

  it('keeps each word position as the tap point', () => {
    const rows = rowsOfLines([
      { text: '魔力加护', at: { x: 800, y: 650 }, width: 84, height: 24 },
      { text: '什么也不做', at: { x: 790, y: 900 }, width: 102, height: 23 },
    ]);
    expect(rows).toEqual([
      { at: { x: 842, y: 662 }, label: '魔力加护' },
      { at: { x: 841, y: 912 }, label: '什么也不做' },
    ]);
  });

  it('reads the page in its band, through the injected reader', async () => {
    const image: RgbaImage = { data: new Uint8Array(1920 * 1080 * 4), width: 1920, height: 1080 };
    const regions: { x: number; y: number; width: number; height: number }[] = [];
    const page = await readHarkenPage(image, null, async (_image, region) => {
      regions.push(region);
      return [
        { text: '魔力加护', at: { x: 900, y: 655 }, width: 84, height: 24 },
        { text: '什么也不做', at: { x: 890, y: 910 }, width: 102, height: 23 },
      ];
    });

    expect(page?.kind).toBe('blessing-choice');
    expect(page?.rows[0]).toEqual({ at: { x: 942, y: 667 }, label: '魔力加护' });
    // The band contains both views' rows and nothing else: x 0.24-0.76, y 0.39-0.92.
    expect(regions[0]).toEqual({ x: 461, y: 421, width: 998, height: 572 });
  });

  it('refuses the page when the words do not name one', async () => {
    const image: RgbaImage = { data: new Uint8Array(1920 * 1080 * 4), width: 1920, height: 1080 };
    const page = await readHarkenPage(image, null, async () => [
      { text: '攻击', at: { x: 900, y: 700 }, width: 60, height: 24 },
    ]);
    expect(page).toBeNull();
  });
});

/**
 * The live failure this closes (2026-11-11 00:21:11): the exit's F walk arrived at the blessing page
 * and the obelisk glow lit both battle-button windows, so the combat reader claimed the frame at
 * confidence 1.0 - and this reader deferred to it ("a frame another screen already stands on is that
 * screen's"). With the battle's turn-order anchor the claim is gone and the page is read.
 */
describe('the page on the frame that used to be combat', () => {
  const FIXTURE = new URL('../testdata/screens/2026-11-11-harken-blessing/blessing.jpg', import.meta.url);

  async function pastedPage(): Promise<Frame> {
    const decoded = jpeg.decode(await readFile(FIXTURE), { useTArray: true });
    const data = Uint8Array.from(decoded.data);
    for (const centre of [SPEED_BUTTON, AUTO_BUTTON]) {
      for (let y = centre.y - WINDOW_RADIUS; y <= centre.y + WINDOW_RADIUS; y += 1) {
        for (let x = centre.x - WINDOW_RADIUS; x <= centre.x + WINDOW_RADIUS; x += 1) {
          const offset = (y * decoded.width + x) * 4;
          data[offset] = 250;
          data[offset + 1] = 250;
          data[offset + 2] = 250;
          data[offset + 3] = 255;
        }
      }
    }
    const image: RgbaImage = { data, width: decoded.width, height: decoded.height };
    return { atMs: 0, width: decoded.width, height: decoded.height, toRgba: async () => image };
  }

  it('names the blessing page, not combat, when the glow lights both button windows', async () => {
    const perceiver = new HarkenPagePerceiver({
      runner: { python: 'fake', script: 'fake' },
      read: async () => [
        { text: '魔力加护', at: { x: 900, y: 655 }, width: 84, height: 24 },
        { text: '什么也不做', at: { x: 890, y: 910 }, width: 102, height: 23 },
      ],
    });
    const observation = await perceiver.observe(await pastedPage());
    expect(observation.screen).toBe('blessing-choice');
    if (observation.screen === 'blessing-choice') {
      expect(observation.confidence).toBeGreaterThanOrEqual(0.9);
      expect(observation.rows[0]?.label).toBe('魔力加护');
    }
  });
});
