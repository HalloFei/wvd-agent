/**
 * The world-map target detector: name first, icon second, tap on the pair (spec §8.4-§8.5).
 *
 * One frame gives one `PairMatch` or null. The name is the identity — a banner is unique, cheap and
 * present at every level >= 1 (a `fixed` banner at one scale, a `scales` banner across the ladder)
 * — so a frame with no name is not a detection, even when the icon matches. The icon confirms the
 * identity and, because its template is level-0 art, its match scale measures the level: the ladder
 * is three levels (1, 1.52, 2.4) and `levelForScale` snaps the measured scale inside its ±4 % band.
 *
 * The pair geometry is one function, `pairOffset`, with the architecture's two models: a fixed
 * screen-space offset, or one that scales with the ladder. Which model the client follows is M4's
 * measurement; the site's `nameScaleMode` carries the choice.
 *
 * There is deliberately **no second-best margin**: `findTemplate` returns one score, so the detector
 * cannot subtract a runner-up. The floor's headroom becomes an absolute gate instead — a name below
 * `floor + 0.04` is ambiguous and rejected (§8.4 step 1).
 *
 * Pure image math: no I/O, no clock, no atlas/registration call. The search areas are the geometry
 * module's `MAP_STRIP` and the site's own pair offset.
 */
import type { PixelRect, Point, RgbaImage } from '../../contracts.ts';
import type { Match } from '../../perception/match.ts';
import { findTemplate } from '../../perception/match.ts';
import type { PairMatch, SiteTemplate } from './contract.ts';
import { MAP_STRIP, ZOOM_LADDER, factorOf, levelForScale, type ZoomLevel } from './geometry.ts';

/** The live title scores 0.86-0.95 and label bands 0.93-0.99 (§8.4); the floor is 0.80. */
const NAME_FLOOR = 0.8;

/** Without a second-best margin, a name must clear the floor by this much to be unambiguous. */
const NAME_HEADROOM = 0.04;

const ICON_FLOOR = 0.82;

/** The measured ±4 % scale refinement, as five sampled scales around the level's factor. */
const ICON_SCALE_BAND = [0.96, 0.98, 1.0, 1.02, 1.04] as const;

/** The window around the expected icon centre the pair geometry allows (recorded offsets, §8.4). */
const ICON_SEARCH_RADIUS = 60;

const LEVELS: readonly ZoomLevel[] = [0, 1, 2];

export interface DetectOptions {
  /** The level the caller already believes the frame is at; when absent, all three are tried. */
  readonly levelHint?: ZoomLevel;
}

/**
 * The expected icon centre relative to the name centre, at a level, under the site's model.
 *
 * `fixed` is a screen-space offset at every level; `scales` multiplies it by the level's factor.
 * The two differ by the factor exactly as the name art's drawn size does (§8.3's M4 question).
 */
export function pairOffset(target: SiteTemplate, level: ZoomLevel): Point {
  const dx = target.iconAtlas.x - target.nameAtlas.x;
  const dy = target.iconAtlas.y - target.nameAtlas.y;
  if (target.nameScaleMode === 'fixed') return { x: dx, y: dy };
  const factor = factorOf(level);
  return { x: dx * factor, y: dy * factor };
}

/** The level an icon match measures, or null when its scale lands between the ladder's bands. */
export function measureLevel(pair: PairMatch, target: SiteTemplate): ZoomLevel | null {
  if (pair.icon === null) return null;
  return levelForScale(pair.icon.scale / target.iconScaleAtLevel0);
}

/**
 * Find the target's name, confirm its icon beside it, and return the pair.
 *
 * Null means "not detected": no name above the floor's headroom, or no icon inside the geometry
 * window and on the expected side. An icon-only frame is a SEEK result for a later task, never a
 * pair here (§8.4 step 4).
 */
