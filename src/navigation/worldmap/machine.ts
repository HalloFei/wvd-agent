/**
 * The world-map travel state machine (spec §7.3, §9): a pure reducer.
 *
 * `next(state, view)` returns the next state and exactly one decision — an op envelope, or a
 * terminal outcome — and never mutates the state it is given. Time comes only from `view.atMs`;
 * there is no actuator, no sleep and no I/O here. The caller (Task 4's session) observes, asks for
 * one decision, executes it, observes again, and hands the next view back.
 *
 * The stages are §9's, one observation apart:
 *
 *   ensure-map (wait for the map, then canonicalize the zoom)
 *     -> seek (detect, or cover the map at level 0) -> set-level / pan / confirm
 *     -> tap -> tap-retry -> left -> done | failed
 *
 * `phase` names the logical stage; `lastEvidence` names the op already issued and any progress
 * marker, because the contract has no in-flight field (the brief allows these explicit markers).
 * The canonicalization is §8.5's: three zoom-in presses from any start saturate at max-in, the
 * measured icon scale proves it, and one step out reaches the default tap level 1.
 */
import type { Point } from '../../contracts.ts';
import type {
  Decision, NavFailure, NavOpEnvelope, NavOutcome, NavState, PairMatch, SessionState, SiteTemplate,
  WorldMapView,
} from './contract.ts';
import { ZOOM_KEYS, projectionAtLevel, qFromOrigin, screenOf, type ZoomLevel } from './geometry.ts';
import {
  BOUNDARY_SNAP_PX, MAP_CONTENT, arrivalScreensFor, boundaryAxes, cellKey, chooseNextCell,
  coverageGrid, currentLevel, currentQOf, distanceBetween, dragBetween, dragEnvelope, dragVector,
  keyEnvelope, nearestGridCell, near, pairTapPoint, placementQ, placementQAtLevel, pointInRect,
  qWindow, tapEnvelope, tapLevelOf, viewSignature, waitEnvelope,
} from './plan.ts';

/** One step of the reducer: the state to persist, and the single decision for this view. */
export type Step = { state: SessionState; decision: Decision };

const DEFAULT_BUDGET_MS = 90_000;
/** §8.5: the ladder has three rungs, so three zoom-ins saturate from any start. */
const SATURATION_PRESSES = 3;
/** §9.5: at most three presses per SET_LEVEL goal. */
const MAX_LEVEL_PRESSES = 3;
/** §9.2: at most twelve drags in the SEEK walk. */
const MAX_SEEK_DRAGS = 12;
/** §9.2: the north-west clamp costs at most four drags. */
const MAX_NORTHWEST_DRAGS = 4;
const LEAVE_POLL_MS = 6_000;
const MAP_WAIT_MS = 500;
const LOADING_WAIT_MS = 500;
const NO_MOVE_PX = 2;
const CENTRE_CEILING_MS = 6_000;
/** Pre-tap non-worldmap observations re-read before the reducer calls it an unexpected arrival. */
const MAX_SCREEN_WAITS = 3;

/** §9.7's phase ceilings. They are ceilings inside the one 90 s global budget, not reservations. */
const PHASE_CEILINGS: Partial<Record<NavState, number>> = {
  'ensure-map': 15_000,
  seek: 45_000,
  'set-level': 6_000,
  pan: 45_000,
  confirm: 20_000,
  // The tap is followed by a game load, not a settle: a Dungeon Select entry measured 20 s on
  // 2026-11-13, then 60 s on the next live retry. The phase ceiling sits above that load; the 90 s
  // global budget is still the bound on the whole travel.
  tap: 75_000,
  'tap-retry': 75_000,
  left: 8_000,
};

/**
 * A fresh session. The map is not assumed open: the first worldmap view starts §8.5's
 * canonicalization.
 */
export function createSessionState(
  target: SiteTemplate,
  purpose: SessionState['purpose'],
  now: number,
  budgetMs = DEFAULT_BUDGET_MS,
): SessionState {
  return {
    phase: 'ensure-map',
    target,
    purpose,
    startedAtMs: now,
    budgetMs,
    level: null,
    keyDirection: null,
    gain: { x: 1, y: 1 },
    q: null,
    coverage: { visited: [], signature: null },
    attempts: { taps: 0, drags: 0, zoomPresses: 0 },
    lastEvidence: 'created',
    content: MAP_CONTENT,
    phaseAtMs: now,
    plan: { level: null, from: null, presses: 0 },
    screenWaits: 0,
  };
}

