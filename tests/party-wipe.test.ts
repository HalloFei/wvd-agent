import { readFile } from 'node:fs/promises';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import type { ActionResult, Actuator, Frame, FrameSource, Point, RgbaImage } from '../src/contracts.ts';
import { PartyWipePerceiver, isPartyWipe, partyWipeFacts } from '../src/perception/party-wipe.ts';
import { RISE_AGAIN_AT, riseAgainFull } from '../src/actions/revive-full.ts';

const WIPE = new URL('../testdata/revive-full/2026-12-01-sweep/', import.meta.url);
const REVIVE_QTE = new URL('../testdata/screens/2026-11-05-party-revive/', import.meta.url);
const MC_DEATH = new URL('../testdata/revive-full/2026-12-02-main-character-death/', import.meta.url);

async function imageAt(dir: URL, name: string): Promise<RgbaImage> {
  const decoded = jpeg.decode(await readFile(new URL(name, dir)), { useTArray: true });
  return { data: decoded.data, width: decoded.width, height: decoded.height };
}

function frameOf(image: RgbaImage, atMs: number): Frame {
  return { atMs, width: image.width, height: image.height, toRgba: async () => image };
}

/** The same frame with the counter band painted over in the field's own red: the unrecorded 0-charge state. */
function withoutCharges(image: RgbaImage): RgbaImage {
  const copy: RgbaImage = { data: new Uint8Array(image.data), width: image.width, height: image.height };
  const y0 = Math.floor(image.height * 0.02);
  const y1 = Math.ceil(image.height * 0.11);
  const x0 = Math.floor(image.width * 0.38);
  const x1 = Math.ceil(image.width * 0.62);
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const offset = (y * image.width + x) * 4;
      copy.data[offset] = 88;
      copy.data[offset + 1] = 11;
      copy.data[offset + 2] = 1;
      copy.data[offset + 3] = 255;
    }
  }
  return copy;
}

/** A plain grey frame: nothing the wipe's rules can fire on. */
function grey(width = 960, height = 540): RgbaImage {
  const data = new Uint8Array(width * height * 4).fill(60);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { data, width, height };
}

/** A source that walks a scripted tape and then keeps returning its last image. */
function tape(images: RgbaImage[]): FrameSource {
  let index = 0;
  return {
    async capture(): Promise<Frame> {
      const image = images[Math.min(index, images.length - 1)]!;
      const atMs = index * 250;
      index += 1;
      return frameOf(image, atMs);
    },
  };
}

function tapRecorder(answer: (at: Point) => ActionResult = (): ActionResult => ({ ok: true })) {
  const taps: Point[] = [];
  const actuator: Actuator = {
    async tap(at: Point): Promise<ActionResult> { taps.push(at); return answer(at); },
    async doubleTap(): Promise<ActionResult> { return { ok: true }; },
    async holdKey(): Promise<ActionResult> { return { ok: true }; },
    async drag(): Promise<ActionResult> { return { ok: true }; },
  };
  return { taps, actuator };
}

describe('the party wipe (再起之火, the full revival)', () => {
  it('is named by its red field and its 再起 row, and reads three charges', async () => {
    const image = await imageAt(WIPE, 'frame-01.jpg');
    const facts = partyWipeFacts(image);
    expect(facts.red).toBeGreaterThanOrEqual(0.55);
    expect(facts.acceptRow).toBeGreaterThanOrEqual(0.02);
    expect(facts.charges).toBe(3);
    expect(isPartyWipe(facts)).toBe(true);
    const observation = await new PartyWipePerceiver().observe(frameOf(image, 0));
    expect(observation.screen).toBe('party-wipe');
  });

  it('reads zero charges when the flames are gone, and still names the screen', async () => {
    const image = withoutCharges(await imageAt(WIPE, 'frame-01.jpg'));
    const facts = partyWipeFacts(image);
    expect(facts.charges).toBe(0);
    expect(isPartyWipe(facts)).toBe(true);
  });

  it('does not fire on the main character\'s death scene', async () => {
    // The 01:49 stop on 2026-12-02: a red field with "<name>死亡" in white was named a party wipe and,
    // reading 0 charges, powered the machine down. Its 再起-band outline is 0.65 % — more than a real
    // 再起 row — so the outline cannot be a witness; only the 接受死亡 row can.
    const image = await imageAt(MC_DEATH, 'frame.jpg');
    const facts = partyWipeFacts(image);
    expect(facts.red).toBeGreaterThanOrEqual(0.55);
    expect(facts.acceptRow).toBe(0);
    expect(isPartyWipe(facts)).toBe(false);
    const observation = await new PartyWipePerceiver().observe(frameOf(image, 0));
    expect(observation.screen).toBe('unknown');
  });

  it('does not fire on the single-member revive QTE', async () => {
    const image = await imageAt(REVIVE_QTE, 'revive-qte-1280.jpg');
    expect(isPartyWipe(partyWipeFacts(image))).toBe(false);
    const observation = await new PartyWipePerceiver().observe(frameOf(image, 0));
    expect(observation.screen).toBe('unknown');
  });
});

describe('the full revival action', () => {
  it('presses 再起 once when a charge is left, and reports the rise', async () => {
    const wipe = await imageAt(WIPE, 'frame-01.jpg');
    const { taps, actuator } = tapRecorder();
    const result = await riseAgainFull({ source: tape([wipe, grey()]), actuator, budgetMs: 2_000 });
    expect(result.reason).toBe('rose');
    expect(result.ok).toBe(true);
    expect(result.charges).toBe(3);
    expect(taps).toEqual([RISE_AGAIN_AT]);
  });

  it('presses nothing when the counter is empty', async () => {
    const empty = withoutCharges(await imageAt(WIPE, 'frame-01.jpg'));
    const { taps, actuator } = tapRecorder();
    const result = await riseAgainFull({ source: tape([empty]), actuator, budgetMs: 2_000 });
    expect(result.reason).toBe('exhausted');
    expect(result.charges).toBe(0);
    expect(taps).toHaveLength(0);
  });

  it('reports a refused press and sends no second tap', async () => {
    const wipe = await imageAt(WIPE, 'frame-01.jpg');
    const { taps, actuator } = tapRecorder((): ActionResult => ({ ok: false, reason: 'unavailable' }));
    const result = await riseAgainFull({ source: tape([wipe, wipe]), actuator, budgetMs: 2_000 });
    expect(result.reason).toBe('press-refused');
    expect(taps).toHaveLength(1);
  });
});
