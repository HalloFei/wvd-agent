/**
 * The world-map navigation module's contracts (spec §7.2-§7.3, §8.3).
 *
 * Declarations only: no I/O, no behaviour, no clock. Every later task of the redesign imports these
 * names, so a change here is a change to the module's seam. The spaces and conversions they are
 * expressed in are `geometry.ts` — the single convention of §10; nothing else computes a pose.
 *
 * The seam's two rules are visible in the types: a target tap is only ever the matched icon's point
 * (I1, I9 — `PairMatch.tapPoint`, never a projected atlas point), and a failure is a value
 * (`NavOutcome` with a closed `NavFailure`), never a throw.
 */
import type { RgbaImage, PixelRect, Point, ScreenId } from '../../contracts.ts';
import type { MatchTemplate } from '../../perception/match.ts';
import type { MapContent, ZoomLevel } from './geometry.ts';

/** One atlas coordinate system, documented in §10. Atlas px, origin = atlas content top-left. */
export interface Pose {
  /** The atlas point drawn at MAP_STRIP's top-left corner (P in §10). */
  origin: Point;
  level: ZoomLevel;
  /** Measured factor of the level: 1, 1.52 or 2.4 (refined ±4 %). */
  factor: number;
  /** 0..1. Evidence quality, for logs and for choosing a prior, never for a tap. */
  score: number;
  by: 'pair' | 'landmark' | 'registration';
}

/** The target's evidence in one frame. tapPoint is non-null only when identity is proven. */
export interface PairMatch {
  icon: { at: Point; score: number; scale: number } | null;
  name: { at: Point; score: number } | null;
  tapPoint: Point | null;
  confidence: number;
  /** The level inferred from the icon scale, when the icon matched. */
  level: ZoomLevel | null;
}

/** Another catalogued site seen in the frame: an extra anchor for the pose and the coverage walk. */
export interface Landmark {
  id: string;
  /** The atlas coordinate of the site's icon; the detection supplies the screen point. */
  atlas: Point;
  at: Point;
  score: number;
  level: ZoomLevel | null;
}

/** One observed frame, decoded, with everything the machine may decide from. */
export interface WorldMapView {
  atMs: number;
  /** The screen reader's answer; 'worldmap' is required for every navigation decision. */
  screen: ScreenId;
  image: RgbaImage;
  /** The level read from the frame (icon scale or a landmark pair), null when unknown. */
  level: ZoomLevel | null;
  pose: Pose | null;
  target: PairMatch | null;
  /** Other catalogued sites seen: extra anchors for pose and for the coverage walk. */
  landmarks: Landmark[];
  /** The frame region a tap may use (parchment, clear of HUD and the pillars): tapAreaRect(). */
  tapArea: PixelRect;
}

/** The small verified operations the session is allowed to emit (§9.8). */
export type NavOp =
  | { kind: 'drag'; from: Point; to: Point; durationMs: number; purpose: 'pan' | 'centre' }
  | { kind: 'key'; scan: number; holdMs: number; purpose: 'zoom-in' | 'zoom-out' | 'wake' }
  | { kind: 'tap'; at: Point; purpose: 'target' }
  | { kind: 'wait'; ms: number; reason: string };

/** An op with the settle it is allowed and the postcondition the next view must show. */
export interface NavOpEnvelope {
  op: NavOp;
  /** Time the game gets to settle before the next capture. Data, so tests can zero it. */
  settleMs: number;
  /** What the next view must show for this op to count as landed (§9). */
  expect: NavExpectation;
}

export type NavExpectation =
  | { kind: 'screen'; oneOf: ScreenId[] }
  | { kind: 'target-found' }
  | { kind: 'view-changed'; minPx: number }
  | { kind: 'level-changed'; level: ZoomLevel }
  | { kind: 'none' };

export type NavState =
  | 'ensure-map' | 'seek' | 'plan-view' | 'set-level' | 'pan'
  | 'confirm' | 'tap' | 'tap-retry' | 'left' | 'done' | 'failed';

/** The closed failure union (§11); the World maps each onto TravelOutcome at the seam. */
export type NavFailure =
  | 'world-map-not-open' | 'not-found' | 'target-not-confirmed' | 'input-refused'
  | 'input-ignored' | 'unexpected-arrival' | 'unsupported-resolution'
  | 'cancelled' | 'budget';

export type NavOutcome =
  | { ok: true; entered?: 'town' | 'dungeon-select'; alreadyPastEntry?: true; ops: number; ms: number }
  | { ok: false; reason: NavFailure; state: NavState; detail?: string; ops: number; ms: number };