/** The pure reducer: one observation in, the next state and one decision out. */
export function next(state: SessionState, view: WorldMapView): Step {
  const elapsed = view.atMs - state.startedAtMs;
  if (elapsed > state.budgetMs) {
    return failStep(state, view, 'budget', 'global budget ' + state.budgetMs + ' ms exceeded at ' + elapsed + ' ms');
  }
  const ceiling = ceilingOf(state);
  if (ceiling !== null) {
    const phaseElapsed = view.atMs - (state.phaseAtMs ?? state.startedAtMs);
    if (phaseElapsed > ceiling) {
      return failStep(
        state,
        view,
        'budget',
        'phase ' + state.phase + ' ceiling ' + ceiling + ' ms exceeded at ' + phaseElapsed + ' ms',
      );
    }
  }

  // A map frame that comes back after a mismatch ends the mismatch episode.
  if (view.screen === 'worldmap' && state.screenWaits !== undefined) {
    state = { ...state, screenWaits: 0 };
  }

  // §8.8: the world map must be the frame's screen. Before any tap, a different screen is a wait
  // only while ENSURE_MAP; otherwise the map left without a target tap (unexpected-arrival). After
  // a target tap it is the arrival to classify (LEFT). A single transient misread before any tap is
  // re-read a small, bounded number of times instead of killing the travel: the map can be misnamed
  // during its opening fade, and a pan/key cannot itself leave the world map.
  if (view.screen !== 'worldmap') {
    if (state.attempts.taps > 0 || state.phase === 'left') return arrival(state, view);
    if (state.phase === 'ensure-map') return waitForMap(state, view);
    const waits = (state.screenWaits ?? 0) + 1;
    if (waits > MAX_SCREEN_WAITS) {
      return failStep(
        { ...state, screenWaits: waits },
        view,
        'unexpected-arrival',
        'screen stayed ' + view.screen + ' for ' + waits + ' observations before any target tap',
      );
    }
    return opStep(
      enter({ ...state, screenWaits: waits }, state.phase, view, 'screen-wait'),
      waitEnvelope(LOADING_WAIT_MS, 'waiting for the world map before a tap', { kind: 'screen', oneOf: ['worldmap'] }),
    );
  }

  if (state.phase === 'ensure-map') {
    if (state.lastEvidence === 'canonicalize' || state.lastEvidence === 'canonical-step') {
      return canonicalResult(state, view);
    }
    return startCanonical(state, view);
  }
  if (state.phase === 'left') return arrival(state, view);
  if (state.phase === 'tap' || state.phase === 'tap-retry') return tapResult(state, view);
  if (state.phase === 'set-level') return levelResult(state, view);

  const observed = observe(state, view);
  return level2Planner(observed);
}

/* -------------------------------------------------------------------------------------------------
 * Observation and the stage helpers
 * ---------------------------------------------------------------------------------------------- */

interface Observed {
  state: SessionState;
  view: WorldMapView;
  level: ZoomLevel | null;
  poseQ: Point | null;
  /** The q this view was planned from (state.q before this observation): the no-move baseline. */
  previousQ: Point | null;
  signature: string;
}

function observe(state: SessionState, view: WorldMapView): Observed {
  const signature = viewSignature(view);
  const poseQ = view.pose !== null ? qFromOrigin(view.pose.origin, view.pose.factor) : null;
  const level = view.level ?? state.level;
  return {
    state: {
      ...state,
      level,
      q: poseQ ?? state.q,
      coverage: { ...state.coverage, signature },
    },
    view,
    level,
    poseQ,
    previousQ: state.q,
    signature,
  };
}

/** Enter a stage; the stage clock restarts when the stage actually changes. */
function enter(
  state: SessionState,
  phase: NavState,
  view: WorldMapView,
  lastEvidence: string,
): SessionState {
  const sameStage = state.phase === phase
    || (phase === 'tap-retry' && state.phase === 'tap')
    || (phase === 'tap' && state.phase === 'tap-retry');
  return {
    ...state,
    phase,
    phaseAtMs: sameStage ? state.phaseAtMs ?? view.atMs : view.atMs,
    lastEvidence,
  };
}

/**
 * Enter the pan phase's centre subtype. A coverage pan and a centre pan share the phase name, so the
 * stage clock would otherwise keep the coverage walk's start; §9.7's 6 s centre ceiling starts when
 * the centre subtype does, or a target found late in SEEK would spend its first centre view over it.
 */
function enterCentre(state: SessionState, view: WorldMapView): SessionState {
  const alreadyCentring = state.phase === 'pan' && state.lastEvidence === 'centre';
  const entered = enter(state, 'pan', view, 'centre');
  return alreadyCentring ? entered : { ...entered, phaseAtMs: view.atMs };
}

function opStep(state: SessionState, envelope: NavOpEnvelope): Step {
  return { state, decision: { kind: 'op', op: envelope } };
}

