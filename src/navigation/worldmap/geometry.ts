/**
 * The world map's one coordinate convention (spec §10).
 *
 * Three spaces, one conversion each:
 *
 * - **Client space** — the 1920x1080 window client, origin top-left. The space the Actuator speaks.
 * - **Strip space** — the map is drawn in `MAP_STRIP = (480, 0, 960, 1080)`; its centre
 *   (`SCREEN_CENTRE`) is the point the recorded frames say a zoom is anchored on (§10.2, M2).
 * - **Atlas space** — the validated atlas, 1 atlas px = 1 client px at level 0, origin = the atlas
 *   content's top-left. The content bounds (W, H) are measured data (§10.1, A6), never invented here.
 *
 * A pose is (P, L, factor): P — `Pose.origin` — is the atlas point drawn at the strip's top-left,
 * i.e. at client (480, 0). Then
 *
 *     screen(a) = stripOrigin + factor * (a - P)
 *     atlas(s)  = P + (s - stripOrigin) / factor
 *     view centre = P + C / factor                    C = STRIP_CENTRE
 *
 * **q is only a conversion.** `q = P - C * (1 - 1 / factor)` is the max-out offset the old planner
 * spoke (§7.2, §10.2); it exists so a caller that already thinks in q keeps one conversion, not a
 * second convention. Only this module computes P, q, screen or atlas: a caller that needs a screen
 * point for a site asks for it and never adds a centre term itself. That rule is the §3.3 bug class
 * — a P treated as a q is wrong by C * (1 - 1 / factor), (164, 185) px at level 1.
 *
 * Pure geometry: no I/O, no clock, and no import from `src/actions/` or
 * `src/perception/map-localiser.ts` — this module is the replacement for their two conventions.
 */
import type { PixelRect, Point } from '../../contracts.ts';
// Type-only, and the one direction the contract needs back: contract.ts declares Pose (§7.2) and
// imports ZoomLevel from here; both imports are erased, so there is no runtime cycle.
import type { Pose } from './contract.ts';

/** The ladder's levels — three of them, per the operator's naming: 0 is max zoom-out, 2 max zoom-in. */
export type ZoomLevel = 0 | 1 | 2;

/**
 * The zoom ladder — the measured factor of each of the game's three levels (§10.1; measured
 * 2026-11-09 on the recorded frames: 0.95-1.09 at level 0, 1.48-1.55 at level 1, and 2.4 under the
 * registration localiser at level 2).
 *
 * Three entries for three levels (operator, 2026-11-12): 0 = max zoom-out, 1 = middle, 2 = max
 * zoom-in. The 1.96 the recorded frames also show (1.86-2.04 on a zoom-in frame) is an
 * **intermediate animation frame**, not a level: the press was still travelling when that frame was
 * captured. So 1.96 is not a rung, and no pose or measured scale may name it (M2 re-measures the
 * settled factors).
 *
 * The legacy 1.34 per step is deleted: it is 13.4 % wrong at level 1 and is what put a site 500
 * atlas px away 90 screen px off (§10.3).
 */
export const ZOOM_LADDER = [1, 1.52, 2.4] as const;

/** The map's drawing strip in client space: the portrait band between the black pillars. */
export const MAP_STRIP: PixelRect = { x: 480, y: 0, width: 960, height: 1_080 };

/**
 * C in §10.2 — the strip's half-size, (480, 540).
 *
 * It is the **offset** from the strip's origin to its centre, not a client point: the q conversion
 * and `viewCentreAtlas` use it as a vector. `SCREEN_CENTRE` is the same place in client space.
 */
export const STRIP_CENTRE: Point = { x: MAP_STRIP.width / 2, y: MAP_STRIP.height / 2 };

/** The view's centre in client space, (960, 540): where `viewCentreAtlas(pose)` is drawn. */
export const SCREEN_CENTRE: Point = {
  x: MAP_STRIP.x + MAP_STRIP.width / 2,
  y: MAP_STRIP.y + MAP_STRIP.height / 2,
};

