/**
 * The catalogue bridge, now anchored in the hand-made atlas (operator ruling, 2026-11-12).
 *
 * The hand atlas (testdata/worldmap/2026-11-11-level2-hand/world-map.jpg, 2108x1988) is the
 * navigation authority: positions come from hand-sites.ts and are converted to level-0 planner
 * units by the localiser calibration. The committed 1360x1496 site table is no longer used for
 * positions.
 *
 * Templates stay live-screen art (the game's own rendering), because the hand atlas is a composite
 * and the label/icon art has a screen-space size:
 * - icon: captured level-2 art when present (iconScaleAtLevel0 = 1/2.4), else level-1 capture
 *   (1/1.52), else the legacy icon crop (0.45);
 * - name: the live ffxi-gcn crop for the dungeon, else a committed LABEL_ANCHORS banner
 *   (screen-fixed, scale 1.0). The label's centre is map-anchored, so pairOffsetMode is 'scales'.
 *
 * Only the live task's three targets are in this first hand-authority catalogue:
 * city-royal, ffxi-gcn, vnh. The other sites need hand-atlas annotations before they join.
 */
import type { MatchTemplate } from '../../perception/match.ts';
import { LOCATIONS } from '../../perception/locations.ts';
import { capturedArt } from '../../perception/site-art.ts';
import { LABEL_ANCHORS, siteById } from '../../perception/worldmap-atlas.ts';
import type { SiteTemplate } from './contract.ts';
import { ZOOM_LADDER } from './geometry.ts';
import {
  HAND_SITES, handRingRadiusAtLevel0, handToLevel0, type HandSite,
} from './hand-sites.ts';
import { FFXI_GCN_LIVE_LABEL } from './live-labels.ts';

const ICON_SCALE_LEVEL_2_CAPTURE = 1 / ZOOM_LADDER[2];
const ICON_SCALE_LEVEL_1_CAPTURE = 1 / ZOOM_LADDER[1];
const LEGACY_ICON_FRACTION = 0.687;
const LEGACY_ICON_SCALE_AT_LEVEL_0 = 0.45;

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
}

function iconSource(id: string): IconSource | null {
  const level2 = capturedArt(id, 2);
  if (level2 !== null) {
    return { template: level2.template, scaleAtLevel0: ICON_SCALE_LEVEL_2_CAPTURE };
  }
  const level1 = capturedArt(id, 1);
  if (level1 !== null) {
    return { template: level1.template, scaleAtLevel0: ICON_SCALE_LEVEL_1_CAPTURE };
  }
  const legacy = LOCATIONS.get(id);
  if (legacy === undefined) return null;
  const height = Math.round(legacy.template.height * LEGACY_ICON_FRACTION);
  const width = legacy.template.width;
  return {
    template: { width, height, gray: legacy.template.gray.slice(0, width * height) },
    scaleAtLevel0: LEGACY_ICON_SCALE_AT_LEVEL_0,
  };
}

function nameSource(id: string): NameSource | null {
  if (id === 'ffxi-gcn') {
    return { template: FFXI_GCN_LIVE_LABEL, scaleAtLevel0: 1 };
  }
  const anchor = ANCHORS.get(id);
  if (anchor !== undefined) return { template: anchor.template, scaleAtLevel0: 1 };
  return null;
}

function fromHandSite(site: HandSite): SiteTemplate | null {
  const worldSite = siteById(site.id);
  if (worldSite === null) return null;
  const icon = iconSource(site.id);
  const name = nameSource(site.id);
  if (icon === null || name === null) return null;
  return {
    id: site.id,
    label: worldSite.label,
    kind: worldSite.kind,
    iconAtlas: handToLevel0(site.icon),
    nameAtlas: handToLevel0(site.name),
    icon: icon.template,
    name: name.template,
    iconScaleAtLevel0: icon.scaleAtLevel0,
    nameScaleMode: 'fixed',
    nameScaleAtLevel0: name.scaleAtLevel0,
    pairOffsetMode: 'scales',
    entry: worldSite.kind === 'dungeon' ? 'dungeon-select' : 'town',
    siteRadiusAtLevel0: handRingRadiusAtLevel0(site),
    tapLevel: 1,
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