function failStep(
  state: SessionState,
  view: WorldMapView,
  reason: NavFailure,
  detail: string,
): Step {
  const outcome: NavOutcome = {
    ok: false,
    reason,
    state: state.phase,
    detail,
    ops: opCount(state),
    ms: view.atMs - state.startedAtMs,
  };
  return {
    state: { ...state, phase: 'failed', lastEvidence: detail, phaseAtMs: view.atMs },
    decision: { kind: 'failed', outcome },
  };
}

function doneStep(
  state: SessionState,
  view: WorldMapView,
  entered?: 'town' | 'dungeon-select',
): Step {
  const outcome: NavOutcome = {
    ok: true,
    ...(entered !== undefined ? { entered } : {}),
    ops: opCount(state),
    ms: view.atMs - state.startedAtMs,
  };
  return {
    state: { ...state, phase: 'done', phaseAtMs: view.atMs },
    decision: { kind: 'done', outcome },
  };
}

function opCount(state: SessionState): number {
  return state.attempts.taps + state.attempts.drags + state.attempts.zoomPresses;
}

function ceilingOf(state: SessionState): number | null {
  if (state.phase === 'pan' && state.lastEvidence === 'centre') return CENTRE_CEILING_MS;
  return PHASE_CEILINGS[state.phase] ?? null;
}

function resetPlan(): NonNullable<SessionState['plan']> {
  return { level: null, from: null, presses: 0 };
}

/* -------------------------------------------------------------------------------------------------
 * ENSURE_MAP: the wait and §8.5's canonical zoom
 * ---------------------------------------------------------------------------------------------- */

function waitForMap(state: SessionState, view: WorldMapView): Step {
  return opStep(
    enter(state, 'ensure-map', view, 'wait-map'),
    waitEnvelope(MAP_WAIT_MS, 'waiting for the world map', { kind: 'screen', oneOf: ['worldmap'] }),
  );
}

/**
 * §8.5's canonical state: press the nominal zoom-in key (E, ZOOM_KEYS.in) three times, then read the
 * icon scale. Level 2 is the saturation; level 0 means that key *lowered* the zoom, recorded as
 * `e-lowers` (every later step then uses ZOOM_KEYS.out as the working zoom-in key); anything else
 * fails input-ignored. Then step out to the site's tap level, verifying each press.
 */
function startCanonical(state: SessionState, view: WorldMapView): Step {
  const base = enter({ ...state, level: view.level ?? state.level }, 'ensure-map', view, 'canonicalize');
  // Saturation is the canonical state, and the frame is the authority: a map opened from
  // Dungeon Select is already at max-in. Pressing E there is a no-op, and every no-op costs a
  // frame wait; stop at the measured saturation instead of spending the ensure-map ceiling on it.
  if (view.level === 2) {
    return level2Planner(observe(enter({ ...base, level: 2, plan: resetPlan() }, 'seek', view, 'seek'), view));
  }
  return pressBlindIn({ ...base, plan: { level: 2, from: null, presses: 0 } }, view);
}

function pressBlindIn(state: SessionState, view: WorldMapView): Step {
  const spent = state.plan?.level === 2 ? state.plan.presses : 0;
  const plan = { level: 2 as ZoomLevel, from: state.level, presses: spent + 1 };
  return opStep(
    enter(
      { ...state, plan, attempts: { ...state.attempts, zoomPresses: state.attempts.zoomPresses + 1 } },
      'ensure-map',
      view,
      'canonicalize',
    ),
    keyEnvelope(zoomInScan(state), 'zoom-in', { kind: 'view-changed', minPx: 8 }),
  );
}

function canonicalResult(state: SessionState, view: WorldMapView): Step {
  const plan = state.plan ?? { level: 2 as ZoomLevel, from: null, presses: 0 };
  if (state.lastEvidence === 'canonicalize') {
    // The measured level is the canonical state. A saturated frame needs no further press,
    // whether it was already there or the presses just reached it.
    if (view.level === 2) {
      return level2Planner(observe(enter(
        { ...state, level: 2, plan: resetPlan() }, 'seek', view, 'seek',
      ), view));
    }
    if (plan.presses < SATURATION_PRESSES) {
      return pressBlindIn({ ...state, level: view.level ?? state.level }, view);
    }
    const level = view.level;
    if (level === 0) {
      return stepOutOfSaturation({ ...state, level: 0, keyDirection: 'e-lowers' }, view, 0);
    }
    if (level === null) {
      // A max-in frame can carry no catalogue icon; the three presses are the canonical sequence.
      // Stay at max-in and let the first measured pair/landmark correct the state if it disagrees.
      return stepOutOfSaturation({ ...state, level: 2 }, view, 2);
    }
    // One press was swallowed; the saturation goal is still level 2.
    return stepOutOfSaturation({ ...state, level }, view, level);
  }

  const goal = plan.level ?? tapLevelOf(state.target);
  const measured = view.level;
  if (measured === null) {
    const assumed = (state.lastEvidence === 'canonical-step' && goal === tapLevelOf(state.target))
      || (state.lastEvidence === 'seek-level' && goal === 2);
    if (assumed) {
      return level2Planner(observe(enter(
        { ...state, level: goal, plan: resetPlan() }, 'seek', view, 'canonical-assumed',
      ), view));
    }
    return failStep({ ...state, level: null }, view, 'input-ignored', 'level unmeasured after a zoom press toward ' + goal);
  }
  if (plan.from !== null) {
    const expected = rungToward(plan.from, goal);
    if (measured !== expected) {
      return failStep(
        { ...state, level: measured },
        view,
        'input-ignored',
        'zoom press moved ' + plan.from + ' -> ' + measured + ', expected ' + expected,
      );
    }
  }
  if (measured === goal) {
    const base = { ...state, level: measured, plan: resetPlan() };
    return level2Planner(observe(enter(base, 'seek', view, 'seek'), view));
  }
  if (plan.presses >= MAX_LEVEL_PRESSES) {
    return failStep({ ...state, level: measured }, view, 'input-ignored', 'level ' + goal + ' not reached in ' + MAX_LEVEL_PRESSES + ' presses');
  }
  return pressToward({ ...state, level: measured }, view, goal, 'canonical-step', 'ensure-map');
}

