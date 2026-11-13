/**
 * The travel session driver: observe, decide, execute, repeat (spec §7.3, §12.2; plan Task 4).
 *
 * This is the Phase-1 adapter around Task 3's pure reducer. One pass is:
 *
 *   observeNext()  a fresh capture, decoded; the screen read; the target's pair detected; the pose
 *                  built from the pair's icon and measured level (the real pipeline), or — in a test
 *                  — the view the env's perceive seam answers (no image fixture, no game process).
 *   next(view)     the reducer's one decision, with the state it must carry forward.
 *   execute(op)    Task 4's OpExecutor: the one primitive, its settle, progress and the event line.
 *
 * The loop is bounded by the reducer's own 90 s budget on the frame clock (view.atMs), and by the
 * abort signal checked before every op. Failure is a value: every exit is a NavOutcome.
 *
 * The environment is deliberately the session's, not the World's: it names the actuator, the capture,
 * the screen reader, the clock and the three observers, and nothing that only the World owns (focus,
 * the stored atlas, the navigator switch). `createNavigationEnv` is the one builder the dispatcher
 * uses; its clock defaults to performance.now, the domain of Frame.atMs (contracts §1).
 */
import type { Actuator, Frame, Observation, RgbaImage, ScreenId } from '../../contracts.ts';
import type {
  Landmark, NavFailure, NavOutcome, PairMatch, Pose, SessionState, SiteTemplate, WorldMapView,
} from './contract.ts';
import { localiseView, worldMapAtlasFull } from '../../perception/map-localiser.ts';
import { findSitesById, ICON_FLOOR } from '../../perception/site-finder.ts';
import { WORLD_MAP_SITES } from '../../perception/worldmap-atlas.ts';
import { buildCatalogue } from './catalogue.ts';
import { detectLandmarks, detectTarget, measureFrameLevel } from './detect.ts';
import { MAP_STRIP, factorOf, levelForScale, tapAreaRect, type ZoomLevel } from './geometry.ts';
import { HAND_TO_LEVEL0 } from './hand-sites.ts';
import { OpExecutor } from './execute.ts';
import { createSessionState, next, type Step } from './machine.ts';

/**
 * The house capture policy (contracts §5, the World's `captureAndObserve` and the task runner's
 * screen scan): three attempts, 200 ms apart. The engine answers `stale-frame` while its worker
 * recovers and a warming child misses a frame; one such reply already ended a live exit
 * (2026-11-02), so a session travel never lets a single capture failure end it.
 */
const CAPTURE_ATTEMPTS = 3;
const CAPTURE_RETRY_MS = 200;

/** What the session needs from the caller. `perceive` is the test seam; production omits it. */
export interface TravelEnv {
  readonly actuator: Actuator;
  readonly capture: () => Promise<Frame>;
  readonly observe: (frame: Frame) => Promise<Observation>;
  readonly sleep: (ms: number) => Promise<void>;
  /** The frame clock: Frame.atMs is performance.now (contracts §1). */
  readonly now: () => number;
  readonly abort?: AbortSignal;
  readonly log?: (line: string) => void;
  readonly progress?: () => void;
  /** The engine's client rect; the session refuses any size but 1920x1080 (§12.5). */
  readonly clientSize?: { readonly width: number; readonly height: number };
  /**
   * The test seam: replaces the detect+geometry half of observeNext with a scripted view.
   * `screen` is what the real screen reader answered for `frame`, so a fake still drives the
   * reducer's screen gate. Production omits it.
   */
  readonly perceive?: (frame: Frame, screen: ScreenId) => Promise<WorldMapView>;
}

/** The builder's input: the session environment except the defaults it supplies. */
export type TravelDeps = Omit<TravelEnv, 'now' | 'clientSize' | 'perceive'> & {
  readonly now?: () => number;
};

/**
 * The one navigation-env builder (plan Task 5): the caller names the collaborators it has and gets
 * the session's environment back. The clock default is the frame clock, never the wall clock — the
 * reducer compares `view.atMs` with `startedAtMs`, so a different domain would silently disable
 * the budget.
 */
export function createNavigationEnv(deps: TravelDeps): TravelEnv {
  return { ...deps, now: deps.now ?? (() => performance.now()) };
}