export function detectTarget(
  image: RgbaImage,
  target: SiteTemplate,
  options: DetectOptions = {},
): PairMatch | null {
  const nameScales = target.nameScaleMode === 'fixed'
    ? [target.nameScaleAtLevel0]
    : ZOOM_LADDER.map((factor) => target.nameScaleAtLevel0 * factor);
  const name = findTemplate(image, MAP_STRIP, target.name, { scales: nameScales, minScore: NAME_FLOOR });
  if (name === null || name.score < NAME_FLOOR + NAME_HEADROOM) return null;
  const nameCentre = centreOf(name);

  const levels: readonly ZoomLevel[] = options.levelHint === undefined ? LEVELS : [options.levelHint];
  let best: Match | null = null;
  for (const level of levels) {
    const expected = shifted(nameCentre, pairOffset(target, level));
    const icon = searchIcon(image, expected, target, level);
    if (icon === null) continue;
    if (!onExpectedSide(centreOf(icon), nameCentre, target)) continue;
    if (best === null || icon.score > best.score) best = icon;
  }
  if (best === null) return null;

  const iconCentre = centreOf(best);
  const tapOffset = target.tapOffset ?? { x: 0, y: 0 };
  const weaker = Math.min(best.score, name.score);
  const stronger = Math.max(best.score, name.score);
  return {
    icon: { at: iconCentre, score: best.score, scale: best.scale },
    name: { at: nameCentre, score: name.score },
    tapPoint: { x: iconCentre.x + tapOffset.x, y: iconCentre.y + tapOffset.y },
    confidence: Math.min(1, weaker + 0.1 * stronger),
    // The icon's own scale is the authority; a between-rung scale names no level (§8.5).
    level: levelForScale(best.scale / target.iconScaleAtLevel0),
  };
}

/** The icon's template top-left -> its centre. */
function centreOf(match: Match): Point {
  return { x: match.at.x + match.width / 2, y: match.at.y + match.height / 2 };
}

/** A point moved by an offset. */
function shifted(point: Point, offset: Point): Point {
  return { x: point.x + offset.x, y: point.y + offset.y };
}

/**
 * Search the ±60 px window around the expected icon centre at one level's five scales.
 *
 * The area is sized for the widest sampled scale so one `findTemplate` call covers the band; the
 * matched centre is then checked against the radius, because a narrower scale can reach a few pixels
 * past it at the area's edge. The post-check also refuses a match outside the pair geometry.
 */
function searchIcon(
  image: RgbaImage,
  expected: Point,
  target: SiteTemplate,
  level: ZoomLevel,
): Match | null {
  const factor = factorOf(level);
  const scales = ICON_SCALE_BAND.map((band) => factor * target.iconScaleAtLevel0 * band);
  const widestBand = ICON_SCALE_BAND[ICON_SCALE_BAND.length - 1];
  const widest = Math.round(target.icon.width * factor * target.iconScaleAtLevel0 * widestBand);
  const tallest = Math.round(target.icon.height * factor * target.iconScaleAtLevel0 * widestBand);
  const area: PixelRect = {
    x: Math.floor(expected.x - ICON_SEARCH_RADIUS - widest / 2),
    y: Math.floor(expected.y - ICON_SEARCH_RADIUS - tallest / 2),
    width: Math.ceil(ICON_SEARCH_RADIUS * 2 + widest) + 1,
    height: Math.ceil(ICON_SEARCH_RADIUS * 2 + tallest) + 1,
  };
  const match = findTemplate(image, area, target.icon, { scales, minScore: ICON_FLOOR });
  if (match === null) return null;
  const centre = centreOf(match);
  if (Math.abs(centre.x - expected.x) > ICON_SEARCH_RADIUS) return null;
  if (Math.abs(centre.y - expected.y) > ICON_SEARCH_RADIUS) return null;
  return match;
}

/**
 * Whether the matched icon lies on the side of the name the atlas relation puts it on: the sign of
 * `iconAtlas - nameAtlas` per axis. A zero delta on an axis imposes no constraint there.
 */
function onExpectedSide(icon: Point, name: Point, target: SiteTemplate): boolean {
  const dx = target.iconAtlas.x - target.nameAtlas.x;
  const dy = target.iconAtlas.y - target.nameAtlas.y;
  if (dx !== 0 && Math.sign(icon.x - name.x) !== Math.sign(dx)) return false;
  if (dy !== 0 && Math.sign(icon.y - name.y) !== Math.sign(dy)) return false;
  return true;
}
