/**
 * Planning arithmetic for the world-map travel machine (spec §9): the coverage grid, the level-0
 * placement, the drag geometry, the tap pair gate and the frame signature.
 *
 * Pure: no I/O, no clock, no actuator. Every function is a conversion the reducer composes; only
 * `coverageGrid` and `MAP_CONTENT` are part of the task's public seam, the rest are exported so
 * `machine.ts` can share them without a second convention.
 *
 * The coverage grid is §9.2's: per axis the positions are {0, ..., max} with
 * step = min(0.75 * view axis, max) and the last position forced to max; max = content - strip.
 * The grid is inside the reachable level-0 range by construction (clampQAtLevel at level 0).
 */
import type { PixelRect, Point, ScreenId } from '../../contracts.ts';
import type {
  NavExpectation, NavOpEnvelope, PairMatch, SiteTemplate, WorldMapView,
} from './contract.ts';
import {
  MAP_STRIP, SCREEN_CENTRE, STRIP_CENTRE, clampQAtLevel, factorOf, parchmentRect, qFromOrigin,
  type MapContent, type ZoomLevel,
} from './geometry.ts';
import { HAND_CONTENT } from './hand-sites.ts';

/**
 * The hand-made atlas's content bounds in planner units (operator ruling 2026-11-12: the hand atlas
 * is the authority, not the committed 1360x1496 stitch). The hand frame is normalised by the
 * localiser calibration in hand-sites.ts; a future atlas swap changes that module, not this value.
 */
export const MAP_CONTENT: MapContent = HAND_CONTENT;

/** §9.2: the grid step is 0.75 of the view's axis, so neighbouring cells overlap. */
const GRID_OVERLAP = 0.75;
/** A q within this many atlas px of the level-0 window edge is a measured boundary (§9.2). */
export const BOUNDARY_SNAP_PX = 8;
/** §9.2/I3: the effective gesture threshold and the largest one-op drag. */
export const MIN_DRAG_PX = 80;
export const MAX_DRAG_PX = 400;
/** I1's confidence floor, from §8.4's formula. */
export const TAP_CONFIDENCE = 0.85;
const DRAG_DURATION_MS = 300;
const KEY_HOLD_MS = 60;

/** The coverage cells, row-major (y outer, x inner). Pure function of the content bounds. */
export function coverageGrid(content: MapContent): Point[] {
  const xs = axisPositions(content.width - MAP_STRIP.width, GRID_OVERLAP * MAP_STRIP.width);
  const ys = axisPositions(content.height - MAP_STRIP.height, GRID_OVERLAP * MAP_STRIP.height);
  const cells: Point[] = [];
  for (const y of ys) {
    for (const x of xs) cells.push({ x, y });
  }
  return cells;
}

function axisPositions(limit: number, viewAxis: number): number[] {
  if (!(limit > 0)) return [0];
  const step = Math.min(viewAxis, limit);
  const positions = [0];
  let at = 0;
  while (at + step < limit) {
    at += step;
    positions.push(at);
  }
  positions.push(limit);
  return positions;
}

/** The stable key a visited coverage cell is recorded under (`'x,y'`, rounded). */
export function cellKey(cell: Point): string {
  return Math.round(cell.x) + ',' + Math.round(cell.y);
}

/** The q window at level 0: [0, W - 960] x [0, H - 1080] (§9.2; clampQAtLevel at factor 1). */
export function qWindow(content: MapContent): { min: Point; max: Point } {
  return {
    min: clampQAtLevel({ x: Number.NEGATIVE_INFINITY, y: Number.NEGATIVE_INFINITY }, content, 0),
    max: clampQAtLevel({ x: Number.POSITIVE_INFINITY, y: Number.POSITIVE_INFINITY }, content, 0),
  };
}

/**
 * The axes on which a no-move is explained by a level-0 clamp (§9.2): q sits within
 * BOUNDARY_SNAP_PX of the clamp **and** the attempted q delta pushes further into it. A drag that
 * moves away from a clamp is not boundary evidence — a no-move there is a swallowed gesture, and
 * the attempted cell was never observed.
 */
export function boundaryAxes(
  q: Point,
  window: { min: Point; max: Point },
  delta: Point,
): string[] {
  const axes: string[] = [];
  if (delta.x < 0 && q.x - window.min.x <= BOUNDARY_SNAP_PX) axes.push('x-min');
  if (delta.x > 0 && window.max.x - q.x <= BOUNDARY_SNAP_PX) axes.push('x-max');
  if (delta.y < 0 && q.y - window.min.y <= BOUNDARY_SNAP_PX) axes.push('y-min');
  if (delta.y > 0 && window.max.y - q.y <= BOUNDARY_SNAP_PX) axes.push('y-max');
  return axes;
}