function stepOutOfSaturation(state: SessionState, view: WorldMapView, saturation: ZoomLevel): Step {
  const goal = tapLevelOf(state.target);
  if (saturation === goal) {
    return level2Planner(observe(enter({ ...state, plan: resetPlan() }, 'seek', view, 'seek'), view));
  }
  return pressToward({ ...state, plan: { level: goal, from: saturation, presses: 0 } }, view, goal, 'canonical-step', 'ensure-map');
}

/* -------------------------------------------------------------------------------------------------
 * SET_LEVEL
 * ---------------------------------------------------------------------------------------------- */

function levelResult(state: SessionState, view: WorldMapView): Step {
  const plan = state.plan;
  if (plan === undefined || plan.level === null) {
    return failStep(state, view, 'input-ignored', 'a zoom press is in flight without a level goal');
  }
  const goal = plan.level;
  const measured = view.level;
  if (measured === null) {
    // The canonical step-out is the one open-loop press we allow: the key sequence has brought a
    // saturated map to the tap level, and a level-1 frame can carry no catalogue icon or a label
    // the hand localiser cannot register. Accept the declared goal, keep the keyboard sequence as
    // the evidence, and let the first measured pair/landmark correct the state if it disagrees.
    const assumed = (state.lastEvidence === 'canonical-step' && goal === tapLevelOf(state.target))
      || (state.lastEvidence === 'seek-level' && goal === 2);
    if (assumed) {
      return level2Planner(observe(enter(
        { ...state, level: goal, plan: resetPlan() }, 'seek', view, 'canonical-assumed',
      ), view));
    }
    return failStep({ ...state, level: null }, view, 'input-ignored', 'level unmeasured after a zoom press toward ' + goal);
  }
  if (plan.from !== null) {
    const expected = rungToward(plan.from, goal);
    if (measured !== expected) {
      return failStep(
        { ...state, level: measured },
        view,
        'input-ignored',
        'zoom press moved ' + plan.from + ' -> ' + measured + ', expected ' + expected,
      );
    }
  }
  if (measured === goal) {
    const base = { ...state, level: measured, plan: resetPlan() };
    if (state.lastEvidence === 'confirm') {
      return level2Planner(observe(enter(base, 'confirm', view, 'confirm'), view));
    }
    return level2Planner(observe(enter(base, 'seek', view, 'seek'), view));
  }
  if (plan.presses >= MAX_LEVEL_PRESSES) {
    return failStep({ ...state, level: measured }, view, 'input-ignored', 'level ' + goal + ' not reached in ' + MAX_LEVEL_PRESSES + ' presses');
  }
  return pressToward({ ...state, level: measured }, view, goal, state.lastEvidence);
}

function pressToward(
  state: SessionState,
  view: WorldMapView,
  goal: ZoomLevel,
  marker: string,
  phase: NavState = 'set-level',
): Step {
  const current = state.level;
  if (current === null) {
    return failStep(state, view, 'input-ignored', 'level unmeasured before pressing toward ' + goal);
  }
  if (current === goal) {
    return failStep(state, view, 'input-ignored', 'already at level ' + goal + '; no press is needed');
  }
  const direction = goal > current ? 'in' : 'out';
  const scan = direction === 'in' ? zoomInScan(state) : zoomOutScan(state);
  const presses = state.plan !== undefined && state.plan.level === goal ? state.plan.presses + 1 : 1;
  const plan = { level: goal, from: current, presses };
  return opStep(
    enter(
      { ...state, plan, attempts: { ...state.attempts, zoomPresses: state.attempts.zoomPresses + 1 } },
      phase,
      view,
      marker,
    ),
    keyEnvelope(
      scan,
      direction === 'in' ? 'zoom-in' : 'zoom-out',
      { kind: 'level-changed', level: goal },
    ),
  );
}

