/**
 * The commands that move the party (plan Task 5, navigation §3d).
 *
 * The chain is the one the live game answers:
 *
 * - from the 3D view, `G` opens the menu and a second `G` opens the dungeon map;
 * - on the map, the exit key (`Shift`; it was `F` before the operator's 2026-11-14 key change) is a
 *   command and the game does the walking;
 * - on the map, a **chest** is walked to in pointer mode: `R` (切换指针模式), a click on the chest
 *   glyph's own pixel, and a click on the 自动移动 element that click raises. The map is captured, the
 *   chests template-matched, and the chosen glyph clicked where it is drawn (operator rule 2026-11-15):
 *   no cell or grid coordinate is part of the gesture.
 *
 * `E` (移动至宝箱) is the game's own chest walk, and it **does** answer on the FFXI farm floor:
 * measured live 2026-11-09 (the legend prints E there; one press closed the map and the screen came
 * up `chest-prompt`). It is not the farm's first choice — the route clicks the chest glyph it read,
 * because the game picks a chest of its own — but it is the **last** check before the exit: when the
 * map draws no chest, `automoveToChest` asks the game whether one is reachable at all
 * (`policy/chest-probe.ts`). `L` (0x26) was the mobile-era code and is inert on this build.
 *
 * The 自动移动 element the click raises is **detected** (`perception/automove.ts`, measured
 * 2026-11-02) and tapped where the game drew it; the measured 79–84 px rise is only the fallback for a
 * caller with no frame source. A chest the game cannot walk to raises no element at all — the walk
 * is refused in so many words and the World skips that chest, instead of tapping the map blind.
 *
 * **How long the element may take.** A tile click is answered by the game's own animation, not by the
 * click: the element is drawn on a later frame, and on a map that has just opened the whole panel is
 * still settling. The operator's rule (2026-11-03) is to click first and then *wait several frames*
 * before deciding nothing was raised — the 2026-11-03 live run had two chests refused with the old
 * 450 ms window, both clicks on a map that had opened a second earlier.
 *
 * `Actuator` (contracts §4) is the only tie to the machine. Every function returns the actuator's
 * `ActionResult` unchanged: a `rejected` press (the game is not foreground) stops the chain and is
 * handed back as the answer, never retried and never thrown.
 */
import type { ActionResult, Actuator, Frame, Point } from '../contracts.ts';
import { findAutoMoveElement } from '../perception/automove.ts';

/** The scan codes the dungeon map's legend prints (navigation §3d), as Windows set-1 codes. */
export const SCAN = {
  destination: 0x22, // G — 移动至目的地; from the 3D view this same key is the menu, then the map
  mark: 0x10,        // Q — 移动至标记 (part of the legend; no command here uses it)
  // Shift — 移动至出口. The game's key setting was changed by the operator on 2026-11-14 and the
  // live map legend now reads 移動至出口 **Shift** (measured 2026-11-14 18:0x; the old plain F is
  // inert on this map). If the binding moves again, this is the one line, and a failed exit still
  // falls back to walking to the 楼梯-门 icon.
  exit: 0x2a,
  chest: 0x12,       // E — 移动至宝箱 (the current legend; measured live 2026-11-09)
  chestLegacy: 0x26, // L — the old legend's 移动至宝箱 (inert on this build; a task may still name it)
  pointer: 0x13,     // R — 切换指针模式
} as const;

/**
 * A press is held at least 60 ms (contracts §4): a 0 ms press is dropped at 30 fps. This is only the
 * fallback for a caller that hands no configured hold — `worlds.wvd.pressHoldMs` (§8.2) is the real
 * value, and the composition root passes it in, so a tuned press is not silently ignored.
 */
const DEFAULT_HOLD_MS = 60;

/**
 * The pause after `R` before the tile is clicked, and the pause after that click before the popup is.
 * Both are the same three frames as the menu's: a mode toggle and a click's hit test are drawn on a
 * frame boundary like the menu is. **Neither is measured** — a frame trace of one pointer-mode walk
 * would replace them.
 */
const POINTER_SETTLE_MS = 100;
const POPUP_SETTLE_MS = 100;

/**
 * How far above the clicked tile the 自动移动 element was drawn, in device pixels: 79-84 measured on
 * 2026-10-24 on mid-panel tiles. It is only the fallback for a caller that cannot look now: the
 * command finds the element itself (perception/automove.ts, measured 2026-11-02).
 */
const POPUP_RISE_PX = 81;

