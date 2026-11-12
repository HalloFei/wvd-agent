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
import type { Landmark, PairMatch, SiteTemplate } from './contract.ts';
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

/**
 * The whole-strip scan reads the ladder on a half-resolution frame.
 *
 * Matching every catalogue icon at every rung over 960x1080 at full resolution costs ~0.4 s per
 * frame (measured on the committed catalogue), and the session needs the answer on every view. A 2x
 * box average keeps the rungs far apart (the closest differ by 52 %) while cutting that cost four
 * times; each coarse hit is then confirmed at full resolution by `searchIcon`, whose ±4 % band is
 * what actually names the level. The half-res search is the same idea as the matcher's own 4x coarse
 * pass, one octave finer so a small icon still clears findTemplate's 8 px floor.
 */
const LEVEL_SCAN_DOWNSCALE = 2;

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
  const mode = target.pairOffsetMode ?? target.nameScaleMode;
  if (mode === 'fixed') return { x: dx, y: dy };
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
  const weaker = Math.min(best.score, name.score);
  const stronger = Math.max(best.score, name.score);
  return {
    icon: { at: iconCentre, score: best.score, scale: best.scale },
    name: { at: nameCentre, score: name.score },
    tapPoint: iconCentre,
    confidence: Math.min(1, weaker + 0.1 * stronger),
    // The icon's own scale is the authority; a between-rung scale names no level (§8.5).
    level: levelForScale(best.scale / target.iconScaleAtLevel0),
  };
}

/** One site's icon seen anywhere in the map strip, with the level its own scale measures. */
interface IconSighting {
  readonly site: SiteTemplate;
  readonly at: Point;
  readonly score: number;
  readonly level: ZoomLevel;
}

/**
 * The level the frame is drawn at, measured from the catalogue's own icons (§8.5's icon sweep).
 *
 * Every site's icon is matched over the whole map strip at the three rungs' scales
 * (`factor(L) * iconScaleAtLevel0`) on the half-resolution frame; the highest score above `ICON_FLOOR` is
 * refined at full resolution with the ±4 % band, and `levelForScale` names the rung its scale
 * measures. Null when no icon is measurable — the level is never guessed, and never inherited from a
 * caller's last belief (§8.5's typed "level unmeasured").
 *
 * This is independent of the target: a frame whose target banner is culled or off-screen still
 * measures its level from any catalogued icon it shows, which is what lets SEEK start from a pose
 * instead of failing before the first drag.
 */
export function measureFrameLevel(image: RgbaImage, sites: Iterable<SiteTemplate>): ZoomLevel | null {
  const sightings = scanStrip(image, [...sites]);
  let best: IconSighting | null = null;
  for (const sighting of sightings) {
    if (best === null || sighting.score > best.score) best = sighting;
  }
  return best === null ? null : best.level;
}

/**
 * Every catalogue icon the frame shows at `level`, as a pose anchor (§7.2's `Landmark`).
 *
 * The scan is the level measure's own: an icon whose measured scale names `level` is a landmark with
 * its atlas coordinate, screen centre and match score. Empty when the frame is drawn at another
 * level or shows no catalogued icon. Landmarks never license a tap: they place the view, and only a
 * target pair may be tapped (§9.3).
 */
export function detectLandmarks(
  image: RgbaImage,
  sites: Iterable<SiteTemplate>,
  level: ZoomLevel,
): Landmark[] {
  return scanStrip(image, [...sites])
    .filter((sighting) => sighting.level === level)
    .map((sighting) => ({
      id: sighting.site.id,
      atlas: sighting.site.iconAtlas,
      at: sighting.at,
      score: sighting.score,
      level: sighting.level,
    }));
}

/**
 * Every site's icon found in the strip, once per site: the downscaled whole-strip scan, then the
 * full-resolution refinement around the best coarse hit. One site's own icon is drawn once, so the
 * best rung's hit is the site's; a false rung that outscored the true one is still resolved by the
 * refinement, which reports the level the refined scale measures.
 */
function scanStrip(image: RgbaImage, sites: readonly SiteTemplate[]): IconSighting[] {
  const small = downscaled(image, LEVEL_SCAN_DOWNSCALE);
  const area: PixelRect = {
    x: Math.floor(MAP_STRIP.x / LEVEL_SCAN_DOWNSCALE),
    y: Math.floor(MAP_STRIP.y / LEVEL_SCAN_DOWNSCALE),
    width: Math.floor(MAP_STRIP.width / LEVEL_SCAN_DOWNSCALE),
    height: Math.floor(MAP_STRIP.height / LEVEL_SCAN_DOWNSCALE),
  };
  const sightings: IconSighting[] = [];
  for (const site of sites) {
    let best: { match: Match; level: ZoomLevel } | null = null;
    for (const level of LEVELS) {
      const scale = factorOf(level) * site.iconScaleAtLevel0 / LEVEL_SCAN_DOWNSCALE;
      if (!(scale > 0)) continue;
      const match = findTemplate(small, area, site.icon, { scales: [scale], minScore: ICON_FLOOR });
      if (match === null) continue;
      if (best === null || match.score > best.match.score) best = { match, level };
    }
    if (best === null) continue;
    const expected: Point = {
      x: (best.match.at.x + best.match.width / 2) * LEVEL_SCAN_DOWNSCALE,
      y: (best.match.at.y + best.match.height / 2) * LEVEL_SCAN_DOWNSCALE,
    };
    const sighting = refineSighting(image, expected, site, best.level);
    if (sighting !== null) sightings.push(sighting);
  }
  return sightings;
}