/**
 * The flat zoom keys: E (0x12) zooms in, Q (0x10) zooms out. The config says 缩小 / 放大; §8.5 does
 * not trust the label, and measures the direction from the frame instead.
 */
export const ZOOM_KEYS = { in: 0x12, out: 0x10 } as const;

/** An atlas's measured content bounds (W, H): the map's own pixel size, not the viewport's. */
export interface MapContent {
  readonly width: number;
  readonly height: number;
}

/** The factor of a level: 1, 1.52 or 2.4. */
export function factorOf(level: ZoomLevel): number {
  return ZOOM_LADDER[level];
}

/** A measured scale must be this close to a rung to name it (§7.2: the factors are refined ±4 %). */
const SCALE_TOLERANCE = 0.04;

/**
 * The ladder level of a measured **level-0 factor**, or null when no rung is within ±4 %.
 *
 * The argument is level-0-relative: a detector that matches a site icon at `scale` divides by the
 * site's `iconScaleAtLevel0` first (§8.5). No two rungs' ±4 % bands can both contain a scale — the
 * closest pair, 1 and 1.52, is 0.52 apart, and the top pair, 1.52 and 2.4, is 0.88 — so the nearest
 * rung wins; a scale between rungs is unmeasured, never guessed, and the caller calibrates instead
 * (§8.5). The recorded animation frame's 1.96 is one of those between-rung scales: it names no level.
 */
export function levelForScale(scale: number): ZoomLevel | null {
  if (!Number.isFinite(scale) || scale <= 0) return null;
  let best: ZoomLevel | null = null;
  let bestError = Infinity;
  for (let index = 0; index < ZOOM_LADDER.length; index += 1) {
    const error = Math.abs(scale / ZOOM_LADDER[index] - 1);
    // The floating-point top edge (e.g. 0.4333/0.4167 = 1.0400000000000003) is still the band.
    if (error <= SCALE_TOLERANCE + 1e-9 && error < bestError) {
      bestError = error;
      best = index as ZoomLevel;
    }
  }
  return best;
}

/** screen(a): the client point an atlas point is drawn at in this pose (§10.2). */
export function screenOf(atlas: Point, pose: Pose): Point {
  return {
    x: MAP_STRIP.x + pose.factor * (atlas.x - pose.origin.x),
    y: MAP_STRIP.y + pose.factor * (atlas.y - pose.origin.y),
  };
}

/** atlas(s): the atlas point drawn at a client point. The inverse of `screenOf` (§10.2). */
export function atlasOf(screen: Point, pose: Pose): Point {
  return {
    x: pose.origin.x + (screen.x - MAP_STRIP.x) / pose.factor,
    y: pose.origin.y + (screen.y - MAP_STRIP.y) / pose.factor,
  };
}

/** The atlas point at the view's centre, P + C / factor: the point a centre-anchored zoom keeps. */
export function viewCentreAtlas(pose: Pose): Point {
  return {
    x: pose.origin.x + STRIP_CENTRE.x / pose.factor,
    y: pose.origin.y + STRIP_CENTRE.y / pose.factor,
  };
}

/** The offset C * (1 - 1 / factor) that separates P from q at a factor. */
function centreOffset(factor: number): Point {
  return {
    x: STRIP_CENTRE.x * (1 - 1 / factor),
    y: STRIP_CENTRE.y * (1 - 1 / factor),
  };
}

/**
 * q = P - C * (1 - 1 / factor): the max-out offset of a pose origin (§10.2).
 *
 * At level 0 (factor 1) q equals P; that is the same point the max-out pan range is stated in. This
 * is a conversion for callers that already own a q (the planner's clamp, §9.3); a reader that only
 * needs a screen point calls `screenOf`.
 */
export function qFromOrigin(origin: Point, factor: number): Point {
  const offset = centreOffset(factor);
  return { x: origin.x - offset.x, y: origin.y - offset.y };
}