/**
 * How long the game may take to answer a confirm tap before the element is called "still up". The walk
 * itself closes the map when it starts, so a fifth of a second after the click the pill is either gone
 * or the click did not land; 600 ms is generous against the measured 3–5 s walk and short against a
 * stall.
 */
const ELEMENT_TAKEN_MS = 600;

/** `Esc`: the map's own 返回, and what dismisses a standing 自動移動 selection. */
const ESC_SCAN = 0x01;

/**
 * How the walk finds its target: **re-identified at the moment of the tap**, never re-used as a
 * pixel from the frame that decided it.
 *
 * The decision carries the chest glyph's pixel on the frame it was read from (operator rule
 * 2026-11-15) — an identity handle, not a tap point. Live 2026-11-06 02:05 (`t-mw3veimb-ppbm9u`): the
 * World converted the route's cell with `tileOnScreen` on that frame, and by the time the tap landed
 * the map's canvas had moved — the same party cell was read 112 px (3.1 cells) apart in two reads —
 * so two reachable chests were tapped three cells off, raised no element, and went on the unreachable
 * list. The cell is pose-free; the pixel is not, so the aim finds the glyph again on a frame captured
 * now.
 */
export interface AutoMoveAim {
  /**
   * Re-find the glyph nearest `near` on a frame captured now, and answer its screen point; `null` when
   * it is gone (or the map could not be read) — which is not the same answer as "the chest has no
   * path", and must never become one.
   */
  readonly locate: (near: Point) => Promise<Point | null>;
  /**
   * A frame source for the 自動移動 element. Without one the walk taps the measured rise blind: it has
   * no way to look, and that is all it has.
   */
  readonly capture?: () => Promise<Frame>;
}

/**
 * How long the walk waits for the 自動移動 element, and how often it looks. The pill is present 120 ms
 * after the tap on a settled map, but a map that has just opened draws it later — and two walks in a
 * row (2026-11-15 and 2026-11-16) gave up at the old two-look, 250 ms window and the pill appeared
 * *after* them. A pill nobody clicked is not a harmless leftover: the game's pointer stays on the cell
 * that was tapped and the pill sits above it, so between them they covered the 楼梯-門 of
 * 第三区-城内2F and stopped two runs at twenty reads. Eight looks over ~1.2 s costs a settled walk
 * nothing (the first look answers) and only a slow map pays.
 */
const POPUP_LOOK_MS = 150;
const ELEMENT_LOOKS = 8;

