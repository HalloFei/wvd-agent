/**
 * The hand-made world-map atlas is the navigation authority (operator ruling, 2026-11-12).
 *
 * Source: testdata/worldmap/2026-11-11-level2-hand/world-map.jpg (2108x1988), the full world map
 * at the game's level-2 detail. The committed 1360x1496 stitch and its site table are not authority;
 * they are kept only as legacy fallback/reference.
 *
 * Coordinates below are hand-atlas pixels, measured on the full atlas (grid crops under
 * testdata/worldmap-live/2026-11-12). The localiser registers a live level-2 frame on this atlas at
 * factor 1.5 (tests/map-localiser.test.ts), i.e. screen = 1.5 * (hand - origin). The planner speaks
 * level-0 atlas units, so the conversion is:
 *
 *     level0 = hand * HAND_TO_LEVEL0,  HAND_TO_LEVEL0 = 1.5 / 2.4 = 0.625
 *
 * That keeps the existing geometry ladder intact while every position/offset comes from the hand
 * atlas. A global scale would cancel in every site-to-site offset; 0.625 is only the bridge to the
 * planner's units.
 *
 * These three sites are the live task's targets (city-royal -> ffxi-gcn -> vnh). The remaining
 * sites still need hand-atlas annotations before they join the catalogue.
 */
import type { Point } from '../../contracts.ts';

export const HAND_ATLAS = { width: 2_108, height: 1_988 } as const;

/** Screen px per hand-atlas px on the live level-2 frame (map-localiser test, factor 1.5). */
export const HAND_SCREEN_PER_PX_AT_LEVEL2 = 1.5;

/** Level-0 planner units per hand-atlas px: the level-2 factor 2.4 normalisation. */
export const HAND_TO_LEVEL0 = HAND_SCREEN_PER_PX_AT_LEVEL2 / 2.4;

/** The hand atlas's content bounds in planner units. */
export const HAND_CONTENT = {
  width: HAND_ATLAS.width * HAND_TO_LEVEL0,
  height: HAND_ATLAS.height * HAND_TO_LEVEL0,
} as const;

/**
 * One site measured in the hand atlas. icon/name are the icon and label centres; the label is
 * screen-space art but its centre is map-anchored, so the pair vector scales with the zoom.
 */
export interface HandSite {
  readonly id: string;
  readonly icon: Point;
  readonly name: Point;
  /** Hand-atlas px radius of the white hit/selection ring at level 2. */
  readonly ringRadius: number;
}

export const HAND_SITES: readonly HandSite[] = [
  // 北穿幽冥城: icon centre (975,482), label centre (975,546); ring on the live shot r=65.5 hand px.
  { id: 'ffxi-gcn', icon: { x: 975, y: 482 }, name: { x: 975, y: 546 }, ringRadius: 65.5 },
  // 诺森霍洛村: house icon (865,537), label (880,587).
  { id: 'vnh', icon: { x: 865, y: 537 }, name: { x: 880, y: 587 }, ringRadius: 65.5 },
  // 王都卢库纳里亚: castle icon (815,910), label (800,975).
  { id: 'city-royal', icon: { x: 815, y: 910 }, name: { x: 800, y: 975 }, ringRadius: 65.5 },
];

/** Convert a hand-atlas point to the planner's level-0 units. */
export function handToLevel0(point: Point): Point {
  return { x: point.x * HAND_TO_LEVEL0, y: point.y * HAND_TO_LEVEL0 };
}

/** The site's level-0 hit/search radius; the same circle is used for the pair window and the tap. */
export function handRingRadiusAtLevel0(site: HandSite): number {
  return site.ringRadius * HAND_TO_LEVEL0;
}
