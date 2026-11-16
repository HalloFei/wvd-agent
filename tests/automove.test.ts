import { readFile } from 'node:fs/promises';
import jpeg from 'jpeg-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionResult, Actuator, Frame, Point, RgbaImage } from '../src/contracts.ts';
import { SCAN, automoveToChest, automoveToExit, automoveToScreen, openMap } from '../src/actions/automove.ts';
import { findAutoMoveElement } from '../src/perception/automove.ts';

/** One `holdKey` call, as the fake actuator saw it. */
interface Press { readonly scan: number; readonly holdMs: number }

/** Everything the chain did, in the order it did it: a key press or a tap. */
type Call =
  | { readonly kind: 'key'; readonly scan: number; readonly holdMs: number }
  | { readonly kind: 'tap'; readonly at: Point };

/** A press held shorter than this is dropped by the game at 30 fps (contracts §4). */
const PRESS_MS = 60;

/**
 * The `自动移动` banner's measured rise above the clicked tile: 79–84 px across the instances the
 * operator recorded on 2026-10-24. The test pins the tap point, not the constant, so a re-measured
 * offset has to be re-pinned here. Only the blind path (a caller with no frame source) uses it.
 */
const POPUP_RISE = 81;

/**
 * An actuator that records every `holdKey` and `tap` and answers from `results` in order,
 * defaulting to `{ ok: true }`. A `doubleTap` would mean the chain had changed gesture, so it
 * fails loudly instead of quietly answering.
 */
function fakeActuator(...results: ActionResult[]): Actuator & { readonly presses: Press[]; readonly taps: Point[]; readonly calls: Call[] } {
  const presses: Press[] = [];
  const taps: Point[] = [];
  const calls: Call[] = [];
  const next = (): ActionResult => results.shift() ?? { ok: true };
  return {
    presses,
    taps,
    calls,
    holdKey: async (scan, holdMs) => {
      presses.push({ scan, holdMs });
      calls.push({ kind: 'key', scan, holdMs });
      return next();
    },
    tap: async (at) => {
      taps.push(at);
      calls.push({ kind: 'tap', at });
      return next();
    },
    doubleTap: () => {
      throw new Error('the automove chain must tap, not double-tap');
    },
    drag: () => {
      throw new Error('the automove chain must not drag');
    },
  };
}

/**
 * A frame with no room for the element: the standing look (2026-11-17) finds nothing to click, the
 * look after a click finds nothing raised, and the confirm's proof sees a map that is closing — never
 * the pill still drawn.
 */
const NO_ELEMENT_FRAME: Frame = {
  atMs: 0,
  width: 200,
  height: 200,
  toRgba: async (): Promise<RgbaImage> => ({ data: new Uint8Array(200 * 200 * 4).fill(255), width: 200, height: 200 }),
};

/**
 * A frame source the walk looks through, one look per call. The walk looks three times: before the
 * click (is an element already standing?), after it (what did the click raise?), and after the confirm
 * (was that tap taken?). The last frame repeats, so a test that stages one frame says "this is all the
 * walk will ever see".
 */
function frames(...queued: Frame[]): () => Promise<Frame> {
  let index = 0;
  return async () => queued[Math.min(index++, queued.length - 1)]!;
}

/** A frame from a committed live capture: the map and whatever the game drew on it. */
async function liveFrame(path: string): Promise<Frame> {
  const bytes = await readFile(new URL(path, import.meta.url));
  const decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
  const image = { data: new Uint8Array(decoded.data), width: decoded.width, height: decoded.height };
  return { atMs: 1_000, width: decoded.width, height: decoded.height, toRgba: async () => image };
}

/** A foreground refusal, the failure the chain must never swallow. */
const REJECTED: ActionResult = { ok: false, reason: 'rejected', detail: 'not-foreground' };

/**
 * The chest the route picked: its glyph's **screen pixel** on the frame the decision was read from.
 * That pixel is the decision's whole decree — no cell travels with it (operator rule 2026-11-15).
 */
const CHEST: Point = { x: 780, y: 648 };

/** The pixel the aim re-identifies that chest at on a frame captured at tap time — the canvas scrolled. */
const TILE: Point = { x: 1_000, y: 400 };

/**
 * An aim that answers with one point and cannot look for the popup: the caller has no frame source,
 * so the walk keeps the measured rise (the module's documented blind path).
 */