function rungToward(from: ZoomLevel, goal: ZoomLevel): ZoomLevel {
  return (from < goal ? from + 1 : from - 1) as ZoomLevel;
}

/**
 * §8.5: the key direction is measured once. `keyDirection` names the key that **lowers** the zoom
 * when the config's nominal mapping is inverted: `e-lowers` means E (ZOOM_KEYS.in) lowers, so the
 * working zoom-in key is Q (ZOOM_KEYS.out) and the working zoom-out key is E; `q-lowers` means Q
 * lowers, which is the nominal mapping; null is nominal (E zooms in, Q zooms out).
 */
function zoomInScan(state: SessionState): number {
  return state.keyDirection === 'e-lowers' ? ZOOM_KEYS.out : ZOOM_KEYS.in;
}

function zoomOutScan(state: SessionState): number {
  return state.keyDirection === 'e-lowers' ? ZOOM_KEYS.in : ZOOM_KEYS.out;
}

/* -------------------------------------------------------------------------------------------------
 * SEEK: the target first, otherwise the bounded level-0 coverage walk
 * ---------------------------------------------------------------------------------------------- */

/**
 * The navigation path: one target, level 2, atlas/localiser offset. No level-0 coverage, no
 * level-1 step-out. A detected pair is the best tap evidence; when it is absent the pose and the
 * catalogue target coordinate supply the screen point. Pan only until the target is inside the
 * tap area; a no-move drag without new evidence is typed, not retried.
 */
function level2Planner(observed: Observed): Step {
  const { state, view, level } = observed;
  const target = state.target;
  const tapLevel = 2 as ZoomLevel;

  if (level !== null && level !== tapLevel) {
    return pressToward({ ...state, level }, view, tapLevel, 'seek-level');
  }

  const pair = view.target;
  if (pair !== null) {
    const point = pairTapPoint(pair, pair.level, tapLevel, view.tapArea);
    if (point !== null) return emitTap({ ...state, level: tapLevel }, view, pair, tapLevel, false);
    // A detected pair that fails I1's gate is not replaced by the coordinate path: that would
    // green-light a low-confidence or name-less pair.
    return failStep(
      { ...state, level: pair.level },
      view,
      'target-not-confirmed',
      'the detected pair is not a legal target tap at level 2',
    );
  }

  if (view.pose === null) {
    return failStep({ ...state, level }, view, 'input-ignored', 'no pose at level 2; cannot place the target');
  }
  if (view.pose.level !== tapLevel) {
    return pressToward({ ...state, level: view.pose.level }, view, tapLevel, 'seek-level');
  }

  const point = screenOf(target.iconAtlas, view.pose);
  if (pointInRect(point, view.tapArea)) {
    return emitTapAt({ ...state, level: tapLevel }, view, point, tapLevel, false);
  }

  const content = state.content ?? MAP_CONTENT;
  const current = qFromOrigin(view.pose.origin, view.pose.factor);
  const qDes = placementQAtLevel(target, content, tapLevel);
  if (
    state.phase === 'pan'
    && state.lastEvidence === 'target-pan'
    && observed.previousQ !== null
    && distanceBetween(current, observed.previousQ) < NO_MOVE_PX
  ) {
    return failStep(
      { ...state, level: tapLevel, q: current },
      view,
      'input-ignored',
      'target pan moved nothing at q (' + Math.round(current.x) + ',' + Math.round(current.y) + ')',
    );
  }
  if (state.attempts.drags >= MAX_SEEK_DRAGS) {
    return failStep({ ...state, level: tapLevel }, view, 'not-found', 'target pan budget (' + MAX_SEEK_DRAGS + ') spent');
  }
  const drag = dragBetween(current, qDes, state.gain);
  if (drag === null) {
    return failStep(
      { ...state, level: tapLevel, q: current },
      view,
      'target-not-confirmed',
      'the target is at the best placement but its screen point is outside the tap area',
    );
  }
  return opStep(
    enter(
      {
        ...state,
        level: tapLevel,
        q: current,
        attempts: { ...state.attempts, drags: state.attempts.drags + 1 },
      },
      'pan',
      view,
      'target-pan',
    ),
    dragEnvelope(drag.from, drag.to, 'pan'),
  );
}

function emitTapAt(
  state: SessionState,
  view: WorldMapView,
  at: Point,
  level: ZoomLevel,
  retry: boolean,
): Step {
  if (state.attempts.taps >= 2) {
    return failStep(state, view, 'target-not-confirmed', 'two target taps have already been issued');
  }
  const tapped = enter(
    { ...state, level, attempts: { ...state.attempts, taps: state.attempts.taps + 1 } },
    retry ? 'tap-retry' : 'tap',
    view,
    retry ? 'tap-retry-issued' : 'tap-issued',
  );
  return opStep(tapped, tapEnvelope(at, arrivalScreensFor(state)));
}

