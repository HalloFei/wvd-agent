/**
 * The Phase-0 catalogue bridge: `SiteTemplate` instances from the committed legacy data
 * (spec §8.3, plan Task 2).
 *
 * This adapter is provisional on purpose. The final catalogue is generated from the validated atlas
 * with atlas-native crops (§13.3), one atlas pixel per screen pixel at level 0; until that build
 * exists, this file composes the sources the repository already holds:
 *
 * - **icon** — `capturedArt(id, 1)` when a level-1 capture is committed. A capture is the game's own
 *   level-1 drawing, so it matches at 1.0 on level 1 and at 1/1.52 of level-0 scale. Else the
 *   `LOCATIONS` legacy art's upper 68.7 % (the icon above the label band), which the game draws at
 *   0.45 of the legacy size at max zoom-out.
 * - **name** — a committed `LABEL_ANCHORS` banner when the label is drawn at max zoom-out. The
 *   banners are screen-size art at every level, so the template matches at 1.0 on the ladder's own
 *   level-0 scale. Else a `LOCATIONS` label band: the PC build draws the 900x1600 mobile art at
 *   1080/1600 = 0.675, still fixed on screen, with the banner 48 px below the icon.
 *
 * A site is included only when **both** sources exist. `ffxi-gcn` is the deliberate data gap:
 * its level-1 icon capture is committed, but its label is culled at max zoom-out and no name
 * template exists anywhere in the repository, so this bridge cannot pair it. A pair needs a title
 * (a tap on an unapproved icon at level 0 is measured not to open the site), so the atlas-native
 * build (§13.3) returns the site only once its name banner is captured. That is the whole reason
 * the entry is absent here rather than a missing icon.
 *
 * The ids are the `WORLD_MAP_SITES` ids; Task 5 treats a missing catalogue id as an unknown
 * location. No I/O happens here beyond reading the committed data modules: `capturedArt` reads the
 * capture cache lazily, and everything else is already in memory.
 */
import type { Point } from '../../contracts.ts';
import type { MatchTemplate } from '../../perception/match.ts';
import { LOCATIONS } from '../../perception/locations.ts';
import { capturedArt } from '../../perception/site-art.ts';
import type { WorldMapSite } from '../../perception/worldmap-atlas.ts';
import { LABEL_ANCHORS, WORLD_MAP_SITES } from '../../perception/worldmap-atlas.ts';
import type { SiteTemplate } from './contract.ts';
import { ZOOM_LADDER } from './geometry.ts';

/** The level-1 capture matches at 1.0 on level 1, so its level-0 scale is the inverse factor. */
const ICON_SCALE_LEVEL_1_CAPTURE = 1 / ZOOM_LADDER[1];

/** The legacy art's icon occupies its upper 68.7 %; the bottom third is the label band. */
const LEGACY_ICON_FRACTION = 0.687;

/** The legacy icon art is drawn at this fraction of its native size at max zoom-out. */
const LEGACY_ICON_SCALE_AT_LEVEL_0 = 0.45;

/** The PC build draws the mobile label art at 1080/1600, and holds it fixed on screen. */
const LEGACY_LABEL_SCALE_AT_LEVEL_0 = 0.675;

/** A `LOCATIONS` label band hangs this many screen pixels below the recorded icon centre. */
const LEGACY_LABEL_RISE = 48;

const ANCHORS: ReadonlyMap<string, (typeof LABEL_ANCHORS)[number]> = new Map(
  LABEL_ANCHORS.map((anchor) => [anchor.id, anchor]),
);

interface IconSource {
  readonly template: MatchTemplate;
  readonly scaleAtLevel0: number;
}

interface NameSource {
  readonly template: MatchTemplate;
  readonly scaleAtLevel0: number;
  /** Atlas px: the banner's centre. */
  readonly atlas: Point;
}

/** The site's icon art, or null when the repository holds none. */
function iconSource(site: WorldMapSite): IconSource | null {
  const captured = capturedArt(site.id, 1);
  if (captured !== null) {
    return { template: captured.template, scaleAtLevel0: ICON_SCALE_LEVEL_1_CAPTURE };
  }
  const legacy = LOCATIONS.get(site.templateId ?? site.id);
  if (legacy === undefined) return null;
  const height = Math.round(legacy.template.height * LEGACY_ICON_FRACTION);
  const width = legacy.template.width;
  return {
    template: { width, height, gray: legacy.template.gray.slice(0, width * height) },
    scaleAtLevel0: LEGACY_ICON_SCALE_AT_LEVEL_0,
  };
}

/** The site's name banner, or null when no committed name template exists. */
function nameSource(site: WorldMapSite): NameSource | null {
  const anchor = ANCHORS.get(site.id);
  if (anchor !== undefined) {
    return {
      template: anchor.template,
      scaleAtLevel0: 1,
      atlas: {
        x: anchor.at.x + anchor.template.width / 2,
        y: anchor.at.y + anchor.template.height / 2,
      },
    };
  }
  const legacy = LOCATIONS.get(site.templateId ?? site.id);
  if (legacy?.labelBand !== undefined) {
    return {
      template: legacy.labelBand,
      scaleAtLevel0: LEGACY_LABEL_SCALE_AT_LEVEL_0,
      atlas: { x: site.x, y: site.y + LEGACY_LABEL_RISE },
    };
  }
  return null;
}

/**
 * The provisional catalogue, keyed by site id.
 *
 * Under the committed assets it returns exactly `vnh`, `city-royal` and `city-port`: each has both
 * an icon and a name banner. Every other `WORLD_MAP_SITES` row lacks one of the two sources, and
 * `ffxi-gcn` is excluded for the name gap documented above. The atlas-native build replaces this
 * function, not its signature.
 */
export function buildCatalogue(): ReadonlyMap<string, SiteTemplate> {
  const catalogue = new Map<string, SiteTemplate>();
  for (const site of WORLD_MAP_SITES) {
    const icon = iconSource(site);
    if (icon === null) continue;
    const name = nameSource(site);
    if (name === null) continue;
    catalogue.set(site.id, {
      id: site.id,
      label: site.label,
      kind: site.kind,
      iconAtlas: { x: site.x, y: site.y },
      nameAtlas: name.atlas,
      icon: icon.template,
      name: name.template,
      iconScaleAtLevel0: icon.scaleAtLevel0,
      nameScaleMode: 'fixed',
      nameScaleAtLevel0: name.scaleAtLevel0,
      entry: site.kind === 'dungeon' ? 'dungeon-select' : 'town',
      tapLevel: 1,
    });
  }
  return catalogue;
}