/** The level-0 placement that centres the target as far as the world edge allows (§9.3). */
export function placementQ(target: SiteTemplate, content: MapContent): Point {
  return clampQAtLevel(
    { x: target.iconAtlas.x - STRIP_CENTRE.x, y: target.iconAtlas.y - STRIP_CENTRE.y },
    content,
    0,
  );
}

/** The site's tap level; the navigation path now taps at max-in level 2. */
export function tapLevelOf(target: SiteTemplate): ZoomLevel {
  return target.tapLevel ?? 2;
}

/** The q placement that centres the target at a given level, clamped to that level's window. */
export function placementQAtLevel(
  target: SiteTemplate,
  content: MapContent,
  level: ZoomLevel,
): Point {
  return clampQAtLevel(
    { x: target.iconAtlas.x - STRIP_CENTRE.x, y: target.iconAtlas.y - STRIP_CENTRE.y },
    content,
    level,
  );
}

/** The level the tap authority uses: the pair's own icon-scale measure, then the frame's read. */
export function currentLevel(
  pair: PairMatch | null,
  frameLevel: ZoomLevel | null,
  last: ZoomLevel | null,
): ZoomLevel | null {
  return pair?.level ?? frameLevel ?? last;
}

/**
 * The level-0 offset the current view is at: the pose when there is one, else the detected pair's
 * own geometry (P = iconAtlas - (iconCentre - stripOrigin) / factor), else the last known q.
 */
export function currentQOf(
  view: WorldMapView,
  target: SiteTemplate,
  level: ZoomLevel | null,
  last: Point | null,
): Point | null {
  if (view.pose !== null) return qFromOrigin(view.pose.origin, view.pose.factor);
  const icon = view.target?.icon;
  if (icon === undefined || icon === null || level === null) return last;
  const factor = factorOf(level);
  const origin = {
    x: target.iconAtlas.x - (icon.at.x - MAP_STRIP.x) / factor,
    y: target.iconAtlas.y - (icon.at.y - MAP_STRIP.y) / factor,
  };
  return qFromOrigin(origin, factor);
}

/** The nearest coverage cell to a q, snapped per axis (§9.2: never an undefined cell). */
export function nearestGridCell(cells: readonly Point[], q: Point): Point {
  const xs = uniqueSorted(cells.map((cell) => cell.x));
  const ys = uniqueSorted(cells.map((cell) => cell.y));
  const x = nearestNumber(xs, q.x);
  const y = nearestNumber(ys, q.y);
  const found = cells.find((cell) => cell.x === x && cell.y === y);
  return found ?? cells[0]!;
}

/**
 * The next cell to observe: the target-covering cell first, then nearest, skipping visited ones.
 * A `blocked:<cell>` entry records a cell a confirmed boundary prevented us from reaching: it was
 * never observed, so it is not covered, but it is not re-planned from the same placement either.
 */
export function chooseNextCell(
  cells: readonly Point[],
  visited: readonly string[],
  target: SiteTemplate,
  content: MapContent,
): Point | null {
  const ordered = orderForTarget(cells, target, content);
  for (const cell of ordered) {
    if (!isVisitedCell(visited, cell)) return cell;
  }
  return null;
}

function orderForTarget(cells: readonly Point[], target: SiteTemplate, content: MapContent): Point[] {
  const goal = placementQ(target, content);
  return cells
    .map((cell, index) => ({
      cell,
      index,
      distance: (cell.x - goal.x) ** 2 + (cell.y - goal.y) ** 2,
    }))
    .sort((left, right) => left.distance - right.distance || left.index - right.index)
    .map((entry) => entry.cell);
}

function isVisitedCell(visited: readonly string[], cell: Point): boolean {
  const key = cellKey(cell);
  return visited.includes(key)
    || visited.includes('covered:' + key)
    || visited.includes('blocked:' + key);
}

/**
 * A drag between two q placements: D = (q_from - q_to) / gain, clamped to 80..400 pointer px and
 * centred on the strip's centre so both endpoints stay inside parchmentRect(). A required vector
 * shorter than 80 px is still 80 px (the gesture would otherwise be swallowed, §9.2).
 */
export function dragBetween(
  fromQ: Point,
  toQ: Point,
  gain: { x: number; y: number },
): { from: Point; to: Point } | null {
  const gx = gain.x > 0 && Number.isFinite(gain.x) ? gain.x : 1;
  const gy = gain.y > 0 && Number.isFinite(gain.y) ? gain.y : 1;
  return dragVector((fromQ.x - toQ.x) / gx, (fromQ.y - toQ.y) / gy);
}