/** P = q + C * (1 - 1 / factor): the pose origin of a max-out offset (§10.2). */
export function originFromQ(q: Point, factor: number): Point {
  const offset = centreOffset(factor);
  return { x: q.x + offset.x, y: q.y + offset.y };
}

/**
 * Clamp a q (the placement offset §9.3 calls q_des) into the reachable q window at a level.
 *
 * **This is the q window, not the P window.** The P window that keeps the whole viewport over the
 * content is `[0, W - 960/f] x [0, H - 1080/f]`; q is that origin shifted by the pose conversion
 * `q = P - C * (1 - 1/f)` (§10.2), so the reachable q window is
 *
 *     x in [-480 * (1 - 1/f), W - 960/f - 480 * (1 - 1/f)]
 *     y in [-540 * (1 - 1/f), H - 1080/f - 540 * (1 - 1/f)]
 *
 * At level 0 the shift is 0 and the two windows agree: the measured max-out pan range, W - 960 and
 * H - 1080 (§9.2, A6: the stitch is 1360x1496, so (400, 416)). Above level 0 the q window starts
 * negative — at f = 2.4 it is [-280, W - 400 - 280] x [-315, H - 450 - 315], e.g. [-280, 1428] x
 * [-315, 1223] on the 2108x1988 content. A content narrower than the viewport collapses the window
 * to its minimum, never to an inverted range. The result is not rounded: the planner rounds the
 * drag it derives (§10.4).
 */
export function clampQAtLevel(q: Point, content: MapContent, level: ZoomLevel): Point {
  const factor = factorOf(level);
  // C * (1 - 1/f): the distance from q to the P it denotes.
  const offset = centreOffset(factor);
  // 0 - offset, not -offset: at level 0 the window starts at +0, not at a signed -0.
  const minX = 0 - offset.x;
  const minY = 0 - offset.y;
  const maxX = Math.max(minX, content.width - MAP_STRIP.width / factor - offset.x);
  const maxY = Math.max(minY, content.height - MAP_STRIP.height / factor - offset.y);
  return { x: clamp(q.x, minX, maxX), y: clamp(q.y, minY, maxY) };
}

/**
 * p1: the client point a site at `atlas` is drawn at once the view is placed at `q` at `level`.
 *
 * §9.3: `p1 = SCREEN_CENTRE + factor(level) * (atlas - q - C)`. It is `screenOf` at the pose
 * `originFromQ(q, factor)`, and it is the postcondition CONFIRM tests against `tapAreaRect()` —
 * the icon is centred when the world edge allows it, and tap-able when it does not (§9.3, §9.9).
 */
export function projectionAtLevel(atlas: Point, q: Point, level: ZoomLevel): Point {
  const factor = factorOf(level);
  return {
    x: SCREEN_CENTRE.x + factor * (atlas.x - q.x - STRIP_CENTRE.x),
    y: SCREEN_CENTRE.y + factor * (atlas.y - q.y - STRIP_CENTRE.y),
  };
}

/**
 * Where a tap may land: the parchment clear of the pillars and of the bottom legend band that
 * carries the zoom controls and their labels (measured, `SAFE_TAP` in worldmap-atlas.ts). I2 keeps
 * every tap op inside it; the band is why the height stops at 900 and not at 1080 (§7.4).
 */
const SAFE_TAP: PixelRect = { x: 500, y: 40, width: 920, height: 860 };

/** The strip inset by 40 px: where a drag endpoint may start or end (§7.4, I3). */
const PARCHMENT: PixelRect = {
  x: MAP_STRIP.x + 40,
  y: MAP_STRIP.y + 40,
  width: MAP_STRIP.width - 80,
  height: MAP_STRIP.height - 80,
};

/** The tap area, as a function so the measured rect stays private and one value (§7.4). */
export function tapAreaRect(): PixelRect {
  return SAFE_TAP;
}

/** The parchment a drag endpoint must stay inside, MAP_STRIP inset by 40 px (§7.4, I3). */
export function parchmentRect(): PixelRect {
  return PARCHMENT;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