function seekPlanner(observed: Observed): Step {
  const { state, view, level } = observed;
  if (view.target !== null) return confirmPlanner(observed);
  if (level === null) {
    return failStep(state, view, 'input-ignored', 'level unmeasured and no target pair detected');
  }
  if (level !== 0) return pressToward({ ...state, level }, view, 0, 'seek-level');
  return coveragePlanner(observed);
}

function coveragePlanner(observed: Observed): Step {
  const { state, view } = observed;
  // §9.2: the drag walk is only proven at a measured level 0. If the frame now reads another rung,
  // correct it first rather than panning on a level where the gesture is unverified.
  if (observed.level !== null && observed.level !== 0) {
    return pressToward({ ...state, level: observed.level }, view, 0, 'seek-level');
  }
  const content = state.content ?? MAP_CONTENT;
  const cells = coverageGrid(content);
  let visited = dedupe([...state.coverage.visited]);

  if (chooseNextCell(cells, visited, state.target, content) === null) {
    return failStep(state, view, 'not-found', 'coverage exhausted; visited ' + visited.join(' '));
  }

  // §9.2's boundary-versus-swallow discriminator: after a drag, a no-move is boundary progress only
  // when the planned q delta pushes into a clamp the pose already sits on; the same no-move away
  // from a clamp is a swallowed gesture, and the session fails input-ignored rather than looping.
  // The liveness probe is not modelled (documented).
  if (state.phase === 'pan' && (state.lastEvidence === 'coverage' || state.lastEvidence === 'northwest')) {
    if (state.lastEvidence === 'northwest') {
      if (state.coverage.signature !== null && observed.signature === state.coverage.signature) {
        return failStep(
          state,
          view,
          'input-ignored',
          'the north-west clamp drag moved nothing (no liveness probe modelled)',
        );
      }
    } else if (observed.poseQ === null) {
      return failStep(state, view, 'input-ignored', 'pose lost after a coverage drag');
    } else if (observed.previousQ !== null && distanceBetween(observed.poseQ, observed.previousQ) < NO_MOVE_PX) {
      const window = qWindow(content);
      const attempted = chooseNextCell(cells, visited, state.target, content);
      // The drag had q going to the attempted cell: that difference is the attempted q delta.
      const delta = attempted === null
        ? { x: 0, y: 0 }
        : { x: attempted.x - observed.previousQ.x, y: attempted.y - observed.previousQ.y };
      const axes = boundaryAxes(observed.previousQ, window, delta);
      if (axes.length === 0) {
        return failStep(
          { ...state, q: observed.poseQ },
          view,
          'input-ignored',
          'coverage drag moved nothing at q ('
            + Math.round(observed.previousQ.x) + ',' + Math.round(observed.previousQ.y)
            + ') with no measured boundary',
        );
      }
      // Boundary evidence: the axis is done. The attempted cell was never observed, so it is not
      // covered; it is recorded as blocked so the identical drag is not planned again.
      for (const axis of axes) visited.push('boundary:' + axis);
      if (attempted !== null) visited.push('blocked:' + cellKey(attempted));
    }
  }

  visited = dedupe(visited);
  if (observed.poseQ !== null) {
    visited.push(cellKey(nearestGridCell(cells, observed.poseQ)));
    visited = dedupe(visited);
    const next = chooseNextCell(cells, visited, state.target, content);
    if (next === null) {
      return failStep({ ...state, level: 0 }, view, 'not-found', 'coverage exhausted; visited ' + visited.join(' '));
    }
    if (state.attempts.drags >= MAX_SEEK_DRAGS) {
      return failStep(
        { ...state, level: 0 },
        view,
        'not-found',
        'seek drag budget (' + MAX_SEEK_DRAGS + ') spent; visited ' + visited.join(' '),
      );
    }
    const drag = dragBetween(observed.poseQ, next, state.gain);
    if (drag === null) {
      return failStep({ ...state, level: 0, q: observed.poseQ }, view, 'input-ignored', 'the next coverage cell is the cell already reached');
    }
    return opStep(
      enter(
        {
          ...state,
          level: 0,
          q: observed.poseQ,
          coverage: { visited, signature: observed.signature },
          attempts: { ...state.attempts, drags: state.attempts.drags + 1 },
        },
        'pan',
        view,
        'coverage',
      ),
      dragEnvelope(drag.from, drag.to, 'pan'),
    );
  }

  // No pose at all: §9.2's north-west clamp walk, right then down, bounded at four drags. Without a
  // liveness probe the clamp cannot be confirmed, so the fourth drag is a typed failure, never a
  // guessed q = (0,0).
  const northwest = visited.filter((entry) => entry.startsWith('northwest:')).length;
  if (northwest >= MAX_NORTHWEST_DRAGS) {
    return failStep(
      state,
      view,
      'input-ignored',
      'north-west clamp not confirmed after ' + northwest + ' drags (no pose; no liveness probe modelled)',
    );
  }
  if (state.attempts.drags >= MAX_SEEK_DRAGS) {
    return failStep({ ...state, level: 0 }, view, 'not-found', 'seek drag budget (' + MAX_SEEK_DRAGS + ') spent; visited ' + visited.join(' '));
  }
  const direction = northwest % 2 === 0 ? { x: 400, y: 0 } : { x: 0, y: 400 };
  const drag = dragVector(direction.x, direction.y);
  if (drag === null) {
    return failStep(state, view, 'input-ignored', 'the north-west clamp drag could not be built');
  }
  visited.push('northwest:' + (northwest + 1));
  return opStep(
    enter(
      {
        ...state,
        level: 0,
        coverage: { visited, signature: observed.signature },
        attempts: { ...state.attempts, drags: state.attempts.drags + 1 },
      },
      'pan',
      view,
      'northwest',
    ),
    dragEnvelope(drag.from, drag.to, 'pan'),
  );
}