/** A drag with a pointer vector in client px (content follows the pointer). */
export function dragVector(dx: number, dy: number): { from: Point; to: Point } | null {
  const length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || length < 1) return null;
  const wanted = Math.min(MAX_DRAG_PX, Math.max(MIN_DRAG_PX, length));
  const ux = dx / length;
  const uy = dy / length;
  const half = wanted / 2;
  return {
    from: clampToParchment({ x: SCREEN_CENTRE.x - ux * half, y: SCREEN_CENTRE.y - uy * half }),
    to: clampToParchment({ x: SCREEN_CENTRE.x + ux * half, y: SCREEN_CENTRE.y + uy * half }),
  };
}

function clampToParchment(point: Point): Point {
  const rect = parchmentRect();
  return {
    x: Math.min(rect.x + rect.width, Math.max(rect.x, Math.round(point.x))),
    y: Math.min(rect.y + rect.height, Math.max(rect.y, Math.round(point.y))),
  };
}

/** The point a tap may use for this pair, or null when I1's gate is not met. */
export function pairTapPoint(
  pair: PairMatch,
  level: ZoomLevel | null,
  tapLevel: ZoomLevel,
  area: PixelRect,
): Point | null {
  if (pair.tapPoint === null || pair.name === null) return null;
  if (pair.confidence < TAP_CONFIDENCE) return null;
  if (level === null || level !== tapLevel) return null;
  if (!pointInRect(pair.tapPoint, area)) return null;
  return pair.tapPoint;
}

export function pointInRect(point: Point, rect: PixelRect): boolean {
  return point.x >= rect.x && point.x <= rect.x + rect.width
    && point.y >= rect.y && point.y <= rect.y + rect.height;
}

/** Whether two points agree on both axes within a tolerance in px. */
export function near(a: Point, b: Point, tolerancePx: number): boolean {
  return Math.abs(a.x - b.x) <= tolerancePx && Math.abs(a.y - b.y) <= tolerancePx;
}

export function distanceBetween(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * The screens a target tap must settle on: the target's own entry page (town or dungeon-select), or
 * the arrival loading screen. Every purpose travels through the same entry page — leave and orient do
 * not widen the list, or a tap that opens the wrong page would be reported as a success (§9.4).
 */
export function arrivalScreensFor(state: {
  purpose: 'entry' | 'leave' | 'orient';
  target: SiteTemplate;
}): ScreenId[] {
  return [state.target.entry, 'loading'];
}

/** A cheap deterministic signature of the frame, to tell "moved" from "moved nothing" (§9.2). */
export function viewSignature(view: WorldMapView): string {
  const { data, width, height } = view.image;
  const stride = Math.max(1, Math.floor(data.length / 2_048));
  let hash = 0x811c9dc5;
  for (let index = 0; index < data.length; index += stride) {
    hash ^= data[index]!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return width + 'x' + height + ':' + hash.toString(16) + ':' + data.length;
}

export function dragEnvelope(from: Point, to: Point, purpose: 'pan' | 'centre'): NavOpEnvelope {
  return {
    op: { kind: 'drag', from, to, durationMs: DRAG_DURATION_MS, purpose },
    settleMs: DRAG_DURATION_MS,
    expect: { kind: 'view-changed', minPx: 8 },
  };
}

export function keyEnvelope(
  scan: number,
  purpose: 'zoom-in' | 'zoom-out',
  expect: NavExpectation,
): NavOpEnvelope {
  return {
    op: { kind: 'key', scan, holdMs: KEY_HOLD_MS, purpose },
    settleMs: 500,
    expect,
  };
}

export function tapEnvelope(at: Point, screens: readonly ScreenId[]): NavOpEnvelope {
  return {
    op: { kind: 'tap', at, purpose: 'target' },
    settleMs: 300,
    expect: { kind: 'screen', oneOf: [...screens] },
  };
}

export function waitEnvelope(ms: number, reason: string, expect: NavExpectation): NavOpEnvelope {
  return { op: { kind: 'wait', ms, reason }, settleMs: 0, expect };
}

function uniqueSorted(values: readonly number[]): number[] {
  return [...new Set(values)].sort((left, right) => left - right);
}

function nearestNumber(values: readonly number[], target: number): number {
  let best = values[0]!;
  let error = Math.abs(best - target);
  for (const value of values) {
    const next = Math.abs(value - target);
    if (next < error) {
      best = value;
      error = next;
    }
  }
  return best;
}
