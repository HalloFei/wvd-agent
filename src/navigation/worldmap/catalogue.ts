/**
 * The catalogue is anchored in the hand-made world map (operator ruling 2026-11-12).
 *
 * Every site's position and pair vector come from hand-sites.generated.ts (hand-atlas pixels).
 * Templates use the best art source available for that site:
 * - live captured level-2 art for ffxi-gcn and vnh (iconScaleAtLevel0 = 1/2.4);
 * - the legacy icon crop for city-royal (0.45);
 * - the hand-atlas crop for the other six sites (0.625 = 2.4 * 2/3 inverse, measured against the
 *   hand scale); their hand crops are saved and used directly.
 * Names are the committed screen-space banners (fixed scale 1.0) for the eight catalogued labels,
 * and the live ffxi-gcn crop for the dungeon. The hand label crop is the fallback only.
 *
 * The committed 1360x1496 site table supplies ids, labels and kinds, never positions.
 */
import type { MatchTemplate } from '../../perception/match.ts';
import { LOCATIONS } from '../../perception/locations.ts';
import { capturedArt } from '../../perception/site-art.ts';
import { LABEL_ANCHORS, siteById } from '../../perception/worldmap-atlas.ts';
import type { SiteTemplate } from './contract.ts';
import { ZOOM_LADDER } from './geometry.ts';
import {
  HAND_SITES, HAND_TO_LEVEL0, handRingRadiusAtLevel0, handToLevel0, type HandSite,
} from './hand-sites.ts';
import { FFXI_GCN_LIVE_LABEL } from './live-labels.ts';

const ICON_SCALE_LEVEL_2_CAPTURE = 1 / ZOOM_LADDER[2];
const LEGACY_ICON_FRACTION = 0.687;
const LEGACY_ICON_SCALE_AT_LEVEL_0 = 0.45;
const HAND_NAME_SCALE_AT_LEVEL_0 = 1.5;

const ANCHORS: ReadonlyMap<string, (typeof LABEL_ANCHORS)[number]> = new Map(
  LABEL_ANCHORS.map((anchor) => [anchor.id, anchor]),
);

interface ArtSource {
  readonly icon: MatchTemplate;
  readonly iconScaleAtLevel0: number;
  readonly name: MatchTemplate;
  readonly nameScaleAtLevel0: number;
}

function artFor(site: HandSite): ArtSource {
  const anchor = ANCHORS.get(site.id);
  const name = site.id === 'ffxi-gcn'
    ? FFXI_GCN_LIVE_LABEL
    : anchor?.template ?? site.nameTemplate;
  const nameScaleAtLevel0 = anchor !== undefined || site.id === 'ffxi-gcn'
    ? 1
    : HAND_NAME_SCALE_AT_LEVEL_0;

  const captured = capturedArt(site.id, 2);
  if (captured !== null) {
    return {
      icon: captured.template,
      iconScaleAtLevel0: ICON_SCALE_LEVEL_2_CAPTURE,
      name,
      nameScaleAtLevel0,
    };
  }
  const legacy = LOCATIONS.get(site.id);
  if (legacy !== undefined) {
    const height = Math.round(legacy.template.height * LEGACY_ICON_FRACTION);
    const width = legacy.template.width;
    return {
      icon: { width, height, gray: legacy.template.gray.slice(0, width * height) },
      iconScaleAtLevel0: LEGACY_ICON_SCALE_AT_LEVEL_0,
      name,
      nameScaleAtLevel0,
    };
  }
  return {
    icon: site.iconTemplate,
    iconScaleAtLevel0: HAND_TO_LEVEL0,
    name,
    nameScaleAtLevel0,
  };
}

function fromHandSite(site: HandSite): SiteTemplate | null {
  const worldSite = siteById(site.id);
  if (worldSite === null) return null;
  const art = artFor(site);
  return {
    id: site.id,
    label: worldSite.label,
    kind: worldSite.kind,
    iconAtlas: handToLevel0(site.icon),
    nameAtlas: handToLevel0(site.name),
    icon: art.icon,
    name: art.name,
    iconScaleAtLevel0: art.iconScaleAtLevel0,
    nameScaleMode: 'fixed',
    nameScaleAtLevel0: art.nameScaleAtLevel0,
    pairOffsetMode: 'scales',
    entry: worldSite.kind === 'dungeon' ? 'dungeon-select' : 'town',
    siteRadiusAtLevel0: handRingRadiusAtLevel0(site),
    tapLevel: 2,
  };
}

/** The hand-atlas-authority catalogue, keyed by site id. */
export function buildCatalogue(): ReadonlyMap<string, SiteTemplate> {
  const catalogue = new Map<string, SiteTemplate>();
  for (const site of HAND_SITES) {
    const entry = fromHandSite(site);
    if (entry !== null) catalogue.set(entry.id, entry);
  }
  return catalogue;
}