/* -------------------------------------------------------------------------------------------------
 * CONFIRM and TAP
 * ---------------------------------------------------------------------------------------------- */

function confirmPlanner(observed: Observed): Step {
  const { state, view } = observed;
  const target = state.target;
  const content = state.content ?? MAP_CONTENT;
  const tapLevel = tapLevelOf(target);
  const pair = view.target;
  const level = currentLevel(pair, observed.level, state.level);
  if (level === null) {
    return failStep(state, view, 'input-ignored', 'level unmeasured for the detected target');
  }

  // A centre drag's result is verified only by a fresh pose or pair; a stale q must not plan a
  // second identical drag (that is how an open loop would repeat a swallowed gesture).
  if (state.phase === 'pan' && state.lastEvidence === 'centre' && view.pose === null && view.target === null) {
    return failStep({ ...state, level }, view, 'input-ignored', 'pose lost after a centre drag');
  }

  // §9.3: the placement that centres the target as far as the world edge allows, projected through
  // the tap level. If even that best placement lands outside the tap area, no op can make the tap
  // legal (the world-edge case).
  const qDes = placementQ(target, content);
  const projected = projectionAtLevel(target.iconAtlas, qDes, tapLevel);
  if (!pointInRect(projected, view.tapArea)) {
    return failStep(
      { ...state, level },
      view,
      'target-not-confirmed',
      'the best reachable placement (q '
        + Math.round(qDes.x) + ',' + Math.round(qDes.y)
        + ') projects to (' + Math.round(projected.x) + ',' + Math.round(projected.y)
        + ') outside the tap area',
    );
  }

  if (pair !== null) {
    const point = pairTapPoint(pair, level, tapLevel, view.tapArea);
    if (point !== null) return emitTap({ ...state, level }, view, pair, level, false);
  }

  // §9.3: after SET_LEVEL tapLevel, re-detect the pair; no pair means return to SEEK, tap nothing.
  if (pair === null && level === tapLevel) {
    return level2Planner(observe(enter({ ...state, level, plan: resetPlan() }, 'seek', view, 'seek'), view));
  }

  const current = currentQOf(view, target, level, state.q);
  const placed = current !== null && near(current, qDes, BOUNDARY_SNAP_PX);
  if (!placed) {
    // Bring it in at level 0, where panning is proven (§9.2), then zoom and tap.
    if (level !== 0) return pressToward({ ...state, level }, view, 0, 'confirm');
    if (current === null) {
      return failStep({ ...state, level, q: null }, view, 'input-ignored', 'no pose at level 0 to place the target');
    }
    // A centre drag is proven only by a fresh q. If the pose repeats the q the drag was planned from,
    // replanning the same drag would loop to the centre ceiling: boundary evidence or not, the
    // identical drag is never repeated.
    if (
      state.phase === 'pan'
      && state.lastEvidence === 'centre'
      && observed.previousQ !== null
      && distanceBetween(current, observed.previousQ) < NO_MOVE_PX
    ) {
      const delta = { x: qDes.x - observed.previousQ.x, y: qDes.y - observed.previousQ.y };
      const axes = boundaryAxes(observed.previousQ, qWindow(content), delta);
      if (axes.length === 0) {
        return failStep(
          { ...state, level, q: current },
          view,
          'input-ignored',
          'centre drag moved nothing at q ('
            + Math.round(observed.previousQ.x) + ',' + Math.round(observed.previousQ.y)
            + ') with no measured boundary',
        );
      }
      return failStep(
        { ...state, level, q: current },
        view,
        'target-not-confirmed',
        'the centre placement is blocked at the ' + axes.join('/') + ' boundary',
      );
    }
    const drag = dragBetween(current, qDes, state.gain);
    if (drag === null) {
      return failStep(
        { ...state, level, q: current },
        view,
        'target-not-confirmed',
        'the placement is the current position but the pair is not tappable',
      );
    }
    return opStep(
      enterCentre(
        {
          ...state,
          level,
          q: current,
          attempts: { ...state.attempts, drags: state.attempts.drags + 1 },
        },
        view,
      ),
      dragEnvelope(drag.from, drag.to, 'centre'),
    );
  }
  if (level !== tapLevel) return pressToward({ ...state, level }, view, tapLevel, 'confirm');
  return failStep(
    { ...state, level, q: current ?? state.q },
    view,
    'target-not-confirmed',
    'the pair is at the tap level and the placement is reached, but the tap point is not confirmed inside the tap area',
  );
}