/**
 * The full-resolution confirm around a coarse hit: the rung the coarse pass measured, then the others
 * only if that rung's band refuses the icon.
 *
 * The band is what keeps an animation frame honest: a scale between rungs (the recorded 1.96) is
 * inside no band and matches nothing, so the frame names no level instead of the nearest rung
 * (§8.5, §10.1). The first rung that matches is the answer — the coarse pass already chose it as the
 * best-scoring rung, so searching the remaining bands would only spend their cost on a miss.
 */
function refineSighting(
  image: RgbaImage,
  expected: Point,
  site: SiteTemplate,
  level: ZoomLevel,
): IconSighting | null {
  const order = [level, ...LEVELS.filter((candidate) => candidate !== level)];
  for (const rung of order) {
    const match = searchIcon(image, expected, site, rung);
    if (match === null) continue;
    const measured = levelForScale(match.scale / site.iconScaleAtLevel0);
    if (measured === null) continue;
    return { site, at: centreOf(match), score: match.score, level: measured };
  }
  return null;
}

/** The frame's luma, box-averaged to 1/`factor`, as the RGBA image findTemplate takes. */
function downscaled(image: RgbaImage, factor: number): RgbaImage {
  const width = Math.floor(image.width / factor);
  const height = Math.floor(image.height / factor);
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      for (let row = 0; row < factor; row += 1) {
        const source = ((y * factor + row) * image.width + x * factor) * 4;
        for (let column = 0; column < factor; column += 1) {
          const offset = source + column * 4;
          sum += (image.data[offset]! * 299 + image.data[offset + 1]! * 587 + image.data[offset + 2]! * 114) / 1000;
        }
      }
      const value = Math.round(sum / (factor * factor));
      const target = (y * width + x) * 4;
      data[target] = value;
      data[target + 1] = value;
      data[target + 2] = value;
      data[target + 3] = 255;
    }
  }
  return { data, width, height };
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
  const searchRadius = target.siteRadiusAtLevel0 === undefined
    ? ICON_SEARCH_RADIUS
    : target.siteRadiusAtLevel0 * factor;
  const widest = Math.round(target.icon.width * factor * target.iconScaleAtLevel0 * widestBand);
  const tallest = Math.round(target.icon.height * factor * target.iconScaleAtLevel0 * widestBand);
  const area: PixelRect = {
    x: Math.floor(expected.x - searchRadius - widest / 2),
    y: Math.floor(expected.y - searchRadius - tallest / 2),
    width: Math.ceil(searchRadius * 2 + widest) + 1,
    height: Math.ceil(searchRadius * 2 + tallest) + 1,
  };
  const match = findTemplate(image, area, target.icon, { scales, minScore: ICON_FLOOR });
  if (match === null) return null;
  const centre = centreOf(match);
  if (Math.abs(centre.x - expected.x) > searchRadius) return null;
  if (Math.abs(centre.y - expected.y) > searchRadius) return null;
  return match;
}

/**
 * Whether the matched icon lies on the side of the name the atlas relation puts it on: the sign of
 * `iconAtlas - nameAtlas` per axis. A zero delta on an axis imposes no constraint there.
 */
function onExpectedSide(icon: Point, name: Point, target: SiteTemplate): boolean {
  const dx = target.iconAtlas.x - target.nameAtlas.x;
  const dy = target.iconAtlas.y - target.nameAtlas.y;
  // The hand-atlas positions are measured to a few px, and the live pair can sit just across the
  // expected axis (the city-royal icon is ~7 px left of its label centre while the hand delta says
  // right). The site circle is the real gate; keep the side check only as a coarse mirror guard.
  const sideSlack = 16;
  const actualX = icon.x - name.x;
  const actualY = icon.y - name.y;
  if (dx !== 0 && Math.sign(actualX) !== Math.sign(dx) && Math.abs(actualX) > sideSlack) return false;
  if (dy !== 0 && Math.sign(actualY) !== Math.sign(dy) && Math.abs(actualY) > sideSlack) return false;
  return true;
}