/**
 * One catalogue entry, generated from the validated atlas (§8.3, §13.3): the site's icon and name
 * templates, where they sit on the atlas, and what the next travel step must do on arrival.
 */
export interface SiteTemplate {
  id: string;
  label: string;                      // 北穿幽冥城
  /** The same union as `SiteKind` in worldmap-atlas.ts, which the catalogue is built from. */
  kind: 'city' | 'village' | 'dungeon' | 'trial' | 'shrine' | 'region' | 'ruin';
  /** Atlas px: the icon's centre as drawn at level 0. */
  iconAtlas: Point;
  /** Atlas px: the name banner's centre as drawn. Its art is screen-size (level-invariant). */
  nameAtlas: Point;
  /** Grayscale crops from the validated atlas, level-0 rendering. */
  icon: MatchTemplate;
  name: MatchTemplate;
  /**
   * The scale at which `icon` matches the game's **level-0** rendering: 1 for an atlas-native crop,
   * 1 / 1.52 for art captured at level 1 (§8.3, §13.3). The detector matches it at
   * `factor(L) * iconScaleAtLevel0` (±4 %) and reports the level from `scale / iconScaleAtLevel0`.
   */
  iconScaleAtLevel0: number;
  /**
   * M4's model for the name art's drawn size: `'fixed'` = screen-size at every level (match scale
   * `nameScaleAtLevel0`), `'scales'` = scaled with the ladder (match scale
   * `nameScaleAtLevel0 * factor(L)`). The pair offset follows the same two models; M4 chooses.
   */
  nameScaleMode: 'fixed' | 'scales';
  /** The scale at which `name` matches the game's level-0 rendering, under `nameScaleMode`. */
  nameScaleAtLevel0: number;
  /**
   * How the label-to-icon vector moves with zoom: `'fixed'` = screen-fixed rise (default, the legacy
   * model), `'scales'` = both anchors are map-pinned, so the vector is `factor(L) * atlas delta`.
   * The hand-atlas entries use `'scales'`; `nameScaleMode` keeps describing the name art's own size.
   */
  pairOffsetMode?: 'fixed' | 'scales';
  /** town or dungeon-select; the next travel step selects the floor row. */
  entry: 'town' | 'dungeon-select';
  /**
   * Atlas px radius at level 0 of the site's hit/selection circle. The same circle, centred on the
   * detected icon, is the icon-search region and the tap region; the tap point is the icon centre,
   * so the tap offset is zero. Absent means the legacy ±60 px search window and a point tap.
   */
  siteRadiusAtLevel0?: number;
  /**
   * The level the site is tapped at; default 2 (max-in). All hand-atlas sites tap there.
   */
  tapLevel?: ZoomLevel;
}

/** Everything the machine must remember between views. Phase 2 persists this across ticks. */
export interface SessionState {
  phase: NavState;
  target: SiteTemplate;
  purpose: 'entry' | 'leave' | 'orient';
  startedAtMs: number;
  budgetMs: number;
  level: ZoomLevel | null;              // last measured level; null = unknown
  /** Which key lowers the zoom when the nominal mapping proved inverted ('e-lowers' = E lowers); null = nominal. */
  keyDirection: 'q-lowers' | 'e-lowers' | null;
  gain: { x: number; y: number };       // measured pan gain, per axis
  q: Point | null;                      // last known level-0 offset (P - C(1 - 1/f))
  coverage: { visited: string[]; signature: string | null };
  attempts: { taps: number; drags: number; zoomPresses: number };
  lastEvidence: string;
  /**
   * The atlas bounds the coverage grid and the level-0 placement are computed against. Optional so
   * a caller may override the committed atlas; absent means the committed atlas (Task 3).
   */
  content?: MapContent;
  /** When the present logical stage began on the view clock (`view.atMs`), for §9.7's ceilings. */
  phaseAtMs?: number;
  /**
   * The planner's in-flight level goal (Task 3): `level` is the level a key op is driving at,
   * `from` the measured level when that press was emitted, and `presses` the presses spent on
   * the goal. The spec's §7.2 declarations are otherwise unchanged.
   */
  plan?: { level: ZoomLevel | null; from: ZoomLevel | null; presses: number };
  /**
   * Consecutive non-worldmap observations seen before any target tap. A transition or a transient
   * classifier miss is re-read rather than being an arrival; after a small bound it is the failure.
   */
  screenWaits?: number;
}

/** What the reducer returns: one op, or a terminal outcome, and never both. */
export type Decision =
  | { kind: 'op'; op: NavOpEnvelope }
  | { kind: 'done'; outcome: NavOutcome }
  | { kind: 'failed'; outcome: NavOutcome };