const aimAt = (point: Point | null) =>
  ({ locate: async (_near: Point): Promise<Point | null> => point });

afterEach(() => {
  vi.useRealTimers();
});

describe('the automove command chain (navigation §3d)', () => {
  it('names the keys the dungeon-map legend prints', () => {
    expect(SCAN).toEqual({
      destination: 0x22, // G — 移动至目的地
      mark: 0x10,        // Q — 移动至标记
      // Shift — 移动至出口. The operator changed the game's key setting on 2026-11-14: the legend now
      // prints Shift (it printed Shift+F earlier that evening and plain F before it).
      exit: 0x2a,
      chest: 0x12,       // E — 移动至宝箱 (measured live 2026-11-09)
      chestLegacy: 0x26, // L — the old mobility-era 移动至宝箱 (inert on this build)
      pointer: 0x13,     // R — 切换指针模式
    });
  });

  it('opens the map with a single G — the second press would be a walk order', async () => {
    // Measured live 2026-11-08: one G from the walking view opens the map in 8 of 8 trials. On the
    // open map G is 移動至目的地, so the old pair ordered a walk and the destination marker replaced
    // the party's chevron, which the map reader needs (the run of 12:12 stopped on it at exit step 2).
    const actuator = fakeActuator();
    await expect(openMap(actuator)).resolves.toEqual({ ok: true });
    expect(actuator.presses).toEqual([{ scan: SCAN.destination, holdMs: PRESS_MS }]);
  });

  it('returns a rejected press unchanged instead of retrying it', async () => {
    const actuator = fakeActuator(REJECTED);
    await expect(openMap(actuator)).resolves.toBe(REJECTED);
    expect(actuator.presses).toEqual([{ scan: SCAN.destination, holdMs: PRESS_MS }]);
  });

  it('clicks the glyph the aim re-finds, then the label that click raised', async () => {
    // The operator's ladder (2026-11-17), steps 1 and 2: the click on the glyph comes first, in
    // whatever mode the map is in, and the 自動移動 element it raises is the second, confirming tap.
    vi.useFakeTimers();
    const frame = await liveFrame('../testdata/nav-2026-11-02-automove/element-over-neighbour-cell.jpg');
    const actuator = fakeActuator();
    // The pixel the aim re-identifies the glyph at, on the live frame: the pill is drawn over it.
    const tile = { x: 1_248, y: 766 };
    const walking = automoveToScreen(actuator, CHEST, PRESS_MS, {
      locate: async () => tile,
      capture: frames(NO_ELEMENT_FRAME, frame, NO_ELEMENT_FRAME),
    });

    await vi.advanceTimersByTimeAsync(5_000);
    await expect(walking).resolves.toEqual({ ok: true });
    // No R: the click worked, so nothing needed toggling.
    expect(actuator.presses).toEqual([]);
    expect(actuator.calls).toEqual([
      { kind: 'tap', at: tile },
      { kind: 'tap', at: { x: 1_212, y: 690 } },
    ]);
  });

  it('clicks the label that is already standing before it aims at anything', async () => {
    // The label a previous click raised and nobody took **is** the walk: it sits over the cell it
    // selected, and clicking it is the only gesture that walks there without computing where the cell
    // is. Aiming first would click the glyph under the label — the cell it covers — and raise nothing.
    vi.useFakeTimers();
    const frame = await liveFrame('../testdata/nav-2026-11-02-automove/element-over-neighbour-cell.jpg');
    const actuator = fakeActuator();
    const asked: Point[] = [];
    // The decision's pixel is the cell the standing label sits over — the same door, one cycle later.
    const cell = { x: 1_248, y: 766 };
    const walking = automoveToScreen(actuator, cell, PRESS_MS, {
      locate: async (near) => {
        asked.push(near);
        return TILE;
      },
      capture: frames(frame, NO_ELEMENT_FRAME),
    });

    await vi.advanceTimersByTimeAsync(5_000);
    await expect(walking).resolves.toEqual({ ok: true });
    // The aim was never asked: a standing label needs no glyph re-identified.
    expect(asked).toEqual([]);
    expect(actuator.calls).toEqual([{ kind: 'tap', at: { x: 1_212, y: 690 } }]);
  });

  it('returns a rejected pointer toggle unchanged, after the click raised no label', async () => {
    // The ladder's step 3 is the only place R is pressed: after a click that raised nothing.
    vi.useFakeTimers();
    const actuator = fakeActuator({ ok: true }, REJECTED);
    const walking = automoveToScreen(actuator, CHEST, PRESS_MS, {
      locate: async () => TILE,
      capture: frames(NO_ELEMENT_FRAME),
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(walking).resolves.toBe(REJECTED);
    expect(actuator.calls).toEqual([
      { kind: 'tap', at: TILE },
      { kind: 'key', scan: SCAN.pointer, holdMs: PRESS_MS },
    ]);
  });

  it('returns a rejected chest tap unchanged and never taps the popup', async () => {
    vi.useFakeTimers();
    const actuator = fakeActuator(REJECTED);
    const walking = automoveToScreen(actuator, CHEST, PRESS_MS, aimAt(TILE));
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(walking).resolves.toBe(REJECTED);
    // One tap only: the popup is not drawn, and a second blind tap would be a different gesture.
    expect(actuator.taps).toEqual([TILE]);
  });

  it('returns a rejected popup tap unchanged', async () => {
    vi.useFakeTimers();
    const actuator = fakeActuator({ ok: true }, REJECTED);
    const walking = automoveToScreen(actuator, CHEST, PRESS_MS, aimAt(TILE));
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(walking).resolves.toBe(REJECTED);
    expect(actuator.taps).toHaveLength(2);
  });

  it('walks to the exit with exactly one F', async () => {
    const actuator = fakeActuator();
    await expect(automoveToExit(actuator)).resolves.toEqual({ ok: true });
    expect(actuator.presses).toEqual([{ scan: SCAN.exit, holdMs: PRESS_MS }]);
  });

  it('asks the game for a chest with exactly one E', async () => {
    // 移动至宝箱 is **E** on the current legend (measured live 2026-11-09: one press closed the map and
    // the screen came up chest-prompt on the FFXI farm floor); L (0x26) is the old mobile-era code.
    const actuator = fakeActuator();
    await expect(automoveToChest(actuator)).resolves.toEqual({ ok: true });
    expect(actuator.presses).toEqual([{ scan: SCAN.chest, holdMs: PRESS_MS }]);
    expect(SCAN.chest).toBe(0x12);
    expect(SCAN.chestLegacy).toBe(0x26);
  });

  it('presses for the configured hold when one is handed in, on every command', async () => {
    // `worlds.wvd.pressHoldMs` is the operator's value (contracts §8.2). The module used to
    // hardcode 60 ms and silently ignore it (Important 2); a tuned hold must reach the actuator.
    vi.useFakeTimers();
    const configured = 90;
    const actuator = fakeActuator();

    const opening = openMap(actuator, configured);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(opening).resolves.toEqual({ ok: true });
    await automoveToExit(actuator, configured);
    // A walk whose click raised nothing is the one that presses R, so it carries the configured hold.
    const tileWalk = automoveToScreen(actuator, CHEST, configured, {
      locate: async () => TILE,
      capture: frames(NO_ELEMENT_FRAME),
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(tileWalk).resolves.toMatchObject({ ok: false, reason: 'timeout' });

    expect(actuator.presses).toEqual([
      { scan: SCAN.destination, holdMs: configured },
      { scan: SCAN.exit, holdMs: configured },
      { scan: SCAN.pointer, holdMs: configured },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// The 自動移動 element: the walk looks at it instead of assuming where it is (2026-11-02)
// ---------------------------------------------------------------------------------------------

describe('the 自動移動 element', () => {
  it('taps the pill where the game drew it, not 81 px above the cell', async () => {
    // Live 2026-11-02, the cell north of the party: a tap at (1248,766) raised the pill, whose glyph
    // sits 36 px left of and 78 px above the tap. The old fixed rise would have tapped (1248,685).
    const frame = await liveFrame('../testdata/nav-2026-11-02-automove/element-over-neighbour-cell.jpg');
    const actuator = fakeActuator();
    const tile = { x: 1_248, y: 766 };
    vi.useFakeTimers();

    const walking = automoveToScreen(actuator, CHEST, PRESS_MS, {
      locate: async () => tile,
      // The standing look sees no label, the click raises one, and the confirm's proof sees the map
      // closing — the pill was taken.
      capture: frames(NO_ELEMENT_FRAME, frame, NO_ELEMENT_FRAME),
    });
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(walking).resolves.toEqual({ ok: true });
    expect(actuator.taps).toEqual([tile, { x: 1_212, y: 690 }]);
  });

  it('taps a pill that survives the click once more, then dismisses it with Esc', async () => {
    // The 2026-11-16 3-cycle run: the confirm tap did not take, the pill stayed up, and the game's
    // pointer parked on the tapped cell — between them they covered the 楼梯-門, which then went
    // unreadable for twenty reads and stopped the climb. The walk now proves its own click: still
    // drawn a beat later means not taken, so it is tapped again; a second refusal is dismissed so the
    // map is left readable instead of carrying a standing selection.
    const frame = await liveFrame('../testdata/nav-2026-11-02-automove/element-over-neighbour-cell.jpg');
    const actuator = fakeActuator();
    const tile = { x: 1_248, y: 766 };
    vi.useFakeTimers();

    const walking = automoveToScreen(actuator, CHEST, PRESS_MS, {
      locate: async () => tile,
      // Nothing standing, the click raises it, and it is still drawn after both taps.
      capture: frames(NO_ELEMENT_FRAME, frame, frame, frame),
    });
    await vi.advanceTimersByTimeAsync(10_000);

    const pill = { x: 1_212, y: 690 };
    await expect(walking).resolves.toMatchObject({ ok: false, reason: 'timeout' });
    expect(actuator.taps).toEqual([tile, pill, pill]);
    // Esc last: the selection is dismissed, so the glyph under it can be read again.
    expect(actuator.presses.at(-1)).toEqual({ scan: 0x01, holdMs: PRESS_MS });
  });

  it('finds the pill the game clamped below a cell at the top edge', async () => {
    // Live 2026-11-03 21:45: the World walked to the 楼梯-门 at the top of the map, the tap raised the
    // 自動移動 pill **below** the cell instead of above it, the finder's measured band only reached
    // 40 px down, and the walk gave up with "no 自動移動 element" while the prompt was on the screen.
    // The frame is the World's own escalation snapshot of that moment, upscaled to the client size.
    const frame = await liveFrame('../testdata/nav-2026-11-03-stairdoor-pill/pill-below-cell.jpg');
    const actuator = fakeActuator();
    const tile = { x: 960, y: 158 };
    vi.useFakeTimers();

    const walking = automoveToScreen(actuator, CHEST, PRESS_MS, {
      locate: async () => tile,
      capture: frames(NO_ELEMENT_FRAME, frame, NO_ELEMENT_FRAME),
    });
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(walking).resolves.toEqual({ ok: true });
    // The pill's glyph is 78 px *below* the tap here; the old raise-only band could not reach it.
    expect(actuator.taps).toHaveLength(2);
    expect(actuator.taps[1]).toEqual({ x: 924, y: 236 });
  });

  it('finds the pill a crowded band hides, by searching the band in tiles', async () => {
    // Measured 2026-11-17 05:54 on this frame (第三区-城内2F, the 楼梯-门 at the map's top edge): the
    // whole 280×180 band scores at most **0.43** for the pill, while a 120×120 tile of the same pixels
    // scores **0.89** — the matcher keeps four coarse candidates per scale, and a wide window hands it
    // more distractors than a 24-px glyph can outscore. The walk looked eight times, called it "no
    // 自動移動 element" with the label plainly on the screen, and left the pointer parked on the door.
    const frame = await liveFrame('../testdata/nav-2026-11-17-stairdoor-pill/pill-below-door.jpg');
    const near = { x: 140, y: 45 };                    // the door glyph's pixel in this crop
    const element = findAutoMoveElement(await frame.toRgba(), near);
    expect(element).not.toBeNull();
    expect(element!.score).toBeGreaterThanOrEqual(0.85);
    // The pill's glyph is drawn ~90 px below the door cell here, not the usual 78 px above it.
    expect(Math.abs(element!.at.x - 104)).toBeLessThanOrEqual(4);
    expect(Math.abs(element!.at.y - 135)).toBeLessThanOrEqual(4);
  });

  it('refuses a cell whose tap raised no element: one pointer toggle and the same click again', async () => {
    // The same map with no pill: the chest cell at (924,154) is 18 rows up, the game has no path.
    const frame = await liveFrame('../testdata/nav-2026-11-02-4f-top-edge/map-player-20-5.jpg');
    const actuator = fakeActuator();
    const tile = { x: 1_248, y: 766 };
    vi.useFakeTimers();

    const walking = automoveToScreen(actuator, CHEST, PRESS_MS, {
      locate: async () => tile,
      capture: frames(frame),
    });
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(walking).resolves.toMatchObject({ ok: false, reason: 'timeout' });
    // Operator ladder 2026-11-17: the click goes first, and a click that raised no label gets **one**
    // pointer toggle and the same click again. Two clicks, one toggle, and still no label means the
    // cell has no path — and the rise is never tapped blind when the caller can look.
    expect(actuator.taps).toEqual([tile, tile]);
    expect(actuator.presses).toEqual([{ scan: SCAN.pointer, holdMs: PRESS_MS }]);
  });
});

// ---------------------------------------------------------------------------------------------
// The aim is read at tap time, and a walk nobody aimed is not a refused walk (2026-11-06)
// ---------------------------------------------------------------------------------------------

describe('aiming the walk', () => {
  it('refuses without a map reader instead of tapping a point it invented', async () => {
    const actuator = fakeActuator();
    const result = await automoveToScreen(actuator, CHEST);
    expect(result).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(actuator.calls).toEqual([]);
  });

  it('taps nothing when the map could not be read, and says so instead of "no path"', async () => {
    // Live 2026-11-06 02:05: a stale read aimed every tap three cells off, the game raised nothing,
    // and two reachable chests went on the unreachable list. An unaimed walk carries no evidence.
    const actuator = fakeActuator();
    const result = await automoveToScreen(actuator, CHEST, PRESS_MS, {
      locate: async () => null,
      capture: async () => { throw new Error('capture timeout: stale-frame'); },
    });
    expect(result).toMatchObject({ ok: false, reason: 'unavailable' });
    expect((result as { detail?: string }).detail).toContain('not aimed');
    expect(actuator.taps).toEqual([]);
    // No toggle either: nothing was clicked, so nothing can be said about the mode.
    expect(actuator.presses).toEqual([]);
  });

  it('never presses R before the first click', async () => {
    // Pointer mode is a toggle the map remembers, and the World no longer keeps a belief about it: a
    // walk that opened with R turned the mode **off** every second time (the 99-cycle run measured 57
    // walks that worked against 22 that raised nothing). The click is the observable.
    vi.useFakeTimers();
    const frame = await liveFrame('../testdata/nav-2026-11-02-automove/element-over-neighbour-cell.jpg');
    const actuator = fakeActuator();
    const walking = automoveToScreen(actuator, CHEST, PRESS_MS, {
      locate: async () => ({ x: 1_248, y: 766 }),
      capture: frames(NO_ELEMENT_FRAME, frame, NO_ELEMENT_FRAME),
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(walking).resolves.toEqual({ ok: true });
    expect(actuator.presses).toEqual([]);
  });

  it('aims exactly once, at the chest the decision named: the point it re-finds is the point it taps', async () => {
    let looks = 0;
    const asked: Point[] = [];
    const actuator = fakeActuator();
    const result = await automoveToScreen(actuator, CHEST, PRESS_MS, {
      locate: async (near) => {
        looks += 1;
        asked.push(near);
        return TILE;
      },
      capture: async () => { throw new Error('capture timeout: stale-frame'); },
    });
    expect(looks).toBe(1);
    // The decision's pixel is the identity the aim re-finds — it is never tapped itself.
    expect(asked).toEqual([CHEST]);
    expect(actuator.taps).toEqual([TILE]);
    expect(result).toMatchObject({ ok: false, reason: 'unavailable' });
  });

  it('never calls a chest unreachable when no frame arrived to look for the element', async () => {
    // The engine's stale-frame bursts must not become a "no path" verdict: nothing was looked at.
    const tile = { x: 1_000, y: 400 };
    const actuator = fakeActuator();
    const result = await automoveToScreen(actuator, CHEST, PRESS_MS, {
      locate: async () => tile,
      capture: async () => { throw new Error('capture timeout: stale-frame'); },
    });
    expect(result).toMatchObject({ ok: false, reason: 'unavailable' });
    expect((result as { detail?: string }).detail).toContain('could not be read');
    // The chest is tapped once; no rise is tapped blind, and no toggle is pressed.
    expect(actuator.taps).toEqual([tile]);
    expect(actuator.presses).toEqual([]);
  });
});