/** Resolve after `ms`. The only timing this module owns; it reads no clock and imports none. */
function settle(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Press one key once for `holdMs` (contracts §4's floor is the default). */
function press(actuator: Actuator, scan: number, holdMs: number): Promise<ActionResult> {
  return actuator.holdKey(scan, holdMs);
}

/**
 * Open the dungeon map from the 3D view: **one** `G`.
 *
 * The module used to press `G` twice, on the reading that `G` opens a menu and `G` again the map
 * (2026-10-24, the JPEG-capture era). Measured live 2026-11-08: from the walking view a single `G`
 * opens the map in 8 of 8 trials, every frame readable at 0.85 — and the second press is not free.
 * On the map, `G` is 移動至目的地: it orders a walk to the cursor, and the frame then carries the
 * destination marker instead of the party's chevron. Live 12:12 the exit script's pair did exactly
 * that and the map stopped reading (`no-chevron`) for the whole 8 s the step waited, which stopped
 * the run at exit step 2. An action that is already answered must not press again.
 *
 * `holdMs` is the configured press (`worlds.wvd.pressHoldMs`); omitting it falls back to the
 * contract's 60 ms floor rather than inventing a duration here.
 */
export async function openMap(
  actuator: Actuator,
  holdMs: number = DEFAULT_HOLD_MS,
): Promise<ActionResult> {
  return press(actuator, SCAN.destination, holdMs);
}

/**
 * The dungeon's minimap, top-right of the 1920×1080 client: a tap on it opens the dungeon map.
 *
 * The **fallback** for the map key (operator rule, 2026-11-14). The key is the primary — one input,
 * no coordinate, and it works wherever the game draws the 地图 hint. But a live run measured the
 * engine reporting the key delivered while the game ignored it, and the very next tap on this point
 * opened the same map (2026-11-14 16:51, the first cycle-boundary run). So a map the key did not
 * open is asked for once more through this point before the command is recorded failed.
 */
export const DUNGEON_MINIMAP_AT: Point = { x: 1_787, y: 96 };

/** Ask the minimap itself for the map: one tap, the measured fallback for a map key the game ignored. */
export async function openMapByMinimap(actuator: Actuator): Promise<ActionResult> {
  return actuator.tap(DUNGEON_MINIMAP_AT);
}

/**
 * Walk to a chest on the open dungeon map: `R` (切换指针模式), the chest glyph re-identified on a
 * frame captured **now**, then the 自动移动 element the game raises above it. The map closes and the
 * party walks; the game does the pathing, fights what it meets and never leaves the floor.
 *
 * `at` is the chest glyph's screen pixel on the frame the decision was read from — an identity handle,
 * not a tap point (operator rule 2026-11-15). Where that chest is *now* is the map's answer, not the
 * decision's, so `aim.locate` is asked for the glyph nearest `at` after the mode toggle; a pixel is
 * never re-used blind (the canvas scrolls: measured 112 px / 3.1 cells between two reads, 2026-11-06).
 * The selection then has to be *verified*: the frame after the tap says whether the game raised the
 * pill, opened a prompt or did nothing — and a frame nobody could read is never "no path".
 * A click in the default mode is ignored by the game, so the pointer toggle is not optional; it is
 * also a **toggle**, so the caller says whether it is already on (`pointerOn`) and R is not pressed
 * blindly (2026-11-07).
 */
export async function automoveToScreen(
  actuator: Actuator,
  at: Point,
  holdMs: number = DEFAULT_HOLD_MS,
  aim?: AutoMoveAim,
  pointerOn: boolean | null = null,
): Promise<ActionResult> {
  if (aim === undefined) {
    // Without a map reader there is no glyph to re-find, and a walk nobody aimed must not be read as
    // a chest the game refuses (2026-11-06). The wiring always hands one in.
    return unaimed(at, 'no map reader');
  }
  // Pointer mode is a **toggle**, not a switch: pressing R when it is already on turns it off, and the
  // click then selects nothing (live 2026-11-03 22:04). The caller tracks the state — the World
  // resets it whenever the map closes — so R is pressed only when it is known off or unknown.
  if (pointerOn !== true) {
    const pointer = await press(actuator, SCAN.pointer, holdMs);
    if (!pointer.ok) return pointer;
    await settle(POINTER_SETTLE_MS);
  }

  const located = await aim.locate(at);
  if (located === null) return unaimed(at, 'the chest glyph could not be re-identified on this frame');
  const tile = await actuator.tap(located);
  if (!tile.ok) return tile;
  if (aim.capture === undefined) {
    // A caller that cannot look keeps the measured rise: blind, but it is all it has.
    await settle(POPUP_SETTLE_MS);
    return actuator.tap({ x: located.x, y: located.y - POPUP_RISE_PX });
  }
  // The selection's own frames answer, in order: the pill, a prompt the tap opened, or nothing. There
  // is **no second R** — the old retry toggled pointer mode off behind a tap that had worked, and a
  // failed capture during its 1.2 s poll was indistinguishable from "the chest has no path" (live
  // 2026-11-07 00:10: the chest at 11,4 was skipped while the JPEG worker was dying).
  const found = await waitForElement(aim, located);
  if (found.kind === 'unreadable') return unreadableAfterTap();
  if (found.element !== null) return confirmElement(actuator, aim, located, found.element, holdMs);
  // Nothing was drawn within the wait — but the game may still draw one a beat later, and an element
  // nobody clicked is what covers the glyph under it (2026-11-15, 2026-11-16: the 楼梯-門 of
  // 第三区-城内2F went unreadable and stopped two runs). `Esc` dismisses whatever selection stands,
  // so the map this walk leaves behind is one that can be read again.
  // The click raised no label: toggle the pointer and click the same place again (operator rule
  // 2026-11-17: click the door, if no label press R to switch mode and press again). The first click
  // can land while the map is not in the mode that selects a cell, and R is what changes that; the
  // click itself is unchanged — the same place, one mode later.
  const toggled = await press(actuator, SCAN.pointer, holdMs);
  if (!toggled.ok) return toggled;
  await settle(POINTER_SETTLE_MS);
  const again = await actuator.tap(located);
  if (!again.ok) return again;
  const second = await waitForElement(aim, located);
  if (second.kind === 'unreadable') return unreadableAfterTap();
  if (second.element !== null) return confirmElement(actuator, aim, located, second.element, holdMs);
  return { ok: false, reason: 'timeout', detail: 'the selection raised no 自動移動 element' };
}

/**
 * The element, waited for: the game draws it on its own schedule after the click, so the walk looks
 * every {@link POPUP_LOOK_MS} for up to {@link ELEMENT_LOOKS} looks before it calls the selection
 * empty. A settled map answers on the first look — the loop costs it nothing — and a map still
 * settling gets the second it needs instead of leaving an unclicked pill behind.
 */
async function waitForElement(
  aim: AutoMoveAim,
  near: Point,
): Promise<{ readonly kind: 'looked'; readonly element: Point | null } | { readonly kind: 'unreadable' }> {
  let look = await lookForElement(aim, near);
  for (let attempt = 1; attempt < ELEMENT_LOOKS; attempt += 1) {
    if (look.kind === 'unreadable' || look.element !== null) return look;
    await settle(POPUP_LOOK_MS);
    look = await lookForElement(aim, near);
  }
  return look;
}

/**
 * Tap the 自動移動 element and **prove the tap was taken**.
 *
 * The game answers a confirm by walking, and the walk closes the map — so an element still drawn a beat
 * later is a click that did not land, and it is tapped once more at its fresh position. This is not
 * tidiness: leaving one up is what killed the 2026-11-16 3-cycle run. The game's pointer sits on the
 * cell that was tapped, and the pill sits above it, so between them they cover whatever glyph is
 * there — on 第三区-城内2F that was the 楼梯-門, which went unreadable for twenty reads in a row and
 * stopped the climb (both readers, before and after the anchor refactor, saw the same three icons).
 * A second refusal is dismissed with `Esc` (the map's own 返回) and reported as a timeout, so a
 * failed walk leaves a readable map rather than a standing selection.
 */
async function confirmElement(
  actuator: Actuator,
  aim: AutoMoveAim,
  near: Point,
  element: Point,
  holdMs: number,
): Promise<ActionResult> {
  const tapped = await actuator.tap(element);
  if (!tapped.ok) return tapped;
  // A caller that cannot look has no second opinion: its one tap is the whole walk.
  if (aim.capture === undefined) return tapped;
  await settle(ELEMENT_TAKEN_MS);
  const after = await lookForElement(aim, near);
  // Unreadable is never "still up": a frame that cannot be decoded is no evidence that the element
  // survived, and a blind second tap into a closing map would select another cell behind it.
  if (after.kind !== 'looked' || after.element === null) return tapped;
  const again = await actuator.tap(after.element);
  if (!again.ok) return again;
  await settle(ELEMENT_TAKEN_MS);
  const left = await lookForElement(aim, near);
  if (left.kind !== 'looked' || left.element === null) return again;
  await press(actuator, ESC_SCAN, holdMs);
  return { ok: false, reason: 'timeout', detail: 'the 自動移動 element would not take; the selection was dismissed' };
}

/** One look after the tap: the element, or a frame nobody could read — which is not "no element". */
async function lookForElement(
  aim: AutoMoveAim,
  near: Point,
): Promise<{ readonly kind: 'looked'; readonly element: Point | null } | { readonly kind: 'unreadable' }> {
  const capture = aim.capture;
  if (capture === undefined) return { kind: 'looked', element: null };
  try {
    const frame = await capture();
    const element = findAutoMoveElement(await frame.toRgba(), near);
    return { kind: 'looked', element: element === null ? null : element.at };
  } catch {
    return { kind: 'unreadable' };
  }
}

/** A tap whose answer could not be read is **unaimed**, never a chest without a path (2026-11-07). */
function unreadableAfterTap(): ActionResult {
  return { ok: false, reason: 'unavailable', detail: 'the frame after the tap could not be read' };
}

/** The typed answer for a walk nobody could aim: never a claim about the chest's path. */
function unaimed(at: Point, why: string): ActionResult {
  return { ok: false, reason: 'unavailable', detail: `${why}; the walk to ${at.x},${at.y} was not aimed` };
}

/**
 * Walk to the exit: the exit key (移动至出口 — `Shift` as measured 2026-11-14). One press. Unlike a
 * tile walk, this one crosses down when the
 * destination is the next-floor tile (navigation §3d: `F` on B1F walked the party into B2F).
 */
export async function automoveToExit(
  actuator: Actuator,
  holdMs: number = DEFAULT_HOLD_MS,
): Promise<ActionResult> {
  return press(actuator, SCAN.exit, holdMs);
}

/**
 * 移动至宝箱: **E** on the open dungeon map. The game chooses the chest and walks the party to it, so
 * this is not how the farm claims a specific chest — it is the last check before the exit, asking
 * whether the floor has a reachable chest the map's own read missed (measured live 2026-11-09).
 */
export async function automoveToChest(
  actuator: Actuator,
  holdMs: number = DEFAULT_HOLD_MS,
): Promise<ActionResult> {
  return press(actuator, SCAN.chest, holdMs);
}