/** The session's public shape: the live state, and the two calls a driver makes. */
export interface TravelSession {
  readonly state: SessionState;
  observeNext(): Promise<WorldMapView>;
  next(view: WorldMapView): Step;
}

/** A fresh session for one target, purpose and environment. State is created on env.now(). */
export function createTravelSession(
  target: SiteTemplate,
  purpose: 'entry' | 'leave' | 'orient',
  env: TravelEnv,
): TravelSession {
  return new Session(target, purpose, env);
}

class Session implements TravelSession {
  readonly #env: TravelEnv;
  #state: SessionState;

  constructor(target: SiteTemplate, purpose: 'entry' | 'leave' | 'orient', env: TravelEnv) {
    this.#env = env;
    this.#state = createSessionState(target, purpose, env.now());
  }

  get state(): SessionState {
    return this.#state;
  }

  /**
   * One observation. Capture, decode and the screen read always run, because the screen gate is the
   * reducer's own rule (§8.8); with no perceive seam, a worldmap frame is then detected and posed.
   */
  async observeNext(): Promise<WorldMapView> {
    const captured = await this.#captureAndObserve();
    const frame = captured.frame;
    const image = captured.image;
    const screen = captured.observation.screen;
    // A site icon/name on the frame is the world map, even when the screen classifier missed it (a
    // map-opening fade once read as inn-rest). This is the map's own high-recall evidence; it runs
    // only when the screen is not already the map.
    const effectiveScreen = screen === 'worldmap'
      || (this.#state.attempts.taps === 0 && siteEvidence(image, this.#state.target))
      ? 'worldmap'
      : screen;
    if (this.#env.perceive !== undefined) return this.#env.perceive(frame, effectiveScreen);
    if (effectiveScreen !== 'worldmap') {
      return {
        atMs: frame.atMs,
        screen: effectiveScreen,
        image,
        // A frame that is not the map measures no level; the last state's belief is not evidence.
        level: null,
        pose: null,
        target: null,
        landmarks: [],
        tapArea: tapAreaRect(),
      };
    }
    const target = this.#state.target;
    // The frame is the authority (§8.5): never pin detection to the last measured level. Since the
    // canonicalization presses a zoom key from an unknown rung, a hinted search would make exactly
    // the frame that proves the new level the one the detector refuses to read.
    //
    // The measure runs first and its answer is the only hint detection may take: a pair the previous
    // frame measured is not evidence for this one. It also prices the read — the whole-strip scan is
    // cheap, while searching the icon window at three rungs pays the largest scale every frame. With
    // no measurable icon the frame holds no pair either (a pair needs an icon), so detection is
    // skipped rather than spending a hintless sweep to prove the same thing.
    const sites = sitesFor(target);
    const measured = measureFrameLevel(image, sites);
    const pair = measured === null ? null : detectTarget(image, target, { levelHint: measured });
    let level = pair?.level ?? measured;
    // With no target pair, a catalogue icon still proves the level and anchors the pose (§9.2). The
    // target's own icon is in `sites`, so a culled banner cannot hide a visible target either.
    let landmarks = pair === null && level !== null ? detectLandmarks(image, sites, level) : [];
    let pose = pair !== null ? poseFromPair(target, pair) : poseFromLandmarks(landmarks, level);

    // A level-2 view can contain none of the three catalogue icons (the map opens on empty
    // parchment). Canonicalization still needs the frame's level and pose, so fall back to the
    // hand-atlas localiser: it reads the map texture itself, no icon required. This is also the
    // hand-atlas-authority path for an off-screen target before any landmark is in view.
    if (level === null) {
      const registered = poseFromLocaliser(image);
      if (registered !== null) {
        level = registered.level;
        pose = registered.pose;
        landmarks = [];
      }
    }

    return {
      atMs: frame.atMs,
      screen: effectiveScreen,
      image,
      level,
      pose,
      target: pair,
      landmarks,
      tapArea: tapAreaRect(),
    };
  }

  /**
   * One observation's input half under the house capture policy (§5): three attempts, 200 ms apart,
   * with the abort checked between attempts. Capture, decode and the screen read are one attempt —
   * a stale frame can surface in any of them — and only the third failure propagates to the caller,
   * exactly as a single one used to. A stop between attempts rethrows the last I/O failure rather
   * than spending another 200 ms on a dead child.
   */
  async #captureAndObserve(): Promise<{ frame: Frame; image: RgbaImage; observation: Observation }> {
    let failure: unknown = null;
    for (let attempt = 0; attempt < CAPTURE_ATTEMPTS; attempt += 1) {
      if (attempt > 0 && this.#env.abort?.aborted === true) break;
      try {
        const frame = await this.#env.capture();
        const image = await frame.toRgba();
        const observation = await this.#env.observe(frame);
        return { frame, image, observation };
      } catch (error) {
        failure = error;
        await this.#env.sleep(CAPTURE_RETRY_MS);
      }
    }
    throw failure instanceof Error ? failure : new Error(String(failure));
  }

  next(view: WorldMapView): Step {
    const step = next(this.#state, view);
    this.#state = step.state;
    return step;
  }
}

/**
 * The pose the hand-atlas localiser proves when no catalogue icon is in the frame. The localiser
 * works in hand-atlas pixels and reports its factor in screen px per hand px; divide by the
 * hand-to-level-0 calibration to get the game ladder factor, then convert the origin the same way.
 * Null when the texture cannot be registered or its factor does not name one of the three rungs.
 */
function poseFromLocaliser(image: RgbaImage): { level: ZoomLevel; pose: Pose } | null {
  let registered;
  try {
    registered = localiseView(image, worldMapAtlasFull(), { minScore: 0.5 });
  } catch {
    return null;
  }
  if (registered === null) return null;
  const level = levelForScale(registered.factor / HAND_TO_LEVEL0);
  if (level === null) return null;
  return {
    level,
    pose: {
      origin: {
        x: registered.origin.x * HAND_TO_LEVEL0,
        y: registered.origin.y * HAND_TO_LEVEL0,
      },
      level,
      factor: factorOf(level),
      score: registered.score,
      by: 'registration',
    },
  };
}

/**
 * The sites one frame is read against: the target first, then the production catalogue. The target
 * leads so its own template is always searched, even when its id is not a catalogue id (the atlas-
 * native catalogue build replaces the map, not this order); a duplicate id is skipped once.
 */
function sitesFor(target: SiteTemplate): SiteTemplate[] {
  const sites: SiteTemplate[] = [target];
  for (const site of buildCatalogue().values()) {
    if (site.id !== target.id) sites.push(site);
  }
  return sites;
}

/**
 * Does the frame carry any catalogued site icon? A site's own icon is map-space art and is the
 * strongest map evidence available: it survives a fade that defeats the black-pillar structural gate
 * and it cannot appear on an inn-rest screen. The caller's target is searched first, then every
 * template-backed catalogue site; the wide scale bank covers all three zoom levels because the
 * screen classifier has not told us the level (that is what this check is rescuing).
 */
const SITE_EVIDENCE_SCALES = [0.6, 0.67, 0.75, 0.83, 0.9, 0.98, 1.08, 1.21, 1.3] as const;

function siteEvidence(image: RgbaImage, target: SiteTemplate): boolean {
  if (image.width !== 1_920 || image.height !== 1_080) return false;
  const ids: string[] = [target.id];
  for (const site of WORLD_MAP_SITES) {
    if (site.templateId !== undefined) ids.push(site.templateId);
  }
  const found = findSitesById(image, [...new Set(ids)], {
    strip: MAP_STRIP,
    iconScales: SITE_EVIDENCE_SCALES,
    wantTitle: false,
    minIconScore: ICON_FLOOR,
  });
  return found.length > 0;
}

/**
 * The pose a landmark proves, by the pair's own inversion (§10.2): P = iconAtlas − (at −
 * stripOrigin) / factor. The best-scoring landmark wins. Null with no landmark at the measured
 * level; the reducer converts P to q when it needs the max-out offset.
 */
function poseFromLandmarks(landmarks: readonly Landmark[], level: ZoomLevel | null): Pose | null {
  if (level === null) return null;
  let best: Landmark | null = null;
  for (const landmark of landmarks) {
    if (landmark.level !== level) continue;
    if (best === null || landmark.score > best.score) best = landmark;
  }
  if (best === null) return null;
  const factor = factorOf(level);
  return {
    origin: {
      x: best.atlas.x - (best.at.x - MAP_STRIP.x) / factor,
      y: best.atlas.y - (best.at.y - MAP_STRIP.y) / factor,
    },
    level,
    factor,
    score: best.score,
    by: 'landmark',
  };
}

/**
 * The pose a matched pair proves (spec §10.2): P = iconAtlas − (icon.at − stripOrigin) / factor, with
 * the level the icon's own scale measured. Null when the pair has no icon or no measured level; the
 * reducer converts P to q (= origin − C·(1 − 1/f)) when it needs the max-out offset.
 */
export function poseFromPair(target: SiteTemplate, pair: PairMatch): Pose | null {
  if (pair.icon === null || pair.level === null) return null;
  const factor = factorOf(pair.level);
  return {
    origin: {
      x: target.iconAtlas.x - (pair.icon.at.x - MAP_STRIP.x) / factor,
      y: target.iconAtlas.y - (pair.icon.at.y - MAP_STRIP.y) / factor,
    },
    level: pair.level,
    factor,
    score: pair.icon.score,
    by: 'pair',
  };
}

/**
 * Run one travel session to its outcome (spec §12.2's Phase-1 loop).
 *
 * The reducer checks the 90 s budget from each view's own clock; this driver only enforces the two
 * things a reducer cannot: the client-size guard before the first input, and the abort signal
 * between ops. Every executed op reports progress and one event line (the executor's job), so the
 * World's stall clock can see a travel that is still working.
 */
export async function runTravel(
  target: SiteTemplate,
  env: TravelEnv,
  purpose: 'entry' | 'leave' | 'orient',
): Promise<NavOutcome> {
  if (env.clientSize !== undefined && (env.clientSize.width !== 1_920 || env.clientSize.height !== 1_080)) {
    return {
      ok: false,
      reason: 'unsupported-resolution',
      state: 'ensure-map',
      detail: 'client ' + env.clientSize.width + 'x' + env.clientSize.height + '; the map needs 1920x1080',
      ops: 0,
      ms: 0,
    };
  }
  const session = createTravelSession(target, purpose, env);
  const executor = new OpExecutor(env);
  // A function call, not an inline comparison: the signal changes across the loop's awaits, so a
  // second inline check would be narrowed away by the first.
  const stopped = (): boolean => env.abort?.aborted === true;
  let phase: SessionState['phase'] = session.state.phase;

  for (;;) {
    if (stopped()) {
      return failure('cancelled', session.state, env.now() - session.state.startedAtMs);
    }
    const view = await session.observeNext();
    const step = session.next(view);
    if (step.state.phase !== phase) {
      phase = step.state.phase;
      env.log?.('wvd: nav state ' + phase + ' at ' + Math.round(view.atMs) + 'ms — ' + step.state.lastEvidence);
    }
    const decision = step.decision;
    if (decision.kind !== 'op') {
      env.log?.(outcomeLine(decision.outcome));
      return decision.outcome;
    }
    const result = await executor.execute(decision.op);
    if (!result.ok) {
      const elapsed = view.atMs - step.state.startedAtMs;
      // A stop that landed inside the op is a cancellation, not a refused input (§12.5).
      if (stopped()) return failure('cancelled', step.state, elapsed);
      const detail = result.detail === undefined ? result.reason : result.reason + ': ' + result.detail;
      return failure('input-refused', step.state, elapsed, detail);
    }
  }
}

function failure(
  reason: NavFailure,
  state: SessionState,
  ms: number,
  detail?: string,
): NavOutcome {
  const outcome: NavOutcome = {
    ok: false,
    reason,
    state: state.phase,
    ops: state.attempts.taps + state.attempts.drags + state.attempts.zoomPresses,
    ms: Math.max(0, ms),
  };
  return detail === undefined ? outcome : { ...outcome, detail };
}

/** The outcome as the console log's last line (§12.4): the failure names its state and detail. */
function outcomeLine(outcome: NavOutcome): string {
  if (outcome.ok) {
    const entered = outcome.entered === undefined ? '' : ' to ' + outcome.entered;
    return 'wvd: nav outcome entered' + entered + ' (' + outcome.ops + ' ops, ' + Math.round(outcome.ms) + 'ms)';
  }
  const detail = outcome.detail === undefined ? '' : ' — ' + outcome.detail;
  return 'wvd: nav outcome ' + outcome.reason + ' in ' + outcome.state
    + ' (' + outcome.ops + ' ops, ' + Math.round(outcome.ms) + 'ms)' + detail;
}