function emitTap(
  state: SessionState,
  view: WorldMapView,
  pair: PairMatch,
  level: ZoomLevel,
  retry: boolean,
): Step {
  if (pair.tapPoint === null) {
    return failStep(state, view, 'target-not-confirmed', 'the matched pair has no tap point');
  }
  if (state.attempts.taps >= 2) {
    return failStep(state, view, 'target-not-confirmed', 'two target taps have already been issued');
  }
  const tapped = enter(
    { ...state, level, attempts: { ...state.attempts, taps: state.attempts.taps + 1 } },
    retry ? 'tap-retry' : 'tap',
    view,
    retry ? 'tap-retry-issued' : 'tap-issued',
  );
  return opStep(tapped, tapEnvelope(pair.tapPoint, arrivalScreensFor(state)));
}

/**
 * §9.4: never retap on a fading map. A stable worldmap after the first tap gets the full 6 s leave
 * poll; only then is one fresh pair allowed to tap again. Two taps and a still-open map is
 * target-not-confirmed.
 */
function tapResult(state: SessionState, view: WorldMapView): Step {
  if (state.lastEvidence === 'tap-issued') {
    return opStep(
      enter(state, 'tap', view, 'tap-wait'),
      waitEnvelope(LEAVE_POLL_MS, 'leave poll after the first tap', { kind: 'screen', oneOf: arrivalScreensFor(state) }),
    );
  }
  if (state.lastEvidence === 'tap-wait') {
    const pair = view.target;
    const level = currentLevel(pair, view.level, state.level);
    if (pair !== null && level !== null && state.attempts.taps < 2) {
      const point = pairTapPoint(pair, level, tapLevelOf(state.target), view.tapArea);
      if (point !== null) return emitTap({ ...state, level }, view, pair, level, true);
    }
    if (state.attempts.taps < 2 && view.pose !== null && view.pose.level === 2) {
      const point = screenOf(state.target.iconAtlas, view.pose);
      if (pointInRect(point, view.tapArea)) return emitTapAt({ ...state, level: 2 }, view, point, 2, true);
    }
    return failStep(state, view, 'target-not-confirmed', 'still worldmap after the first tap and no confirmed target to retry');
  }
  if (state.lastEvidence === 'tap-retry-issued') {
    return opStep(
      enter(state, 'tap-retry', view, 'tap-retry-wait'),
      waitEnvelope(LEAVE_POLL_MS, 'leave poll after the retry tap', { kind: 'screen', oneOf: arrivalScreensFor(state) }),
    );
  }
  return failStep(state, view, 'target-not-confirmed', 'still worldmap after two target taps');
}

/* -------------------------------------------------------------------------------------------------
 * LEFT: classify the arrival
 * ---------------------------------------------------------------------------------------------- */

function arrival(state: SessionState, view: WorldMapView): Step {
  if (view.screen === 'worldmap') {
    return failStep(state, view, 'unexpected-arrival', 'the world map is still open after the target tap');
  }
  if (view.screen === 'loading') {
    return opStep(
      enter(state, 'left', view, 'arrival-loading'),
      waitEnvelope(LOADING_WAIT_MS, 'waiting through the arrival loading screen', {
        kind: 'screen',
        oneOf: arrivalScreensFor(state),
      }),
    );
  }
  // §9.4: every purpose arrives through the target's own entry page. leave and orient do not license
  // accepting any screen — a tap that opened the wrong page is a typed failure, not a success.
  const left = enter(state, 'left', view, 'arrival');
  const expected = state.target.entry;
  if (view.screen === expected) return doneStep(left, view, expected);
  return failStep(left, view, 'unexpected-arrival', 'arrived at ' + view.screen + '; expected ' + expected);
}

function dedupe(values: readonly string[]): string[] {
  return [...new Set(values)];
}
