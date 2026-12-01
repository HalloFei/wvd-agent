/**
 * The loop and the composition root (plan Task 10), driven entirely by fakes: no engine, no window,
 * no game, no network. A fake source, a fake perceiver and a fake actuator are all the loop is
 * allowed to know; a fake host is all the escalation transport is allowed to know.
 *
 * What is asserted here is the loop's contract, not a module's:
 *
 * - one tick is capture → observe → classify → policy → act, exactly once each;
 * - a tick that overruns is skipped, never queued;
 * - a stall becomes an escalation and, past `stallStopSeconds`, a stop;
 * - the escalation is one `pushEvent` with `trigger:'flush'`, `tags:['snapshot']` and the judged
 *   frame's two blobs (JPEG for the model, lossless PNG for the ledger), and it ends in the answer,
 *   the timeout or a cancel — never in a second question;
 * - the three tools answer with prose receipts and refuse what they must.
 */
import { describe, expect, it, vi } from 'vitest';
import type { EventEnvelope, LogLevel, Logger, ToolCallContext, ToolOutcome, WorldHost } from 'cortico/core/types.ts';
import { decodePng } from '../src/perception/ledger.ts';
import type {
  ActionResult,
  Actuator,
  EngineEvent,
  FarmPolicy,
  Frame,
  FrameSource,
  MapState,
  MapIcon,
  Observation,
  Perceiver,
  Point,
  SessionTask,
  TaskDefinition,
  BattleMemberReader,
  BattleOpener,
} from '../src/contracts.ts';
import { automoveToChest, automoveToExit, automoveToScreen, openMap, openMapByMinimap } from '../src/actions/automove.ts';
import { closeReviveQte } from '../src/actions/revive.ts';
import type { ReviveQteResult } from '../src/actions/revive.ts';
import type { ReviveFullResult } from '../src/actions/revive-full.ts';
import { acceptChestPrompt, cancelQte, DISARM_SCAN, dismissLoot, pressBattleAuto, pressBattleSpeed, reenterChest, tapLoot } from '../src/actions/chest.ts';
import { closeCharacterPage } from '../src/actions/heal.ts';
import { timeQte, type QteTimer, type QteTimingOptions } from '../src/actions/qte.ts';
import { WVD_DEFAULTS, type WvdConfigSection } from '../src/config.ts';
import { MAX_PRESS_HOLD_MS } from '../src/contracts.ts';
import { QTE_CARRY_PRIOR_PX } from '../src/policy/qte.ts';
import { routePolicy } from '../src/policy/route.ts';
import { createTaskPolicy } from '../src/tasks/policy.ts';
import { classify } from '../src/policy/session.ts';
import { chooseOpener } from '../src/policy/chest.ts';
import { LEAVE_DEADLINE_MS, WvdWorld, type WvdSession } from '../src/world.ts';
import { NEW_QTE_BAR, nextQteBarStep, QTE_BLIND_TAP_MS, QTE_FALLBACK_AFTER, QTE_MAX_TRIES_PER_BAR } from '../src/policy/qte.ts';
import { CHEST_SIGHT_HOLD_MS } from '../src/policy/chest-sight.ts';
import { PARTY_PANEL_COLLAPSE } from '../src/policy/recover.ts';

/**
 * `chooseOpener` is the parsed-panel choice. The fixed production branch must not reach it at all
 * (plan 2026-11-13): this wrapper delegates to the real policy, so the parsed-member tests still
 * exercise it, and the fixed-slot test can assert it was never asked.
 */
vi.mock('../src/policy/chest.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/policy/chest.ts')>();
  return { ...actual, chooseOpener: vi.fn(actual.chooseOpener) };
});

const CTX = {} as ToolCallContext;
/** The minimap tap: the map-key fallback on the dungeon's 3-D view (operator rule, 2026-11-14). */
const MINIMAP = 'tap 1787,96';
/** The Windows set-1 codes the World's receipts report; the commands' own are in `actions/`. */
const SCAN = { W: 0x11, R: 0x13, EXIT: 0x2a, G: 0x22, ESC: 0x01 };

// ---------------------------------------------------------------------------------------------
// The fakes the brief asks for: a source, a perceiver and an actuator
// ---------------------------------------------------------------------------------------------

/**
 * A frame whose pixels the loop can compare: `seed` is the sampled scene. The 1x1 image is the
 * smallest thing `sceneSignature` can read, which is all the stillness rule needs (the real measure
 * is tested in `tests/stillness.test.ts`).
 */
function frame(atMs: number, seed = 0): Frame {
  return {
    atMs,
    width: 1920,
    height: 1080,
    toRgba: async () => ({ data: Uint8Array.of(seed, seed, seed, 255), width: 1, height: 1 }),
  };
}

class ScriptedSource implements FrameSource {
  captures = 0;
  /** Captures that will fail before a good one is served. */
  failures = 0;
  /** When set, `capture()` waits for it: the test decides when the tick may finish. */
  gate: Promise<void> | null = null;
  /** When true every capture is a different scene: the party is walking. */
  moving = false;
  /**
   * The frame this source serves instead of the stub. The stub declares 1920×1080 but hands back one
   * pixel (perception is scripted, so no test reads them); a test about the escalation's **evidence**
   * needs pixels that agree with the frame, because the evidence is now encoded from them.
   */
  script: ((atMs: number) => Frame) | null = null;
  private seed = 0;

  async capture(): Promise<Frame> {
    this.captures += 1;
    const gate = this.gate;
    if (gate) await gate;
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error('capture timeout: no-frame');
    }
    if (this.moving) this.seed = (this.seed + 40) % 256;
    if (this.script) return this.script(this.captures * 100);
    return frame(this.captures * 100, this.seed);
  }
}

class ScriptedPerceiver implements Perceiver {
  observes = 0;
  constructor(public observation: Observation) {}
  async observe(): Promise<Observation> {
    this.observes += 1;
    return this.observation;
  }
}

class ScriptedActuator implements Actuator {
  readonly calls: string[] = [];
  result: ActionResult = { ok: true };

  async tap(at: Point): Promise<ActionResult> {
    this.calls.push(`tap ${at.x},${at.y}`);
    return this.result;
  }
  async doubleTap(at: Point): Promise<ActionResult> {
    this.calls.push(`doubleTap ${at.x},${at.y}`);
    return this.result;
  }
  async holdKey(scan: number, holdMs: number): Promise<ActionResult> {
    this.calls.push(`key ${scan} ${holdMs}`);
    return this.result;
  }
  async drag(from: Point, to: Point, durationMs: number): Promise<ActionResult> {
    this.calls.push(`drag ${from.x},${from.y} ${to.x},${to.y} ${durationMs}`);
    return this.result;
  }
}

interface Pushed {
  readonly event: {
    type: string;
    text: string;
    tags?: readonly string[];
    meta?: Record<string, unknown>;
    blobs?: ReadonlyArray<{ bytes?: Uint8Array; mime?: string; fallbackText: string }>;
  };
  readonly opts?: { trigger?: string; deliver?: boolean };
  readonly cursor: number;
  readonly contextDelivery: 'deliver' | 'archive-only';
}

class FakeHost {
  readonly pushed: Pushed[] = [];
  /** Every line the loop wrote, with its level: a routine refusal must not read as a failure. */
  readonly logRecords: Array<{ level: LogLevel; message: string; data?: unknown }> = [];
  /** What the host stamps on every value: the loop's only synchronous delivery evidence. */
  delivery: 'deliver' | 'archive-only' = 'deliver';
  acceptsImage = true;
  acceptsThrows = false;
  failPush = false;
  private cursor = 0;

  get modelFacts() {
    const host = this;
    return {
      model: () => 'fake-model',
      accepts(mime: string): boolean {
        if (host.acceptsThrows) throw new Error('activeProvider names a missing endpoint');
        return host.acceptsImage && mime.startsWith('image/');
      },
      contextWindow: () => 0,
    };
  }

  get log(): Logger {
    const host = this;
    const record = (level: LogLevel) => (message: string, data?: unknown): void => {
      host.logRecords.push({ level, message, data });
    };
    const logger: Logger = {
      trace: record('trace'),
      debug: record('debug'),
      info: record('info'),
      warn: record('warn'),
      error: record('error'),
      emit: (level, message) => { host.logRecords.push({ level, message }); },
      child: () => logger,
    };
    return logger;
  }

  async pushEvent(event: Pushed['event'], opts?: Pushed['opts']): Promise<EventEnvelope> {
    if (this.failPush) throw new Error('World wvd: host lifecycle ended');
    this.cursor += 1;
    const envelope = {
      ...event,
      cursor: this.cursor,
      origin: 'external' as const,
      contextDelivery: this.delivery,
      blobs: (event.blobs ?? []).map((blob, index) => ({
        handle: `log:${index}.jpg`,
        mime: blob.mime ?? 'application/octet-stream',
        fallbackText: blob.fallbackText,
      })),
    } as unknown as EventEnvelope;
    this.pushed.push({ event, opts, cursor: this.cursor, contextDelivery: this.delivery });
    return envelope;
  }
}

/** The one clock, under the test's hand: `atMs` is whatever the test says it is. */
class TestClock {
  at = 1000;
  now = (): number => this.at;
  advance(ms: number): void {
    this.at += ms;
  }
}

// ---------------------------------------------------------------------------------------------
// The World under test
// ---------------------------------------------------------------------------------------------

const dungeonMap: Observation = {
  screen: 'dungeonmap',
  atMs: 100,
  confidence: 0.9,
  map: {
    floorTitle: 'B1F',
    titleKey: '0001c00003e6c00003efe00003874000',
    player: { x: 19, y: 21 },
    // The chevron. The fixtures put it at the screen's centre so a walk's tap point is arithmetic.
    anchor: { at: { x: 960, y: 540 }, cell: { x: 19, y: 21 }, kind: 'chevron' },
    icons: [
      { kind: 'chest', at: { x: 14, y: 18 }, screen: { x: 780, y: 648 } },
      { kind: 'hazard', at: { x: 10, y: 10 }, screen: { x: 636, y: 936 } },
    ],
  },
};

/**
 * A map with no chest left on it: the route's next move is the exit (contracts §6). `hazard` is a
 * non-chest icon so the map is still a real readout.
 */
const emptyMap: Observation = {
  screen: 'dungeonmap',
  atMs: 100,
  confidence: 0.9,
  map: {
    floorTitle: 'B1F',
    titleKey: '0001c00003e6c00003efe00003874000',
    player: { x: 19, y: 21 },
    anchor: { at: { x: 960, y: 540 }, cell: { x: 19, y: 21 }, kind: 'chevron' },
    icons: [{ kind: 'hazard', at: { x: 10, y: 10 }, screen: { x: 636, y: 936 } }],
  },
};

/** The map a `dungeonmap` observation carries; the fixtures below that are one say so. */
function mapOf(observation: Observation): MapState {
  if (observation.screen !== 'dungeonmap') throw new Error('the fixture is not a map observation');
  return observation.map;
}

/**
 * The chest the route picks on the fixtures' map — its **glyph's screen pixel**. The decision carries
 * that pixel and nothing else (operator rule 2026-11-15): no cell is converted in the walk.
 */
const CHEST: Point = { x: 780, y: 648 };

/** How far above the clicked point the 自动移动 element is drawn (measured 79–84, §3c). */
const POPUP_RISE = 81;

/**
 * The two calls a walk makes, as the fake actuator records them: the click on the chest **glyph's
 * pixel** on the map that is on screen, then the 自動移動 element that click raises (this harness has
 * no frame source, so the element is the measured rise). `target` overrides the point for the tests
 * that choose between two chests. Nothing here computes from a cell, and nothing presses `R`: the
 * pointer toggle is the walk's **retry** after a click that raised nothing (operator ladder 2026-11-17).
 */
function walkCalls(map: MapState, target?: Point, holdMs = 60): string[] {
  const at = target ?? map.icons.find((icon) => icon.kind === 'chest')?.screen;
  if (at === undefined) throw new Error('the fixture map draws no chest');
  return [`tap ${at.x},${at.y}`, `tap ${at.x},${at.y - POPUP_RISE}`];
}

/** A walk aimed from the fixture map's own readout. */
const walkOne = (holdMs = 60): string[] => walkCalls(mapOf(dungeonMap), CHEST, holdMs);

const unknownButSeen: Observation = { screen: 'unknown', atMs: 100, confidence: 0.2 };
/**
 * The 3-D view with something drawn over it: the frame's own evidence says dungeon (the minimap arrow),
 * nothing named it. This is the frame the loop asks the game's map about (operator rule 2026-11-03).
 */
const dungeonLikeUnknown: Observation = { screen: 'unknown', atMs: 100, confidence: 0.8, dungeonLike: true };
const nothingSeen: Observation = { screen: 'unknown', atMs: 100, confidence: 0 };
const waiting: Observation = { screen: 'loading', atMs: 100, confidence: 0.9 };
const dungeonView: Observation = { screen: 'dungeon', atMs: 100, confidence: 0.9 };
const characterPageView: Observation = { screen: 'character-page', atMs: 100, confidence: 1, at: { x: 699, y: 1_012 } };

/**
 * One heal, the way the loop runs it since 2026-11-08: the party card from the walking view, then the
 * page's three steps (sparkle, 恢复, close) from **page** frames, then the close verified by the page
 * leaving. The loop sends one step per tick, so each tap needs its own frames — a composite would land
 * all four taps in one tick (and, in a battle, on the battle screen).
 */
interface TickableWorld { tick(): Promise<unknown> }
interface RecordingHost { logRecords: ReadonlyArray<{ message: string }> }

/** Tick until the loop logs `text` once more than it had, or fail: the heal's start is a log line. */
async function tickUntilLogged(
  world: TickableWorld,
  host: RecordingHost,
  clock: { advance(ms: number): void },
  text: string,
  limit = 24,
): Promise<void> {
  const count = (): number => host.logRecords.filter((record) => record.message.includes(text)).length;
  const before = count();
  for (let index = 0; index < limit; index += 1) {
    clock.advance(500);
    await world.tick();
    if (count() > before) return;
  }
  throw new Error('never logged: ' + text);
}

/**
 * One heal, the way the owned episode runs it (2026-11-09): the page (card), the 一键恢复 dialog
 * (sparkle then 恢复), the page again (the dialog gone: close), then the walking view (the page gone:
 * done). Each screen is fed long enough for its stable-frame gate.
 */
const quickHealView: Observation = {
  screen: 'quick-heal', atMs: 100, confidence: 0.95,
  at: { x: 1_087, y: 802 }, cancel: { x: 850, y: 802 },
};

async function runHeal(
  world: TickableWorld,
  perceiver: { observation: Observation },
  clock: { advance(ms: number): void },
): Promise<void> {
  // The page (two frames for its stable gate): the card's answer, then the sparkle.
  perceiver.observation = characterPageView;
  for (let index = 0; index < 2; index += 1) { clock.advance(1_000); await world.tick(); }
  // The dialog (two frames): the sparkle's answer, then 恢复.
  perceiver.observation = quickHealView;
  for (let index = 0; index < 2; index += 1) { clock.advance(1_000); await world.tick(); }
  // The dialog gone (the page stable again): the restore's answer, then the close (Esc).
  perceiver.observation = characterPageView;
  for (let index = 0; index < 2; index += 1) { clock.advance(1_000); await world.tick(); }
  // The page gone: the close's answer — the episode is done.
  perceiver.observation = dungeonView;
  for (let index = 0; index < 3; index += 1) { clock.advance(1_000); await world.tick(); }
}

/** A member the opener policy can rank; the card index is its position in the panel. */
function openerMember(detect: number, disarm: number, willpower = 100, feared = false) {
  return { name: '#', detect, disarm, willpower, feared };
}

/**
 * The opener panel with two members: index 1 has the higher 陷阱解除, so the choice is the second
 * card — centre (963, 784) from the measured card boxes (x 879–1046, y 729–839).
 */
const openerPanel: Observation = {
  screen: 'chest-open',
  atMs: 100,
  confidence: 1,
  opener: { members: [openerMember(10, 40), openerMember(10, 90)] },
};

/** The battle screen: the loop enables 倍速/自动 and waits for it to leave. */
const combatView: Observation = { screen: 'combat', atMs: 100, confidence: 0.9, speedOn: true, autoOn: false };

/** The chest prompt: the 打开 button is its only command. */
const chestPrompt: Observation = { screen: 'chest-prompt', atMs: 100, confidence: 1 };

/** A parsed panel where nobody may open the chest: both are under the 60 willpower floor. */
const openerNobody: Observation = {
  screen: 'chest-open',
  atMs: 100,
  confidence: 1,
  opener: { members: [openerMember(10, 40, 59), openerMember(10, 90, 30)] },
};

/**
 * The best card's heart did not parse (`NaN` = a heart was drawn but could not be read): it is
 * other member (59) is under the floor. Nobody may open the chest, and the reason must name it.
 */
const openerUnread: Observation = {
  screen: 'chest-open',
  atMs: 100,
  confidence: 1,
  opener: { members: [openerMember(10, 105, Number.NaN), openerMember(10, 40, 59)] },
};

/**
 * Production's fixed opener panel (2026-11-13): the gates named the screen and no card value was read,
 * so there is nothing to rank. The World taps the configured slot; the centre is the measured card.
 */
const fixedPanel: Observation = {
  screen: 'chest-open',
  atMs: 100,
  confidence: 1,
  opener: { members: [] },
};

/**
 * What `ChestPerceiver` emits when the panel's gates match but a digit cannot be read (`unknown`,
 * confidence 0.3): below the route's act floor, above a blank frame's 0.
 */
const refusedPanel: Observation = { screen: 'unknown', atMs: 100, confidence: 0.3 };

/**
 * A live bar, from the recording: two zones, the marker somewhere inside the first, and the 解除
 * button where the recording found it. Nothing here is pressed until the World hands the tick to
 * the timing sub-loop.
 */
const qteBar: Observation = {
  screen: 'chest-qte',
  atMs: 100,
  confidence: 1,
  qte: {
    zones: [{ from: 694, to: 922 }, { from: 997, to: 1223 }],
    markerX: 800,
    button: { x: 958, y: 662 },
    attempts: null,
  },
};

/** The skill panel's 確定 as the live client drew it 2026-11-07 22:16 (located, not assumed). */
const PANEL_CONFIRM_AT: Point = { x: 1_053, y: 1_006 };

function makeWorld(options: {
  cfg?: Partial<WvdConfigSection>;
  observation?: Observation;
  source?: ScriptedSource;
  actuator?: ScriptedActuator;
  screenshot?: ((maxWidth?: number) => { bytes: Uint8Array; width: number; height: number } | null) | null;
  /** Held open to keep an escalation inside its snapshot capture while the test acts. */
  snapshotGate?: Promise<void>;
  /** Held open to keep two concurrent startSession calls overlapping. */
  openSessionGate?: Promise<void>;
  /** The task a session runs, when the test exercises the entry hand-off. */
  task?: SessionTask;
  /** The policy under test; the route alone unless a test decorates it (the task decorator). */
  policy?: FarmPolicy;
  /** What the orientation's world-map travel answers. */
  travelResult?: { ok: true } | { ok: false; reason: 'location-not-found' | 'unknown-location'; detail?: string };
  /** What a chest walk answers, when a test needs the game to refuse it (a chest with no path). */
  moveResult?: ActionResult;
  /** The aim cannot be read on this run: the walk is never given a point (live 2026-11-06). */
  blindAim?: boolean;
  /**
   * The opener list, the member reader (contracts §11) and the panel locator. The locator defaults to
   * the live client's measured 確定; a test that needs the panel absent or moved passes its own.
   */
  battle?: {
    readonly openers: readonly BattleOpener[];
    readonly reader: BattleMemberReader;
    readonly locateConfirm?: (frame: Frame) => Promise<Point | null>;
  };
  host?: FakeHost;
  /**
   * The QTE timing sub-loop. The real one unless a test scripts it: a bar on screen would then
   * sample this fake source (which has no bar) and refuse, never press — the honest default.
   */
  timing?: QteTimer;
  /** The revive trial's outcome. The harness's default is a trial it could not play (no rings). */
  reviveQte?: (log: (line: string) => void) => Promise<ReviveQteResult>;
  reviveFull?: () => Promise<ReviveFullResult>;
  /** The party strip's danger read (`perception/party-strip.ts`), as `main.ts` binds it. */
  party?: { readonly read: (frame: Frame) => Promise<boolean> };
} = {}) {
  const source = options.source ?? new ScriptedSource();
  const perceiver = new ScriptedPerceiver(options.observation ?? dungeonMap);
  const actuator = options.actuator ?? new ScriptedActuator();
  const travelCalls: string[] = [];
  /** The battle's cast, split into its two operations (contracts §11, the sequence). */
  const slotCalls: string[] = [];
  /** The heal's steps, in the order the loop sent them (2026-11-08: one step per frame). */
  const healSteps: string[] = [];
  const confirmCalls: string[] = [];
  const escCalls: string[] = [];
  const snapshotCalls: Array<number | undefined> = [];
  const shot = options.screenshot === null ? null : options.screenshot;
  const session: WvdSession = {
    source,
    perceiver,
    actuator,
    snapshot: shot === null
      ? undefined
      : {
        captureJpeg: async (maxWidth?: number) => {
          snapshotCalls.push(maxWidth);
          if (options.snapshotGate) await options.snapshotGate;
          return shot
            ? shot(maxWidth)
            : { bytes: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9), width: 1280, height: 720 };
        },
      },
  };
  // The settle window is pinned to 0 here: most tests are about what the loop does *with* a verdict,
  // and a 1 s window would make every one of them model a transition first. The tests that pin the
  // window itself pass `escalateSettleMs` explicitly.
  // The chest sight's hold is pinned to 0 for the same reason: these tests are about what the loop does
  // with a read, and a 3 s hold would make every exit model the wait first. The tests that pin the hold
  // itself pass `chestSightHoldMs` explicitly (policy/chest-sight.ts, operator rule 2026-11-14).
  const cfg: WvdConfigSection = {
    ...structuredClone(WVD_DEFAULTS),
    enabled: false,
    tickMs: 50,
    escalateSettleMs: 0,
    chestSightHoldMs: 0,
    ...options.cfg,
  };
  const host = options.host ?? new FakeHost();
  const clock = new TestClock();
  let openSessionCalls = 0;
  const world = new WvdWorld({
    cfg,
    timezone: 'Asia/Shanghai',
    policy: options.policy ?? routePolicy,
    battle: options.battle === undefined
      ? undefined
      : {
        openers: options.battle.openers,
        reader: options.battle.reader,
        locateConfirm: options.battle.locateConfirm ?? (async () => PANEL_CONFIRM_AT),
      },
    classify,
    timing: options.timing ?? timeQte,
    party: options.party,
    commands: {
      // `main.ts` reads `pressHoldMs` per command; the harness does the same, so a configured hold
      // that the loop ignored would show up here (Important 2).
      openMap: () => openMap(actuator, cfg.pressHoldMs),
      openMapFallback: () => openMapByMinimap(actuator),
      closeRevive: () => closeReviveQte(actuator),
      reviveQte: options.reviveQte ?? (async (): Promise<ReviveQteResult> => ({
        ok: false, reason: 'capture-failed', presses: 0, misses: 0, loops: 0,
        engagedAtMs: null, firstPressAtMs: null,
      })),
      reviveFull: options.reviveFull ?? (async () => ({
        ok: false as const, reason: 'not-a-wipe' as const, charges: 0,
      })),
      // The aim `main.ts` gives: the walkable glyph nearest the pixel the decision named, on the map
      // the scripted perceiver sees now. The harness has no frame source for the popup, so the walk
      // keeps its measured-rise path.
      automoveToScreen: (at) => Promise.resolve(options.moveResult ?? automoveToScreen(actuator, at, cfg.pressHoldMs, {
        locate: async (near) => {
          if (options.blindAim === true) return null;
          const observation = perceiver.observation;
          if (observation.screen !== 'dungeonmap') return null;
          let best: Point | null = null;
          let bestDistance = Number.POSITIVE_INFINITY;
          for (const icon of observation.map.icons) {
            if (icon.kind !== 'chest' && icon.kind !== 'stair-door') continue;
            const distance = Math.abs(icon.screen.x - near.x) + Math.abs(icon.screen.y - near.y);
            if (distance < bestDistance) { best = icon.screen; bestDistance = distance; }
          }
          return bestDistance <= 80 ? best : null;
        },
      })),
      automoveToExit: () => automoveToExit(actuator, cfg.pressHoldMs),
      automoveToChest: () => automoveToChest(actuator, cfg.pressHoldMs),
      acceptChestPrompt: () => acceptChestPrompt(actuator),
      tapLoot: () => tapLoot(actuator),
      dismissLoot: () => dismissLoot(actuator),
      // The heal's taps are pinned in tests/heal.test.ts; the world tests only need the command.
      healStep: async (step: string) => { healSteps.push(step); return { ok: true }; },
      // The page's close is one measured tap, so the world tests can see it.
      closeCharacterPage: () => closeCharacterPage(actuator),
      tapPoint: (at) => actuator.tap(at),
      restAtInn: (at) => actuator.tap(at),
      battleSpeed: () => pressBattleSpeed(actuator),
      battleAuto: () => pressBattleAuto(actuator),
      // The opener's taps are pinned in tests/battle-opener.test.ts; the world tests need the calls.
      battleSlot: async (opener) => { slotCalls.push(opener.name); return { ok: true }; },
      // The cast's resolving press takes the **located** point (perception/battle-panel.ts), so the
      // harness records where it would have pressed, not which member cast it.
      battleConfirm: async (at) => { confirmCalls.push(`${at.x},${at.y}`); return { ok: true }; },
      escape: async () => { escCalls.push('esc'); return { ok: true }; },
      cancelQte: () => cancelQte(actuator),
      reenterChest: () => reenterChest(actuator, cfg.hazardEscapeHoldMs),
      travel: async (to) => {
        travelCalls.push(to);
        return options.travelResult ?? { ok: true };
      },
    },
    openSession: async () => {
      openSessionCalls += 1;
      if (options.openSessionGate) await options.openSessionGate;
      return options.task === undefined ? { ok: true, session } : { ok: true, session, task: options.task };
    },
    autoTick: false,
    now: clock.now,
  });
  return {
    world, host, source, perceiver, actuator, cfg, snapshotCalls, clock, travelCalls,
    slotCalls,
    healSteps,
    confirmCalls,
    escCalls,
    openSessionCalls: () => openSessionCalls,
  };
}

async function started(world: WvdWorld, host: FakeHost): Promise<WvdWorld> {
  await world.start(host as unknown as WorldHost);
  await world.startSession();
  return world;
}

function tool(world: WvdWorld, name: string) {
  return world.tools().find((candidate) => candidate.name === name)!;
}

async function until(condition: () => boolean, label: string, budgetMs = 4000): Promise<void> {
  const deadline = Date.now() + budgetMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

const outcome = (value: string | ToolOutcome): ToolOutcome =>
  typeof value === 'string' ? { text: value } : value;

// ---------------------------------------------------------------------------------------------
// One tick
// ---------------------------------------------------------------------------------------------

describe('the tick', () => {
  it('captures once, observes once and issues the route policy\'s action', async () => {
    const { world, host, source, perceiver, actuator } = makeWorld();
    await started(world, host);

    await world.tick();

    expect(source.captures).toBe(1);
    expect(perceiver.observes).toBe(1);
    // dungeonmap with a chest and a budget → move → 移动至宝箱 (L)
    expect(actuator.calls).toEqual(walkOne());
    expect(host.pushed).toEqual([]);
  });

  it('sends one command and waits for the screen to answer it', async () => {
    const { world, host, actuator, perceiver, clock } = makeWorld();
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(walkOne());

    // The route re-derives 'move' on the next tick; the loop must not press L again while the map
    // is still on screen. This is the defect the review found: a stateless policy is not a memory.
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual(walkOne());

    // automoveStillSeconds passes with the screen unchanged: the walk never started. Since 2026-11-02
    // the farm does not wait here — it retries the cell once (the first refusal is often the map's
    // fade), and only a second refusal makes it unreachable, at which point the exit is the next stage.
    clock.advance(5000);
    await world.tick();
    expect(actuator.calls).toEqual([...walkOne(), ...walkOne()]);

    // The retry is refused as well: the chest is skipped, and with none left the farm leaves.
    clock.advance(100);
    await world.tick();
    clock.advance(5000);
    await world.tick();
    expect(actuator.calls).toEqual([...walkOne(), ...walkOne(), `key ${SCAN.EXIT} 60`]);
  });

  it('re-arms a command that changed nothing after the window, so a slow frame cannot freeze the loop', async () => {
    // Live 2026-11-08 13:30 (after a battle, the game drawing at 21 FPS): open-map was given up at a
    // 4 667 ms wait, the map opened *after* the give-up, and the route's next ask was refused on the
    // same screen epoch — 53 s frozen on a legible frame. A fresh ask after this window is the route
    // re-deriving the intent from the frame in hand, not a replay of the failed press.
    const { world, host, actuator, clock } = makeWorld({ observation: dungeonView });
    await started(world, host);

    await world.tick();                                   // one frame of the view: not yet a decision
    await world.tick();                                   // the second frame: the route may command
    expect(actuator.calls).toEqual([`key ${SCAN.G} 60`]);

    // mapOpenTimeoutMs passes with nothing opened: one minimap fallback, and the attempt restarts
    // (operator rule, 2026-11-14: a map key the game ignored is asked for again through the minimap).
    clock.advance(3_100);
    await world.tick();
    expect(actuator.calls).toEqual([`key ${SCAN.G} 60`, MINIMAP]);
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual([`key ${SCAN.G} 60`, MINIMAP]); // asked once, never repeated

    // The fallback's own bound passes with no map either: that is the command's failure, after which
    // the window below is measured.
    clock.advance(3_000);
    await world.tick();
    expect(actuator.calls).toEqual([`key ${SCAN.G} 60`, MINIMAP]);

    clock.advance(8_100);                                 // past the re-arm window: ask again
    await world.tick();
    expect(actuator.calls).toEqual([`key ${SCAN.G} 60`, MINIMAP, `key ${SCAN.G} 60`]);
  });

  it('sends a command that changed nothing again once the farm advances', async () => {
    // The guard is per screen epoch: a map that never opened is not pressed twice, but a readout that
    // moves is the farm advancing, and a command may be sent again from it.
    const { world, host, actuator, perceiver, clock } = makeWorld({ observation: dungeonView });
    await started(world, host);

    await world.tick();                                   // one frame of the view: not yet a decision
    expect(actuator.calls).toEqual([]);
    await world.tick();                                   // the second frame: the route may command
    expect(actuator.calls).toEqual([`key ${SCAN.G} 60`]);

    // mapOpenTimeoutMs passes with the 3-D view still up: the key changed nothing, so the minimap
    // is asked once (operator rule, 2026-11-14) and then the command is held.
    clock.advance(3_100);
    await world.tick();
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual([`key ${SCAN.G} 60`, MINIMAP]);

    // The farm advances: the map is up and the party moved. The guard clears, and the loop acts on
    // the new readout instead of staying silent.
    const moved = { ...dungeonMap, map: { ...mapOf(dungeonMap), player: { x: 12, y: 18 } } };
    perceiver.observation = moved;
    // The walk is a paced operation now (2026-11-07): the map's first frame is a transition, the
    // second is stable, and the pace must have passed since the previous operation.
    clock.advance(800);
    await world.tick();
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual([
      `key ${SCAN.G} 60`,
      MINIMAP,
      ...walkCalls(mapOf(moved)),
    ]);
  });

  it('does not open a second engine for a second concurrent startSession', async () => {
    let release = (): void => {};
    const openSessionGate = new Promise<void>((resolve) => { release = resolve; });
    const { world, host, openSessionCalls } = makeWorld({ openSessionGate });
    await world.start(host as unknown as WorldHost);

    const first = world.startSession();
    expect(await world.startSession()).toBe(false);
    release();

    expect(await first).toBe(true);
    expect(openSessionCalls()).toBe(1);
  });

  it('skips a tick rather than queueing it', async () => {
    const source = new ScriptedSource();
    let release = (): void => {};
    source.gate = new Promise<void>((resolve) => { release = resolve; });
    const { world, host, perceiver } = makeWorld({ source });
    await started(world, host);

    const first = world.tick();
    const second = world.tick();
    await until(() => source.captures === 1, 'the first capture');
    release();
    await Promise.all([first, second]);

    expect(source.captures).toBe(1);
    expect(perceiver.observes).toBe(1);
  });

  it('holds the nothing-perceived stop through a transition and stops when it persists', async () => {
    // Live 2026-11-02: a battle's fade read `unknown` at confidence 0 and ended an unattended run.
    // With the real settle window a blank frame is watched, not obeyed; a session that stays blank
    // still stops, with the same report.
    const { world, host, clock } = makeWorld({ observation: nothingSeen, cfg: { escalateSettleMs: 5_000 } });
    await started(world, host);

    await world.tick();
    expect(world.isRunning()).toBe(true);

    clock.advance(5_100);
    await world.tick();
    const stopped = host.pushed.filter((pushed) => pushed.event.type === 'wvd.stopped');
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.event.text).toContain('nothing');
    expect(world.isRunning()).toBe(false);
  });

  it('stops with a report when nothing was perceived', async () => {
    const { world, host, actuator } = makeWorld({ observation: nothingSeen });
    await started(world, host);

    await world.tick();

    expect(actuator.calls).toEqual([]);
    const stopped = host.pushed.filter((pushed) => pushed.event.type === 'wvd.stopped');
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.event.text).toContain('nothing');
    expect(world.isRunning()).toBe(false);
  });

  it('sends no input in a dry run', async () => {
    const { world, host, actuator } = makeWorld({ cfg: { dryRun: true } });
    await started(world, host);

    await world.tick();

    expect(actuator.calls).toEqual([]);
    expect(world.isRunning()).toBe(true);
  });

  it('retries a failing capture for three ticks, then treats the engine as absent', async () => {
    const source = new ScriptedSource();
    source.failures = 4;
    const { world, host, perceiver } = makeWorld({ source });
    await started(world, host);

    for (let index = 0; index < 3; index += 1) {
      await world.tick();
      expect(world.isRunning()).toBe(true);
    }
    expect(perceiver.observes).toBe(0);
    expect(host.pushed).toEqual([]);

    await world.tick();

    expect(world.isRunning()).toBe(false);
    const stopped = host.pushed.filter((pushed) => pushed.event.type === 'wvd.stopped');
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.event.text).toContain('capture');
  });
});

// ---------------------------------------------------------------------------------------------
// The chest QTE: the tick belongs to the bar, one press, then back to the route
// ---------------------------------------------------------------------------------------------

describe('the chest QTE', () => {
  it('times the bar before the policy acts, and presses Space once', async () => {
    const seen: QteTimingOptions[] = [];
    const timing: QteTimer = async (options) => {
      seen.push(options);
      await options.press();
      return {
      ok: true, v: 606, atMs: 120, target: 808, zone: { from: 694, to: 922 }, carryPx: 62, tapX: 700, restX: 809, restSettled: true,
      pressAtMs: 0, ackAtMs: 0, delayActualMs: 0, inputMs: null, tauS: null,
    };
    };
    const { world, host, actuator } = makeWorld({ observation: qteBar, timing });
    await started(world, host);

    await world.tick();

    expect(seen).toHaveLength(1);
    // The sub-loop's own bound comes from config, not from the caller's guess. The pass window is
    // the policy's judgement: the World hands the loop a `choosePass` carrying the configured floor,
    // and the loop itself no longer has a lead floor to pass in.
    expect(seen[0]!.budgetMs).toBe(WVD_DEFAULTS.qteSubLoopMs);
    // A bar with no measured park is planned with the measured prior slide, not with a switch.
    expect(seen[0]!.carryPx).toBe(QTE_CARRY_PRIOR_PX);
    // The disarm is Space (0x39), held for the configured duration — a key, not a tap, not a literal.
    expect(actuator.calls).toEqual([`key ${DISARM_SCAN} ${WVD_DEFAULTS.pressHoldMs}`]);
    // The success line is #18's fit input: the plan's delay is `delayMs` (every `atMs` is a clock
    // stamp, contracts §0.4), and the rest read says whether it settled.
    const pressed = host.logRecords.filter((line) => line.message.includes('chest QTE pressed'));
    expect(pressed).toHaveLength(1);
    expect(pressed[0]!.message).toContain('delayMs=120');
    expect(pressed[0]!.message).toContain('restX=809');
    expect(pressed[0]!.message).toContain('settled=true');
    // The bar's own zone and whether the park fell inside it (2026-11-18: the width is per encounter,
    // so the line has to carry it or a landing cannot be judged afterwards).
    expect(pressed[0]!.message).toContain('zone=228px 694..922');
    expect(pressed[0]!.message).toContain('landed=true');
    // The carry the plan applied and the signed timing error (2026-11-19: the two numbers a future
    // carry fit reads; restX 809 against target 808 at 606 px/s is +1.65 ms).
    expect(pressed[0]!.message).toContain('carry=62px');
    expect(pressed[0]!.message).toContain('errMs=2');
  });

  it('names a landing outside the zone this encounter drew, however wide the corpus zone was', async () => {
    // The zone is not a constant (operator rule 2026-11-18): the opener's chest-open state and the
    // chest's hidden difficulty set it per encounter, 20–600 px. The live bar's 39-px zones are the
    // case that matters — a park 74 px off the centre is *inside* the corpus's 224-px zone and outside
    // this bar's 39-px one, so the press line has to carry the width it was judged against.
    const timing: QteTimer = async () => ({
      ok: true, v: -996, atMs: 106, target: 808, zone: { from: 789, to: 828 }, carryPx: 34, tapX: 976.5,
      restX: 733.5, restSettled: true, pressAtMs: 0, ackAtMs: 0, delayActualMs: 106, inputMs: 75, tauS: 0.0466,
    });
    const { world, host } = makeWorld({ observation: qteBar, timing });
    await started(world, host);

    await world.tick();

    const pressed = host.logRecords.filter((line) => line.message.includes('chest QTE pressed'));
    expect(pressed).toHaveLength(1);
    expect(pressed[0]!.message).toContain('zone=39px 789..828');
    expect(pressed[0]!.message).toContain('landed=false');
  });

  it('does not press when the sub-loop gives up, and the tick carries on', async () => {
    let calls = 0;
    const timing: QteTimer = async () => {
      calls += 1;
      return { ok: false, reason: 'resolved' };
    };
    const { world, host, actuator } = makeWorld({ observation: qteBar, timing });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual([]);

    // A resolved pass is not a stop: the tick that follows asks the sub-loop again.
    await world.tick();
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(world.isRunning()).toBe(true);
  });

  it('re-rolls a bar the stop band refuses', async () => {
    // 2026-11-06: the hard 150 ms window floor is gone; the one "can this pass succeed" test is the
    // stop band. A pass the band refuses for the whole sub-loop is `no-reachable-zone`, and the
    // World cancels the bar (a free cancel) to let the panel pick another opener.
    const timing: QteTimer = async () => ({ ok: false, reason: 'no-reachable-zone' });
    const { world, host, actuator } = makeWorld({ observation: qteBar, timing });
    await started(world, host);

    await world.tick();

    expect(host.logRecords.some((record) => record.message.includes('chest QTE reroll 1/5'))).toBe(true);
    // The cancel is the bar's round ✕ — a tap, and no disarm key was pressed.
    expect(actuator.calls.some((call) => call.startsWith('tap'))).toBe(true);
    expect(actuator.calls.some((call) => call.startsWith('key '))).toBe(false);
    expect(world.isRunning()).toBe(true);
  });

  it('gives up on a bar the band refuses when the reroll budget is already spent', async () => {
    const timing: QteTimer = async () => ({ ok: false, reason: 'no-reachable-zone' });
    const { world, host } = makeWorld({ observation: qteBar, timing, cfg: { maxRerolls: 0 } });
    await started(world, host);

    await world.tick();

    expect(host.logRecords.some((record) => record.message.includes('no pass fit a zone to 95 %'))).toBe(true);
    expect(host.logRecords.some((record) => record.message.includes('chest QTE reroll'))).toBe(false);
    expect(world.isRunning()).toBe(true);
  });

  it('taps 解除 as the second attempt, not the last', async () => {
    // Operator rule 2026-11-15, after the 15-cycle run where the press resolved 34 of 46 chests and
    // the click resolved the other 12: the click is the **second attempt**. Waiting for the cap meant
    // five extra passes on every one of those twelve.
    const timing: QteTimer = async (options) => {
      await options.press();
      return {
        ok: true, v: 606, atMs: 120, target: 808, zone: { from: 694, to: 922 }, carryPx: 62, tapX: 700, restX: 809, restSettled: true,
        pressAtMs: 0, ackAtMs: 0, delayActualMs: 0, inputMs: null, tauS: null,
      };
    };
    const { world, host, actuator } = makeWorld({ observation: qteBar, timing });
    await started(world, host);

    for (let index = 0; index < QTE_FALLBACK_AFTER; index += 1) await world.tick();
    expect(actuator.calls.filter((call) => call.startsWith('key '))).toHaveLength(QTE_FALLBACK_AFTER);
    expect(actuator.calls.some((call) => call.startsWith('tap'))).toBe(false);

    await world.tick();                                  // the second attempt: the 解除 click
    expect(actuator.calls.at(-1)).toBe('tap 958,662');
    expect(host.logRecords.some((line) => line.message.includes('tapping 解除 at 958,662'))).toBe(true);
    expect(world.isRunning()).toBe(true);

    await world.tick();                                  // one click per bar, not a tap loop
    expect(actuator.calls.filter((call) => call === 'tap 958,662')).toHaveLength(1);

    // A bar that ignores the click still gets its passes; the spent budget then pokes 解除 blind.
    for (let index = 0; index < QTE_MAX_TRIES_PER_BAR; index += 1) await world.tick();
    expect(host.logRecords.some((line) => line.message.includes('poking 解除 blind until it goes'))).toBe(true);
    expect(actuator.calls.filter((call) => call === 'tap 958,662')).toHaveLength(2);
  });

  it('pokes 解除 blind once a second when the budget is spent, until the screen moves', async () => {
    // Operator rule 2026-11-15: when the passes are gone, stop analysing the bar and tap the control
    // blind, once a pace. The 13:07 hang was a bar where nothing at all was tapped for 180 s.
    //
    // The passes are **real presses** on a bar that stays (2026-11-18: the book counts presses, so a
    // refusing sub-loop no longer spends them — a bar that has answered starts over instead).
    const timing: QteTimer = async () => ({
      ok: true, v: 606, atMs: 120, target: 808, zone: { from: 694, to: 922 }, carryPx: 62, tapX: 700, restX: 809, restSettled: true,
      pressAtMs: 0, ackAtMs: 0, delayActualMs: 0, inputMs: null, tauS: null,
    });
    const { world, host, actuator, clock } = makeWorld({ observation: qteBar, timing });
    await started(world, host);

    // Six presses that the bar ignores: the budget is spent by pressing.
    for (let index = 0; index < QTE_MAX_TRIES_PER_BAR; index += 1) await world.tick();
    expect(actuator.calls.filter((call) => call === 'tap 958,662')).toHaveLength(1);

    await world.tick();                                   // inside the pace: nothing more this tick
    expect(actuator.calls.filter((call) => call === 'tap 958,662')).toHaveLength(1);

    clock.advance(1_000);
    await world.tick();                                   // a second later: poke it again
    expect(actuator.calls.filter((call) => call === 'tap 958,662')).toHaveLength(2);
    expect(world.isRunning()).toBe(true);
  });

  it('taps the loot card at its measured point, once per pace', async () => {
    const loot: Observation = { screen: 'drop-item-claim', atMs: 120, confidence: 0.6 };
    const { world, host, perceiver, actuator, clock } = makeWorld({ observation: loot });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,510']);
    clock.advance(100);
    await world.tick();                 // inside both the 400 ms interval and the 700 ms pace
    expect(actuator.calls).toEqual(['tap 960,510']);
    clock.advance(700);
    await world.tick();                 // past the pace and the configured interval: one more tap
    expect(actuator.calls).toEqual(['tap 960,510', 'tap 960,510']);

    perceiver.observation = dungeonMap; // the card left; the route moves on
    clock.advance(100);
    await world.tick();
    expect(world.isRunning()).toBe(true);
  });

  it('names the drop it claims, when the line was recorded', async () => {
    // The reader carries the drop's own name (operator, 2026-11-06: a drop the World has not seen is
    // named after the game's line and recorded), so the run's log says what it claimed.
    const loot: Observation = {
      screen: 'drop-item-claim',
      atMs: 120,
      confidence: 0.6,
      item: '10,000拜恩纸币',
    };
    const { world, host, actuator } = makeWorld({ observation: loot });
    await started(world, host);

    await world.tick();

    expect(actuator.calls).toEqual(['tap 960,510']);
    expect(
      host.logRecords.some((record) => record.message.includes('collected the loot card (10,000拜恩纸币)')),
    ).toBe(true);
  });

  it('logs the routine end of a bar at info, never warn', async () => {
    // The bar outlives the press by ~3 s; a dimmed 解除 still clears the perceiver floor, so every
    // tick after our own press re-enters and refuses with `resolved`. That is the normal end of a
    // pass, not a failure: read as a warning it is ~30 false alarms per chest.
    for (const reason of ['resolved', 'bar-gone'] as const) {
      let calls = 0;
      const timing: QteTimer = async () => {
        calls += 1;
        return { ok: false, reason };
      };
      const { world, host } = makeWorld({ observation: qteBar, timing });
      await started(world, host);

      await world.tick();
      await world.tick();

      expect(calls).toBe(2);
      expect(host.logRecords.filter((line) => line.level === 'warn')).toEqual([]);
      const noted = host.logRecords.filter((line) => line.message.includes(`was not pressed: ${reason}`));
      // One line per tick that asks: no once-per-bar state is added (decision 6), so the honest
      // count is one info line per entry, not one per bar.
      expect(noted).toHaveLength(2);
      expect(noted.every((line) => line.level === 'info')).toBe(true);
    }
  });

  it('keeps a refusal that wanted to act at warn', async () => {
    const timing: QteTimer = async () => ({ ok: false, reason: 'budget-spent' });
    const { world, host } = makeWorld({ observation: qteBar, timing });
    await started(world, host);

    await world.tick();

    const warned = host.logRecords.filter((line) => line.level === 'warn');
    expect(warned).toHaveLength(1);
    expect(warned[0]!.message).toContain('budget-spent');
  });

  it('leaves without a press when a stop lands during the sub-loop', async () => {
    let worldRef: WvdWorld | null = null;
    const timing: QteTimer = async (options) => {
      // A stop from the console lands while the sub-loop is working; the next press must not.
      await worldRef!.stop();
      const pressed = await options.press();
      return pressed.ok
        ? {
          ok: true, v: 0, atMs: 0, target: 0, zone: null, carryPx: 0, tapX: 0, restX: null, restSettled: false,
          pressAtMs: 0, ackAtMs: 0, delayActualMs: 0, inputMs: null, tauS: null,
        }
        : { ok: false, reason: 'press-refused' };
    };
    const made = makeWorld({ observation: qteBar, timing });
    worldRef = made.world;
    await started(made.world, made.host);

    await made.world.tick();

    expect(made.actuator.calls).toEqual([]);
    expect(made.world.isRunning()).toBe(false);
  });

  it('warns and keeps the session when the timer throws', async () => {
    // `timeQte` returns values for its sampler, but `press` and `now` are the World's closures: a
    // throw there must be a skipped press, not the tick's catch ending the session as "a module
    // failed".
    const timing: QteTimer = async () => {
      throw new Error('boom');
    };
    const { world, host } = makeWorld({ observation: qteBar, timing });
    await started(world, host);

    await world.tick();

    expect(world.isRunning()).toBe(true);
    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stopped')).toEqual([]);
    const warned = host.logRecords.filter((line) => line.level === 'warn');
    expect(warned).toHaveLength(1);
    expect(warned[0]!.message).toContain('could not be timed');
    expect(warned[0]!.message).toContain('boom');
  });

  it('does not time the bar when the client area is not 1920x1080', async () => {
    // The crop's origin is 1920-anchored (contracts §0.5); timing from another size would press
    // against the wrong pixels, so the composition root's invariant is enforced here.
    const seen: QteTimingOptions[] = [];
    const timing: QteTimer = async (options) => {
      seen.push(options);
      return { ok: false, reason: 'resolved' };
    };
    const source = new ScriptedSource();
    const { world, host, actuator } = makeWorld({ observation: qteBar, timing, source });
    await started(world, host);

    // The fake source is 1920x1080: the bar is timed.
    await world.tick();
    expect(seen).toHaveLength(1);

    // Another client size: nothing is sampled and nothing is pressed.
    source.capture = async (): Promise<Frame> => ({ ...frame(100), width: 2560, height: 1440 });
    await world.tick();
    expect(seen).toHaveLength(1);
    expect(actuator.calls).toEqual([]);
    expect(world.isRunning()).toBe(true);
    // The operator has to be able to fix the window: the warning names the size it saw.
    const warned = host.logRecords.filter(
      (line) => line.level === 'warn' && line.message.includes('not timing the chest QTE'),
    );
    expect(warned).toHaveLength(1);
    expect(warned[0]!.message).toContain('2560x1440');
  });

  it('feeds the press\'s measured carry distance and input leg into the next QTE call', async () => {
    // Operator rule 2026-11-05, reshaped 2026-11-19: the park now teaches a **distance** (the applied
    // carry plus the miss that remained), and the press's round trip remains the input leg.
    const seen: QteTimingOptions[] = [];
    const timing: QteTimer = async (options) => {
      seen.push(options);
      await options.press();
      return {
        ok: true, v: 606, atMs: 120, target: 808, zone: { from: 694, to: 922 }, carryPx: 62, tapX: 700, restX: 809, restSettled: true,
        pressAtMs: 0, ackAtMs: 64, delayActualMs: 120, inputMs: 60, tauS: 0.2,
      };
    };
    const { world, host, clock } = makeWorld({ observation: qteBar, timing });
    await started(world, host);

    await world.tick();
    expect(seen).toHaveLength(1);
    // A bar with no park yet is planned with the measured prior slide; the park replaces it below.
    expect(seen[0]!.carryPx).toBe(QTE_CARRY_PRIOR_PX);
    // The band is as honest as the carry's source (calibrated 2026-11-06): the prior is the ten parks'
    // ±0.08 s of slide (45 px), the bar's own park narrows it to 12 px.
    expect(seen[0]!.carrySpreadPx).toBe(45);
    expect(seen[0]!.latencySpreadMs).toBe(12);

    clock.advance(100);
    await world.tick();
    expect(seen).toHaveLength(2);
    // The press applied 62 px and parked 1 px past the target (restX 809 vs target 808, travelling with
    // v > 0), so the truth it saw was 63 px; the book folds it in at alpha 0.25: 34 + 0.25*(63-34).
    expect(seen[1]!.carryPx).toBeCloseTo(34 + 0.25 * (62 + 1 - 34), 6);
    expect(seen[1]!.carryMeasured).toBe(true);
    expect(seen[1]!.latencyMs).toBeCloseTo(64, 6);
    expect(seen[1]!.carrySpreadPx).toBe(12);
  });

  it('stops pressing a bar that will not resolve, after the spin guard, with one warning', async () => {
    // The 2026-10-31 bar was pressed 224 times in 4.5 min, every press a refusal (2026-11-06 data).
    // The guard counts **presses that went** (2026-11-18), so the bar here accepts them and stays.
    const seen: QteTimingOptions[] = [];
    const timing: QteTimer = async (options) => {
      seen.push(options);
      return {
        ok: true, v: 606, atMs: 120, target: 808, zone: { from: 694, to: 922 }, carryPx: 62, tapX: 700, restX: 809, restSettled: true,
        pressAtMs: 0, ackAtMs: 0, delayActualMs: 0, inputMs: null, tauS: null,
      };
    };
    const { world, host } = makeWorld({ observation: qteBar, timing });
    await started(world, host);

    for (let tick = 0; tick < 10; tick += 1) await world.tick();

    // QTE_MAX_TRIES_PER_BAR: six presses on one bar, then the blind poke (operator rule 2026-11-15 —
    // a spent bar is poked until it goes rather than left to the stall clock).
    expect(seen).toHaveLength(6);
    const warned = host.logRecords.filter((line) => line.message.includes('poking 解除 blind until it goes'));
    expect(warned).toHaveLength(1);
    expect(world.isRunning()).toBe(true);
  });

  it('sends no press in a dry run, even on the bar', async () => {
    const seen: QteTimingOptions[] = [];
    const timing: QteTimer = async (options) => {
      seen.push(options);
      await options.press();
      return {
      ok: true, v: 606, atMs: 120, target: 808, zone: { from: 694, to: 922 }, carryPx: 62, tapX: 700, restX: 809, restSettled: true,
      pressAtMs: 0, ackAtMs: 0, delayActualMs: 0, inputMs: null, tauS: null,
    };
    };
    const dry = makeWorld({ observation: qteBar, timing, cfg: { dryRun: true } });
    await started(dry.world, dry.host);

    await dry.world.tick();

    expect(seen).toEqual([]);
    expect(dry.actuator.calls).toEqual([]);

    // The same bar without the dry run does reach the sub-loop and the key, so the guard above
    // is the dry run and not "the QTE is never timed in this harness".
    const live = makeWorld({ observation: qteBar, timing });
    await started(live.world, live.host);
    await live.world.tick();
    expect(seen).toHaveLength(1);
    expect(live.actuator.calls).toEqual([`key ${DISARM_SCAN} ${WVD_DEFAULTS.pressHoldMs}`]);
  });

  it('reports the dry-run intent whatever the window size', async () => {
    // A dry run reports what it would do; the window-size refusal is a live-run gate, and the
    // operator reading a dry run must see the `would`, not a live-sounding "not timing".
    const source = new ScriptedSource();
    source.capture = async (): Promise<Frame> => ({ ...frame(100), width: 2560, height: 1440 });
    const seen: QteTimingOptions[] = [];
    const timing: QteTimer = async (options) => {
      seen.push(options);
      return { ok: false, reason: 'resolved' };
    };
    const { world, host } = makeWorld({ observation: qteBar, timing, source, cfg: { dryRun: true } });
    await started(world, host);

    await world.tick();

    expect(seen).toEqual([]);
    expect(host.logRecords.some((line) => line.message.includes('dry run, would time the chest QTE'))).toBe(true);
    expect(host.logRecords.some((line) => line.message.includes('not timing the chest QTE'))).toBe(false);
  });

  it('clears the opener click when the bar takes the screen, so a returning panel is clickable', async () => {
    // The panel dismisses into the bar: that is the click's answer, whether the bar is read now or
    // after it goes. If the record survived the bar, a panel that comes back would be "still in
    // flight" and the loop would wait out `openerPanelTimeoutMs` instead of choosing a card again.
    const timing: QteTimer = async () => ({ ok: false, reason: 'resolved' });
    const { world, host, perceiver, actuator, clock } = makeWorld({ observation: openerPanel, timing });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(['tap 963,784']);

    perceiver.observation = qteBar;
    clock.advance(100);
    await world.tick();
    expect(host.logRecords.some(
      (line) => line.message.includes('open-chest took effect: the screen is now chest-qte'),
    )).toBe(true);

    // The bar ended with the panel still up: the click is not outstanding, so the route chooses. The
    // returning panel's first frame is a transition for the pacer (the pace itself passed long ago),
    // so the card click waits for the panel to hold (operator rule 2026-11-03).
    perceiver.observation = openerPanel;
    clock.advance(800);
    await world.tick();                 // the first frame of the panel: not stable yet
    expect(actuator.calls).toEqual(['tap 963,784']);
    clock.advance(100);
    await world.tick();                 // the panel has held for two frames
    expect(actuator.calls).toEqual(['tap 963,784', 'tap 963,784']);
  });
});

// ---------------------------------------------------------------------------------------------
// One command at a time: the walk owns the loop until arrival (Critical 2)
// ---------------------------------------------------------------------------------------------

describe('a walk stays in flight through the screens it produces', () => {
  it('does not open the map again when the map closing is the walk itself', async () => {
    const { world, host, perceiver, actuator, source, clock } = makeWorld();
    await started(world, host);

    // On the map the route walks to a chest: L. The map closing on the next tick is the key
    // working, not the walk finishing, so it must not release the command.
    await world.tick();
    expect(actuator.calls).toEqual(walkOne());

    perceiver.observation = dungeonView;
    source.moving = true;
    for (let index = 0; index < 10; index += 1) {
      clock.advance(500);
      await world.tick();
    }
    // Five seconds of walking and nothing is sent: no G, no second L.
    expect(actuator.calls).toEqual(walkOne());
    expect(world.isRunning()).toBe(true);

    // The party stops. The scene has been still for automoveStillSeconds: arrival, and the route's
    // next decision (open the map from the 3D view) is allowed.
    source.moving = false;
    clock.advance(100);
    await world.tick();
    clock.advance(5_100);
    await world.tick();
    expect(actuator.calls).toEqual([
      ...walkOne(),
      `key ${SCAN.G} 60`,
    ]);
  });

  it('does not press on the battle\'s first frames: the settle window holds the sequence', async () => {
    // Operator rule 2026-11-04: the battle is turn-based, so the loop waits for a frame that has
    // stopped moving. The old branch pressed ~200 ms after the battle appeared, while the panel drew.
    const { world, host, actuator, clock } = makeWorld({
      observation: combatView, cfg: { battleSettleMs: 1_000, battleStepMs: 1_000 },
    });
    await started(world, host);

    await world.tick();                              // the battle's first frame
    expect(actuator.calls).toEqual([]);
    clock.advance(999);
    await world.tick();
    expect(actuator.calls).toEqual([]);
    clock.advance(1);
    await world.tick();                              // settled: the first operation
    expect(actuator.calls).toEqual(['tap 1231,708']);
  });

  it('casts a listed member\'s opener as two paced operations, before auto', async () => {
    // Operator rules: the ACTIVE member is filtered against the configured list (2026-11-02), and a
    // battle is turn-based — the cast is the slot and the resolving press as two operations, one per
    // pace, never two at the same time (2026-11-04).
    const reader: BattleMemberReader = { readActiveMember: async () => '爱丽丝' };
    const battle = { openers: [{ name: '爱丽丝', slot: '左下' as const, target: 'enemy' as const }], reader };
    const { world, host, actuator, slotCalls, confirmCalls, clock } = makeWorld({
      observation: combatView, battle, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);

    await world.tick();                              // the first read: one frame, not confirmed
    expect(slotCalls).toEqual([]);
    await world.tick();                              // the same name again: the slot
    expect(slotCalls).toEqual(['爱丽丝']);
    expect(confirmCalls).toEqual([]);
    expect(actuator.calls).toEqual([]);

    clock.advance(999);
    await world.tick();                              // inside the pace: nothing
    expect(confirmCalls).toEqual([]);

    clock.advance(1);
    await world.tick();                              // the resolving press
    expect(confirmCalls).toEqual(['1053,1006']);

    clock.advance(1_000);
    await world.tick();                              // 自動
    expect(actuator.calls).toEqual(['tap 1231,708']);
  });

  it("presses the panel's confirm on an unnamed frame: the cast it owes is not a click into an unknown screen", async () => {
    // Live 2026-11-07 22:00:11: the slot tap was sent, the skill panel (拉巴迪奥斯的秘术, 取消 / 確定)
    // came up over the battle, and the screen read 'unknown'. The route's own rule — an unnamed screen
    // is a wait, never a click — turned every tick into a wait, so the battle branch below never ran
    // and the confirm the sequence still owed was never dispatched: 48 s on the panel, run stopped.
    const reader: BattleMemberReader = { readActiveMember: async () => '爱丽丝' };
    const battle = { openers: [{ name: '爱丽丝', slot: '左下' as const, target: 'enemy' as const }], reader };
    const { world, host, perceiver, slotCalls, confirmCalls, clock } = makeWorld({
      observation: combatView, battle, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);

    await world.tick();                              // the first read: one frame, not confirmed
    await world.tick();                              // the same name again: the slot
    expect(slotCalls).toEqual(['爱丽丝']);

    perceiver.observation = refusedPanel;            // the skill panel: above a blank frame, below the act floor
    clock.advance(1_000);
    await world.tick();                              // the owed confirm, on the panel's own frame
    expect(confirmCalls).toEqual(['1053,1006']);
    expect(host.logRecords.some((line) => line.message.includes('確定'))).toBe(true);
  });

  it('still waits on an unnamed frame when the battle owes no operation', async () => {
    // The exception is the cast's own second half, not every unnamed frame: before the slot is sent,
    // the route's rule stands and nothing is pressed into a frame the loop cannot name.
    const reader: BattleMemberReader = { readActiveMember: async () => '爱丽丝' };
    const battle = { openers: [{ name: '爱丽丝', slot: '左下' as const, target: 'enemy' as const }], reader };
    const { world, host, perceiver, slotCalls, confirmCalls, clock } = makeWorld({
      observation: combatView, battle, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);

    await world.tick();                              // one frame of the turn card, not confirmed
    perceiver.observation = refusedPanel;            // the screen is lost before the command phase
    clock.advance(1_000);
    await world.tick();
    expect(slotCalls).toEqual([]);
    expect(confirmCalls).toEqual([]);
  });
  it('presses the confirm only once the panel is located, and at the point it is located', async () => {
    // Operator rule 2026-11-07: *read the panel and tap the confirmation once you see it.* The panel
    // moves between draws, so a fixed point lands on its body (the same panel was at y 975–1035 on
    // 2026-11-05 and y 976–1037 on 2026-11-07 and the fixed press resolved neither). The locator
    // answers the frame; null is "the panel is not drawn yet" and nothing is pressed.
    const reader: BattleMemberReader = { readActiveMember: async () => '爱丽丝' };
    let panel: Point | null = null;
    const battle = {
      openers: [{ name: '爱丽丝', slot: '左下' as const, target: 'enemy' as const }],
      reader,
      locateConfirm: async () => panel,
    };
    const { world, host, perceiver, confirmCalls, clock } = makeWorld({
      observation: combatView, battle, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);
    await world.tick();                              // the first read
    await world.tick();                              // the slot

    perceiver.observation = refusedPanel;            // the panel's frame, but the locator has not seen it
    clock.advance(1_000);
    await world.tick();
    expect(confirmCalls).toEqual([]);
    expect(host.logRecords.some((line) => line.message.includes('not on this frame'))).toBe(true);

    panel = { x: 1_048, y: 1_046 };                  // a later frame draws it, forty pixels lower
    clock.advance(1_000);
    await world.tick();
    expect(confirmCalls).toEqual(['1048,1046']);
  });

  it('does nothing but auto when the ACTIVE member is not on the opener list', async () => {
    const reader: BattleMemberReader = { readActiveMember: async () => '本杰明' };
    const battle = { openers: [{ name: '爱丽丝', slot: '左下' as const, target: 'enemy' as const }], reader };
    const { world, host, actuator, slotCalls, confirmCalls } = makeWorld({
      observation: combatView, battle, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);

    await world.tick();                        // the first read: one frame is not a decision
    expect(actuator.calls).toEqual([]);
    await world.tick();                        // the same name again: confirmed, the default runs
    expect(slotCalls).toEqual([]);
    expect(confirmCalls).toEqual([]);
    expect(actuator.calls).toEqual(['tap 1231,708']);
    expect(host.logRecords.some((line) => line.message.includes('not on the opener list'))).toBe(true);
  });

  it('reads the turn card, and says "not on the list", once — not once per tick', async () => {
    // The read is the step's own evidence, so it happens when the sequence is at the cast, not on
    // every frame of the pace. A log said once per tick is the console flood this pins away.
    let reads = 0;
    const reader: BattleMemberReader = { readActiveMember: async () => { reads += 1; return '本杰明'; } };
    const battle = { openers: [{ name: '爱丽丝', slot: '左下' as const, target: 'enemy' as const }], reader };
    const offBoth: Observation = { screen: 'combat', atMs: 100, confidence: 0.9, speedOn: false, autoOn: false };
    const speedOnView: Observation = { screen: 'combat', atMs: 100, confidence: 0.9, speedOn: true, autoOn: false };
    const { world, host, actuator, perceiver, clock } = makeWorld({
      observation: offBoth, battle, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);

    await world.tick();                       // 倍速 is off: its press comes first, nothing is read
    expect(reads).toBe(0);
    expect(actuator.calls).toEqual(['tap 691,708']);

    perceiver.observation = speedOnView;
    clock.advance(1_000);
    await world.tick();                       // 倍速 on: the first readable frame of two
    expect(reads).toBe(1);
    await world.tick();                       // the same answer again: confirmed, and not on the list
    expect(reads).toBe(2);
    const noted = () => host.logRecords.filter((record) => record.message.includes('not on the opener list')).length;
    expect(noted()).toBe(1);

    for (let index = 0; index < 5; index += 1) {
      clock.advance(100);
      await world.tick();
    }
    expect(reads).toBe(2);
    expect(noted()).toBe(1);
  });

  it('a battle entered with 自動 on is disengaged for the cast, then handed back to auto', async () => {
    // Operator rule 2026-11-04: 自動 off if it is on, use the opener skill once, then 自動 on. An auto
    // battle draws no command phase, so the card cannot be read and the cast cannot be sent until it
    // is off; the last step turns the battle back over to auto.
    let reads = 0;
    const reader: BattleMemberReader = { readActiveMember: async () => { reads += 1; return '爱丽丝'; } };
    const battle = { openers: [{ name: '爱丽丝', slot: '左下' as const, target: 'enemy' as const }], reader };
    const autoView: Observation = { screen: 'combat', atMs: 100, confidence: 0.9, speedOn: false, autoOn: true };
    const { world, host, actuator, perceiver, slotCalls, confirmCalls, clock } = makeWorld({
      observation: autoView, battle, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);

    await world.tick();                       // 倍速 first
    expect(actuator.calls).toEqual(['tap 691,708']);
    expect(reads).toBe(0);

    perceiver.observation = { ...autoView, speedOn: true };
    clock.advance(1_000);
    await world.tick();                       // 自動 off (the same toggle point)
    expect(actuator.calls).toEqual(['tap 691,708', 'tap 1231,708']);
    expect(reads).toBe(0);
    expect(host.logRecords.some((line) => line.message.includes('turned 自動 off'))).toBe(true);

    perceiver.observation = { ...autoView, speedOn: true, autoOn: false };
    clock.advance(1_000);
    await world.tick();                       // the command phase is the loop's: the first read
    expect(reads).toBe(1);
    expect(slotCalls).toEqual([]);
    await world.tick();                       // the same name again: confirmed, the slot
    expect(reads).toBe(2);
    expect(slotCalls).toEqual(['爱丽丝']);

    clock.advance(1_000);
    await world.tick();                       // the resolving press
    expect(confirmCalls).toEqual(['1053,1006']);

    clock.advance(1_000);
    await world.tick();                       // 自動 back on
    expect(actuator.calls).toEqual(['tap 691,708', 'tap 1231,708', 'tap 1231,708']);
  });

  it('casts the opener only in the first battle of the first cycle, and leaves the rest to 自動', async () => {
    // Operator rule 2026-11-04, refined: the disengage + cast belongs to the first battle of the first
    // cycle. Every later battle only needs 自動 on — no cast, and no turn-card read.
    let reads = 0;
    const reader: BattleMemberReader = { readActiveMember: async () => { reads += 1; return '爱丽丝'; } };
    const battle = { openers: [{ name: '爱丽丝', slot: '左下' as const, target: 'enemy' as const }], reader };
    const { world, host, actuator, perceiver, slotCalls, confirmCalls, clock } = makeWorld({
      observation: combatView, battle, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);

    // The first battle: the cast, then 自動.
    await world.tick();                        // the first read
    expect(slotCalls).toEqual([]);
    await world.tick();                        // the same name again: the slot
    expect(slotCalls).toEqual(['爱丽丝']);
    clock.advance(1_000);
    await world.tick();                        // the resolving press
    expect(confirmCalls).toEqual(['1053,1006']);
    clock.advance(1_000);
    await world.tick();                        // 自動 on
    expect(actuator.calls).toEqual(['tap 1231,708']);

    // The battle leaves, then a second one starts with 自動 off: only 自動 is pressed.
    perceiver.observation = dungeonView;
    clock.advance(1_000);
    await world.tick();
    clock.advance(1_000);
    await world.tick();
    perceiver.observation = combatView;
    clock.advance(1_000);
    await world.tick();
    expect(reads).toBe(2);                     // both reads belonged to the first battle
    expect(slotCalls).toEqual(['爱丽丝']);
    expect(confirmCalls).toEqual(['1053,1006']);
    expect(actuator.calls.filter((call) => call === 'tap 1231,708').length).toBe(2);
  });

  it('the next battle starts from its own settle window', async () => {
    // Review Focus 4: the sequence is not merely re-created, its settle window is respected too.
    const { world, host, actuator, perceiver, clock } = makeWorld({
      observation: combatView, cfg: { battleSettleMs: 1_000, battleStepMs: 1_000 },
    });
    await started(world, host);
    const presses = () => actuator.calls.filter((call) => call === 'tap 1231,708').length;

    await world.tick();                        // battle A's first frame
    expect(presses()).toBe(0);
    clock.advance(1_000);
    await world.tick();                        // battle A's settle passed
    expect(presses()).toBe(1);

    // The battle leaves (two named frames of another mode), then a new one starts.
    perceiver.observation = dungeonView;
    clock.advance(1_000);
    await world.tick();
    clock.advance(1_000);
    await world.tick();
    perceiver.observation = combatView;
    clock.advance(1_000);
    await world.tick();                        // battle B's first frame: its own settle
    expect(presses()).toBe(1);
    clock.advance(1_000);
    await world.tick();                        // B's settle passed: a fresh first operation
    expect(presses()).toBe(2);
  });

  it('treats an unreadable ACTIVE member as a miss, and waits for the panel before auto', async () => {
    // Live 2026-11-03 02:07: the first combat frame answers nothing — the party panel is drawn a beat
    // after the battle screen. The cast waits for a readable panel, and auto is never pressed while the
    // read is owed: auto would take the command phase the cast needs.
    const reader: BattleMemberReader = { readActiveMember: async () => null };
    const battle = { openers: [{ name: '爱丽丝', slot: '左下' as const, target: 'enemy' as const }], reader };
    const { world, host, actuator, slotCalls, clock } = makeWorld({
      observation: combatView, battle, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);

    await world.tick();
    expect(slotCalls).toEqual([]);
    expect(actuator.calls).toEqual([]);
    expect(host.logRecords.some((line) => line.message.includes('not readable yet'))).toBe(true);

    // The opener's timeout closes: the cast is given up and auto takes the battle.
    clock.advance(10_100);
    await world.tick();
    expect(slotCalls).toEqual([]);
    expect(actuator.calls).toEqual(['tap 1231,708']);
    expect(host.logRecords.filter((line) => line.message.includes('opener was given up')).length).toBe(1);
  });

  it('casts the opener once the panel becomes readable', async () => {
    // The 02:07 failure, fixed: null on the battle's first frame, 爱丽丝 on a later one.
    let answer: string | null = null;
    const reader: BattleMemberReader = { readActiveMember: async () => answer };
    const battle = { openers: [{ name: '爱丽丝', slot: '左下' as const, target: 'enemy' as const }], reader };
    const { world, host, slotCalls, clock } = makeWorld({
      observation: combatView, battle, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);

    await world.tick();
    expect(slotCalls).toEqual([]);

    answer = '爱丽丝';
    clock.advance(500);
    await world.tick();                       // one readable frame: not confirmed yet
    expect(slotCalls).toEqual([]);
    await world.tick();                       // the same name again: the cast
    expect(slotCalls).toEqual(['爱丽丝']);
  });

  it('presses auto again while the battle is still waiting at a command phase', async () => {
    // Operator rule 2026-11-02: auto is the battle's fallback — pressed until it is on. A press
    // swallowed while the opener's skill resolves must not leave the fight to the stall clock.
    const { world, host, actuator, clock } = makeWorld({
      observation: combatView, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(['tap 1231,708']);

    clock.advance(1_000);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 1231,708', 'tap 1231,708']);
  });

  it('stops pressing auto at the configured attempts, and says so once', async () => {
    // `autoBattleEnableAttempts` (contracts §8.5) is the cap the config already declared: three tries
    // by default, and a fourth is not a war of attrition on the button.
    const { world, host, actuator, clock } = makeWorld({
      observation: combatView, cfg: { battleSettleMs: 0, battleStepMs: 1_000, autoBattleEnableAttempts: 3 },
    });
    await started(world, host);
    for (let index = 0; index < 7; index += 1) {
      clock.advance(1_000);
      await world.tick();
    }
    const presses = actuator.calls.filter((call) => call === 'tap 1231,708').length;
    expect(presses).toBe(3);
    expect(host.logRecords.filter((record) => record.message.includes('自動 was pressed 3 times')).length).toBe(1);
  });

  it('re-arms the battle sequence for the next battle', async () => {
    const { world, host, actuator, perceiver, clock } = makeWorld({
      observation: combatView, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);
    await world.tick();
    expect(actuator.calls.filter((call) => call === 'tap 1231,708').length).toBe(1);

    // The battle leaves (two named frames of another mode), then a new one starts: fresh counts.
    perceiver.observation = dungeonView;
    clock.advance(1_000);
    await world.tick();
    clock.advance(1_000);
    await world.tick();
    perceiver.observation = combatView;
    clock.advance(1_000);
    await world.tick();
    expect(actuator.calls.filter((call) => call === 'tap 1231,708').length).toBe(2);
  });

  it('puts 倍速 first, then the opener, then 自動', async () => {
    // Operator rule 2026-11-03, the battle order: speed → opener → auto → finish. Both are toggles,
    // so each press waits for the frame to say its toggle is off.
    const reader: BattleMemberReader = { readActiveMember: async () => '爱丽丝' };
    const battle = { openers: [{ name: '爱丽丝', slot: '左下' as const, target: 'enemy' as const }], reader };
    const offBoth: Observation = { screen: 'combat', atMs: 100, confidence: 0.9, speedOn: false, autoOn: false };
    const speedOnView: Observation = { screen: 'combat', atMs: 100, confidence: 0.9, speedOn: true, autoOn: false };
    const { world, host, actuator, perceiver, slotCalls, confirmCalls, clock } = makeWorld({
      observation: offBoth, battle, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);

    await world.tick();                       // 1. multi-speed
    expect(actuator.calls).toEqual(['tap 691,708']);
    expect(slotCalls).toEqual([]);

    perceiver.observation = speedOnView;      // the game shows 倍速 on
    clock.advance(1_000);
    await world.tick();                       // 2. the first read
    expect(slotCalls).toEqual([]);
    await world.tick();                       // the same name again: the slot
    expect(slotCalls).toEqual(['爱丽丝']);

    clock.advance(1_000);
    await world.tick();                       // the resolving press
    expect(confirmCalls).toEqual(['1053,1006']);

    clock.advance(1_000);
    await world.tick();                       // 3. 自動
    expect(actuator.calls).toEqual(['tap 691,708', 'tap 1231,708']);
  });

  it('takes the first blessing row, and only one per pace', async () => {
    // Operator rule 2026-11-11: the harken's blessing choices are random and change daily, so the loop
    // never reads them - it always takes the first row.
    const blessing: Observation = {
      screen: 'blessing-choice',
      atMs: 100,
      confidence: 0.95,
      rows: [
        { at: { x: 960, y: 666 }, label: '魔力加护' },
        { at: { x: 960, y: 737 }, label: '玛纳加护' },
        { at: { x: 960, y: 806 }, label: '土攻加护' },
        { at: { x: 960, y: 914 }, label: '什么也不做' },
      ],
    };
    const { world, host, actuator, clock } = makeWorld({ observation: blessing });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,666']);
    expect(host.logRecords.some((line) => line.message.includes('blessing choice: taking the first row'))).toBe(true);

    // The page answers slowly: the same first row is not a second tap inside the pace.
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,666']);

    // Past the pace with the page still up: the first row is taken again (the game's answer is the
    // next frame's to give).
    clock.advance(1_000);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,666', 'tap 960,666']);
  });

  it('casts the opener once even when the auto press is retried', async () => {
    const reader: BattleMemberReader = { readActiveMember: async () => '爱丽丝' };
    const battle = { openers: [{ name: '爱丽丝', slot: '左下' as const, target: 'enemy' as const }], reader };
    const { world, host, slotCalls, confirmCalls, clock } = makeWorld({
      observation: combatView, battle, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);
    for (let index = 0; index < 8; index += 1) {
      clock.advance(1_000);
      await world.tick();
    }
    expect(slotCalls).toEqual(['爱丽丝']);
    expect(confirmCalls).toEqual(['1053,1006']);
  });

  it('puts the heal before the next command in the cycle pipeline', async () => {
    // Operator rule 2026-11-02, priority 1: safe before battle and after it. The battle sets the heal;
    // the next 3-D view tick spends it and sends nothing else, so the party is healed before the loop
    // asks it to open the map for the next chest. Priorities 2-4 (claim, skip, rest) come after.
    const { world, host, actuator, perceiver, clock } = makeWorld({
      observation: combatView, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);
    const healed = () => host.logRecords.filter((record) => record.message.includes('healed the party')).length;

    await world.tick();
    const fightCalls = actuator.calls.length;
    expect(fightCalls).toBeGreaterThan(0);

    // The battle leaves: the fight stays in flight until its screen answers (arrival), then the heal
    // starts on that tick — one step per frame, and no route command rides along with it.
    perceiver.observation = dungeonView;
    const healStarts = (): number => host.logRecords.filter((record) => record.message.includes('the heal starts')).length;
    // The heal's own card goes through its command stub; the assertion is that no **route** command
    // rides along on the tick the episode starts (the battle's own paced presses are not the route's).
    let callsAtHeal = -1;
    for (let index = 0; index < 20 && callsAtHeal < 0; index += 1) {
      const before = actuator.calls.length;
      clock.advance(500);
      await world.tick();
      if (healStarts() === 1) callsAtHeal = actuator.calls.length - before;
    }
    expect(healStarts()).toBe(1);
    expect(callsAtHeal).toBe(0);

    // The heal's four steps, each from the frame that names what it acts on; the close is verified by
    // the page leaving (operator rule 2026-11-07: only the next order, from the current stable frame).
    await runHeal(world, perceiver, clock);
    expect(healed()).toBe(1);

    // The heal owns the tick until a stable frame proves its page is gone, so the tick after it clears
    // that gate and the route's map press is the one after.
    clock.advance(500);
    await world.tick();
    clock.advance(500);
    await world.tick();
    // The episode's own taps came first (restore, close); the route's map press is the one after it.
    const after = actuator.calls.slice(fightCalls);
    expect(after.at(-1)).toBe(`key ${SCAN.G} 60`);
  });

  it('suspends the heal when a battle takes the frame, and resumes at the kept step', async () => {
    // Operator's design (2026-11-09): a battle is a **suspension**, not an abandonment — the episode keeps
    // the step it had reached and the loop dispatches the battle while it waits. The old sequence was
    // dropped by any named screen, which left its page open and fed the open/close loop.
    const { world, host, actuator, perceiver, clock, healSteps } = makeWorld({ observation: dungeonView });
    await started(world, host);
    const waits = (): number => host.logRecords.filter((record) => record.message.includes('suspended')).length;

    perceiver.observation = combatView;
    clock.advance(100);
    await world.tick();
    perceiver.observation = dungeonView;
    await tickUntilLogged(world, host, clock, 'the heal starts');
    await world.tick();                                   // the card, from the settled view
    expect(healSteps).toEqual(['card']);

    // The battle takes the frame: the episode waits, and the loop's own battle commands are sent.
    perceiver.observation = combatView;
    clock.advance(500);
    const calls = actuator.calls.length;
    await world.tick();
    expect(waits()).toBeGreaterThan(0);
    expect(healSteps).toEqual(['card']);
    clock.advance(1_000);
    await world.tick();
    expect(actuator.calls.length).toBeGreaterThan(calls);

    // The battle over, the page is up again: the episode resumes at the sparkle, not at the card.
    perceiver.observation = characterPageView;
    for (let index = 0; index < 3; index += 1) { clock.advance(500); await world.tick(); }
    expect(healSteps[0]).toBe('card');
    expect(healSteps[1]).toBe('sparkle');
  });

  it('yields the heal to the chest flow: the prompt is accepted, then the sparkle resumes', async () => {
    // Live 2026-11-09 08:36:50-08:38:21: the party walked onto a chest while the heal's CARD step waited
    // for the settled view. The suspension named the battle and the QTEs but not the chest's approach
    // and opening screens, so the episode held the tick: the 打开 prompt was never accepted, the heal
    // spent its 90 s deadline on a screen the route owns, and the farm then sat at chest-prompt.
    const { world, host, actuator, perceiver, clock, healSteps } = makeWorld({ observation: dungeonView });
    await started(world, host);

    // The battle owes the heal.
    perceiver.observation = combatView;
    clock.advance(100);
    await world.tick();

    // It starts on the settled farm view, and the card is sent from it first: the step the suspension
    // must keep is a **sent** one. (Suspending before the card is sent would pass even for an episode
    // that dropped the step — a step is only re-sent after its answer window, and no budget is spent
    // until it is given up.)
    perceiver.observation = dungeonView;
    await tickUntilLogged(world, host, clock, 'the heal starts');
    await world.tick();
    expect(healSteps).toEqual(['card']);

    // The party walks onto a chest: the tick is the route's, and the 打开 prompt is accepted.
    perceiver.observation = chestPrompt;
    const before = actuator.calls.length;
    clock.advance(500);
    await world.tick();
    expect(actuator.calls.slice(before)).toEqual(['tap 955,858']);
    // The episode kept its step: the heal sent nothing of its own while suspended.
    expect(healSteps).toEqual(['card']);

    // The chest flow over and the character page up: the resume is the sparkle — the step after the
    // card that was already sent, not the card again. The episode is the same one: a dropped sequence
    // is re-entered, and "the heal starts" would be logged a second time.
    const starts = (): number => host.logRecords.filter((record) => record.message.includes('the heal starts')).length;
    perceiver.observation = characterPageView;
    for (let index = 0; index < 3; index += 1) { clock.advance(500); await world.tick(); }
    expect(healSteps).toEqual(['card', 'sparkle']);
    expect(starts()).toBe(1);
  });

  it('closes a map that is in front of the heal: the episode owns the frame it acts on', async () => {
    // Run 9, 01:28:27-01:29:57: the exit had opened the map, the card step needed a settled view,
    // nothing closed the map, and the 90 s deadline read as a failure. P1 (2026-11-10): the episode
    // presses the loop's own map toggle and resumes - a frame in front of it is not a wait.
    const { world, host, actuator, perceiver, clock, healSteps } = makeWorld({ observation: dungeonView });
    await started(world, host);
    perceiver.observation = combatView;
    clock.advance(100);
    await world.tick();
    perceiver.observation = dungeonView;
    await tickUntilLogged(world, host, clock, 'the heal starts');
    await world.tick();
    expect(healSteps).toEqual(['card']);

    // The dungeon map takes the frame: the heal closes it with the loop's own toggle, and sends
    // nothing else on that tick.
    perceiver.observation = dungeonMap;
    const before = actuator.calls.length;
    clock.advance(1_000);
    await world.tick();
    expect(actuator.calls.slice(before)).toEqual([`key ${SCAN.G} 60`]);
    expect(healSteps).toEqual(['card']);

    // The map gone and the page up: the episode resumes at the sparkle, the step after its card.
    perceiver.observation = characterPageView;
    for (let index = 0; index < 3; index += 1) { clock.advance(1_000); await world.tick(); }
    expect(healSteps).toEqual(['card', 'sparkle']);
  });

  it('does not heal while the battle or the chest owns the screen, and heals once the mark has held', async () => {
    // Operator's rule (2026-12-02): the heal belongs AFTER the battle. A tap into a battle's frames
    // opens nothing — 2026-12-01 00:29:00 started an episode while the mode was battle, and it waited
    // two minutes for a page that could not exist. The mode machine holds a modal mode through unnamed
    // frames, so the licence waits for the frame's own evidence to hold (policy/danger.ts,
    // DANGER_HOLD_MS) before it releases the mode's claim.
    const { world, host, perceiver, clock, healSteps } = makeWorld({
      observation: dungeonView,
      party: { read: async () => true },
    });
    await started(world, host);
    const starts = (): number => host.logRecords.filter((record) => record.message.includes('the heal starts')).length;

    // The chest owes the heal, then the frame is the battle's (mode battle) under the danger ink.
    perceiver.observation = openerPanel;
    for (let index = 0; index < 2; index += 1) { clock.advance(1_000); await world.tick(); }
    perceiver.observation = { screen: 'drop-item-claim', atMs: 100, confidence: 1 };
    for (let index = 0; index < 2; index += 1) { clock.advance(100); await world.tick(); }
    // Two named battle frames: a modal mode is left only by named frames, and this is the mode the
    // episode started into on 2026-12-01 (00:28:51 `combat | battle`).
    perceiver.observation = combatView;
    for (let index = 0; index < 2; index += 1) { clock.advance(1_000); await world.tick(); }
    perceiver.observation = unknownButSeen;

    // Two frames of the mark are enough on the farm view, and not enough here: the battle owns the
    // screen. A second of it is still the battle's.
    for (let index = 0; index < 2; index += 1) { clock.advance(500); await world.tick(); }
    expect(starts()).toBe(0);
    clock.advance(2_000);
    await world.tick();
    expect(starts()).toBe(0);

    // Past the hold the frame's evidence outlives the mode's memory: the heal starts, once.
    await tickUntilLogged(world, host, clock, 'the heal starts');
    expect(starts()).toBe(1);
    expect(host.logRecords.some((record) => record.message.includes('battle'))).toBe(true);
    await world.tick();
    expect(healSteps).toEqual(['card']);
  });

  it('heals on an unnamed frame whose strip is in the danger ink, instead of stalling', async () => {
    // 2026-12-01 02:49:20 (run soak-100 seg-01): the low-HP vignette dims the evidence the farm view is
    // named by, so the loop answered 'unknown 0.20' for 1 383 ticks, pressed Esc five times into a frame
    // with no modal, and stopped on the 180 s clock — with the heal owed the whole time
    // ('the exit waits for the heal (owed)'). The strip's danger ink is the licence
    // (perception/party-strip.ts, policy/danger.ts): the episode starts from the frame nothing can name,
    // because the page and the dialog it acts on are templates the vignette cannot move.
    const { world, host, perceiver, clock, healSteps } = makeWorld({
      observation: dungeonView,
      party: { read: async () => true },
    });
    await started(world, host);
    const starts = (): number => host.logRecords.filter((record) => record.message.includes('the heal starts')).length;
    const stuck = (): number => host.logRecords.filter((record) => record.message.includes('wvd.stuck')).length;

    // A chest owes the heal (the open is its press, the loot its end), and the vignette then takes the
    // frame: nothing names it, and the mode is still the chest's — the licence must not need the mode
    // to have left, because on the night it did not (02:49:20, mode chest).
    perceiver.observation = openerPanel;
    for (let index = 0; index < 2; index += 1) { clock.advance(1_000); await world.tick(); }
    perceiver.observation = { screen: 'drop-item-claim', atMs: 100, confidence: 1 };
    for (let index = 0; index < 2; index += 1) { clock.advance(100); await world.tick(); }
    perceiver.observation = unknownButSeen;
    await tickUntilLogged(world, host, clock, 'the heal starts');
    expect(starts()).toBe(1);
    // The log says which evidence opened the door, so a run can be graded on it.
    expect(host.logRecords.some((record) => record.message.includes('danger ink'))).toBe(true);

    // The card is the first act, from the frame the loop could not name.
    await world.tick();
    expect(healSteps).toEqual(['card']);

    // The page proves itself by its own template, and the heal completes on the same screen.
    await runHeal(world, perceiver, clock);
    expect(host.logRecords.filter((record) => record.message.includes('healed the party')).length).toBe(1);
    // The frame that stalled the loop for 1 383 ticks never became a question.
    expect(stuck()).toBe(0);
  });

  it('heals once after a battle, and again after a chest, and not twice on the same view', async () => {
    const { world, host, perceiver, clock } = makeWorld({ observation: dungeonView });
    await started(world, host);
    const healed = () => host.logRecords.filter((record) => record.message.includes('healed the party')).length;

    // A battle, then the view: the heal is the operator's after-every-battle step. The fight's own
    // command stays in flight until its screen answers, so give the view a few ticks.
    perceiver.observation = combatView;
    clock.advance(100);
    await world.tick();
    expect(healed()).toBe(0);
    perceiver.observation = dungeonView;
    await tickUntilLogged(world, host, clock, 'the heal starts');
    await runHeal(world, perceiver, clock);
    expect(healed()).toBe(1);

    // The flag is spent: more view ticks do not heal again.
    for (let index = 0; index < 6; index += 1) { clock.advance(500); await world.tick(); }
    expect(healed()).toBe(1);

    // A chest sets it again: the opener panel's press is the open (one successful press, one chest),
    // then the loot, then the view.
    perceiver.observation = openerPanel;
    for (let index = 0; index < 2; index += 1) { clock.advance(1_000); await world.tick(); }
    perceiver.observation = { screen: 'drop-item-claim', atMs: 100, confidence: 1 };
    for (let index = 0; index < 2; index += 1) { clock.advance(1_000); await world.tick(); }
    perceiver.observation = dungeonView;
    await tickUntilLogged(world, host, clock, 'the heal starts');
    await runHeal(world, perceiver, clock);
    expect(healed()).toBe(2);
  });

  it('does not start the heal while the chest still owns the game mode', async () => {
    // Live 2026-11-09 04:53-04:56: the chest's post-loot animation interleaves `chest-opening` and the
    // walking view; the heal started on one of the walking frames, opened the page into the animation,
    // was abandoned by it, and the page-close branch then fought the animation (open/close, repeating).
    // A modal mode is left only by two named frames of the next one, and that is the gate.
    const { world, host, perceiver, clock } = makeWorld({ observation: dungeonView });
    await started(world, host);
    const starts = (): number => host.logRecords.filter((record) => record.message.includes('the heal starts')).length;

    // The chest's open is the opener press (one successful press, one chest), then its loot: the debt
    // arms at the open, and the heal still may not start until the walking view has held.
    perceiver.observation = openerPanel;
    for (let index = 0; index < 2; index += 1) { clock.advance(1_000); await world.tick(); }
    perceiver.observation = { screen: 'drop-item-claim', atMs: 100, confidence: 1 };
    for (let index = 0; index < 2; index += 1) { clock.advance(100); await world.tick(); }
    // The chest's last screen closes its interval; one walking frame is not the chest being over.
    perceiver.observation = dungeonView;
    clock.advance(100);
    await world.tick();
    expect(starts()).toBe(0);
    // The second walking frame leaves the modal mode, but the view has still not held for the settled
    // fact (three frames): the page is owed, the card is not pressed into the aftermath.
    // The second walking frame leaves the modal mode: the episode may start now (its card step then
    // waits for the stricter settled fact).
    for (let index = 0; index < 20 && starts() === 0; index += 1) { clock.advance(500); await world.tick(); }
    expect(starts()).toBe(1);
  });

  it('waits out an unnamed page after the card instead of giving up on it', async () => {
    // Live 2026-11-09 03:33: the card opened the page **under the battle's XP/level-up animation**, the
    // frames in between read unknown 0.20, and the heal's 12 s bound spent itself on them — the heal gave
    // up and the World's page-close branch then closed the page it had just opened (0 heals in the run).
    // An unnamed frame is not the heal's time: it must still be waiting when the page is finally named.
    const { world, host, perceiver, clock } = makeWorld({ observation: dungeonView });
    await started(world, host);
    const healed = (): number => host.logRecords.filter((record) => record.message.includes('healed the party')).length;
    const starts = (): number => host.logRecords.filter((record) => record.message.includes('the heal starts')).length;

    perceiver.observation = combatView;
    clock.advance(100);
    await world.tick();
    perceiver.observation = dungeonView;
    await tickUntilLogged(world, host, clock, 'the heal starts');
    await world.tick();                                   // the card, from the walking view

    // The page is open under an animation no reader can name: the episode waits (an unnamed frame is a
    // wait, not an interruption) and only the episode's wall clock could end it.
    perceiver.observation = { screen: 'unknown', atMs: 100, confidence: 0.2 };
    for (let index = 0; index < 14; index += 1) { clock.advance(1_000); await world.tick(); }
    expect(starts()).toBe(1);
    expect(host.logRecords.some((record) => record.message.includes('failed'))).toBe(false);

    // The page and its dialog are named late: the episode resumes from the step it owed and completes.
    await runHeal(world, perceiver, clock);
    expect(healed()).toBe(1);
  });

  it('heals after every Nth completed battle, and not before', async () => {
    // The operator's matrix (2026-11-09): healAfterBattles = 2 is "every second battle", chests off.
    const { world, host, perceiver, clock } = makeWorld({
      observation: combatView,
      cfg: { healAfterBattles: 2, healAfterChests: 0, battleSettleMs: 0 },
    });
    await started(world, host);
    const healed = (): number => host.logRecords.filter((record) => record.message.includes('healed the party')).length;

    await world.tick();                                   // the first battle
    perceiver.observation = dungeonView;
    // A battle is completed only after a sustained second out of it (BATTLE_DWELL_TICKS, 2026-11-19):
    // ten ticks of the map, so the first battle is counted before the second one starts.
    for (let index = 0; index < 12; index += 1) { clock.advance(500); await world.tick(); }
    expect(healed()).toBe(0);

    perceiver.observation = combatView;                   // the second battle completes the count
    clock.advance(100);
    await world.tick();
    perceiver.observation = dungeonView;
    await tickUntilLogged(world, host, clock, 'the heal starts');
    await runHeal(world, perceiver, clock);
    expect(healed()).toBe(1);
  });

  it('re-arms the heal after a give-up instead of losing the debt', async () => {
    // The regression that made every heal fix a new one: the flag was cleared before the sequence ran, so
    // a give-up left the party unhealed for good and the recovery closed the page. The debt now survives
    // one give-up and re-arms after the backoff.
    // The stall clock is the test's to keep out of the way: the give-up takes 38 s of unnamed frames,
    // which is past a default 30 s "no progress" question the run does not ask here.
    const { world, host, perceiver, clock } = makeWorld({ observation: dungeonView, cfg: { stallStopSeconds: 600 } });
    await started(world, host);
    const starts = (): number => host.logRecords.filter((record) => record.message.includes('the heal starts')).length;

    perceiver.observation = combatView;
    clock.advance(100);
    await world.tick();
    perceiver.observation = dungeonView;
    await tickUntilLogged(world, host, clock, 'the heal starts');
    await world.tick();                                   // the card

    // The page never comes: unnamed frames until the episode's 90 s wall clock ends it. Ticks stop at the
    // give-up itself: an unnamed frame with no heal on it is the classifier's question, and the test is
    // about the debt, not the escalation.
    perceiver.observation = { screen: 'unknown', atMs: 100, confidence: 0.2 };
    const gaveUp = (): boolean => host.logRecords.some((record) => record.message.includes('the debt re-arms'));
    for (let index = 0; index < 100 && !gaveUp(); index += 1) { clock.advance(1_000); await world.tick(); }
    expect(gaveUp()).toBe(true);

    // The view is back: the debt is still owed, so a fresh attempt starts.
    perceiver.observation = dungeonView;
    await tickUntilLogged(world, host, clock, 'the heal starts');
    expect(starts()).toBe(2);
  });

  it('does not read a long heal as a stall: the heal\'s own steps are progress', async () => {
    // Live 2026-11-14: every `wvd.stuck` of the run fired 3-10 s after "healed the party". The heal is
    // the farm working, so its own steps are progress exactly like a rest under way (world.ts
    // `#advanceRestGate`, "a rest under way is a known pause, not a stall"). A heal that really hangs
    // is still bounded by the episode's own 90 s deadline.
    const { world, host, perceiver, clock, healSteps } = makeWorld({
      observation: dungeonView,
      // The question's own timeout, so a RED run does not wait out the shipped 90 s question.
      cfg: { escalateTimeoutMs: 25 },
    });
    await started(world, host);

    // A battle owes the heal.
    perceiver.observation = combatView;
    clock.advance(100);
    await world.tick();
    perceiver.observation = dungeonView;
    await tickUntilLogged(world, host, clock, 'the heal starts');
    const healStartAt = clock.at;
    clock.advance(1_000);
    await world.tick();                                   // the card, from the settled view
    expect(healSteps).toEqual(['card']);

    // The episode sends its steps from the frames that name each one, and the clock moves well past
    // the stall-escalate threshold (a quarter of `stallStopSeconds`, 30 s at the shipped default)
    // while it does. One frame per tick is the heal's own pace.
    const frames: ReadonlyArray<readonly [Observation, number]> = [
      [characterPageView, 2], [quickHealView, 2], [characterPageView, 2], [dungeonView, 3],
    ];
    for (const [screen, count] of frames) {
      perceiver.observation = screen;
      for (let index = 0; index < count; index += 1) { clock.advance(8_000); await world.tick(); }
    }
    const thresholdMs = (WVD_DEFAULTS.stallStopSeconds * 1_000) / 4;
    expect(clock.at - healStartAt).toBeGreaterThan(thresholdMs);
    expect(healSteps.length).toBeGreaterThanOrEqual(2);

    // The heal ended, and the loop never asked about a heal that was working.
    expect(host.logRecords.some((record) => record.message.includes('healed the party'))).toBe(true);
    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(0);

    // And the tick after it is the route's: the run carries on, not stopped by the stall clock.
    clock.advance(500);
    await world.tick();
    expect(world.isRunning()).toBe(true);
    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(0);
  });

  it('answers a walk with the chest prompt, whose animation defeats the stillness rule', async () => {
    // The live failure of 2026-11-01: the prompt appeared 4 s into the walk, its highlight animates
    // (two captures 0.5 s apart differed on 394k pixels), the scene never stood still, the walk
    // never arrived, and the loop escalated instead of pressing 打开.
    const { world, host, perceiver, actuator, source, clock } = makeWorld();
    await started(world, host);
    await world.tick();
    expect(actuator.calls).toEqual(walkOne());

    perceiver.observation = dungeonView;
    source.moving = true;
    for (let index = 0; index < 6; index += 1) {
      clock.advance(500);
      await world.tick();
    }
    expect(actuator.calls).toEqual(walkOne());

    // Every frame is still different (the prompt animates), yet the screen is the arrival evidence.
    perceiver.observation = chestPrompt;
    clock.advance(100);
    await world.tick();
    expect(host.logRecords.some((record) => record.message.includes('arrived: the screen is chest-prompt'))).toBe(true);
    expect(actuator.calls.at(-1)).toBe('tap 955,858');
  });

  it('treats a readout that moves under an open map as the walk starting, not as arrival', async () => {
    // navigation §3d: automove does not care whether the map is open, so the party can walk with the
    // map up. The readout moving is the walk, and arrival is the scene standing still.
    const { world, host, perceiver, actuator, clock } = makeWorld();
    await started(world, host);
    await world.tick();
    expect(actuator.calls).toEqual(walkOne());

    const walked = { ...dungeonMap, map: { ...mapOf(dungeonMap), player: { x: 11, y: 19 } } };
    perceiver.observation = walked;
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual(walkOne());

    clock.advance(5_100);
    await world.tick();
    // Arrival releases the walk, and the map is still open at a chest, so the route walks again —
    // aimed from where the readout now says the party is.
    expect(actuator.calls).toEqual([...walkOne(), ...walkCalls(mapOf(walked))]);
  });
});

// ---------------------------------------------------------------------------------------------
// Every command is gated on the screen it is valid on (Important 1)
// ---------------------------------------------------------------------------------------------

describe('the command gates', () => {
  it('presses F on the map, and opens the map first when the exit is decided elsewhere', async () => {
    const { world, host, perceiver, actuator, clock } = makeWorld({ observation: emptyMap });
    await started(world, host);

    // On the map, F is 移動至出口: the one screen where the exit command is valid. The harness pins the
    // chest sight's hold to 0, so the first empty read is the answer here; the hold has its own tests.
    await world.tick();
    expect(actuator.calls).toEqual([`key ${SCAN.EXIT} 60`]);

    // The map closed and the party walked: the walk is outstanding, so nothing is sent.
    perceiver.observation = dungeonView;
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual([`key ${SCAN.EXIT} 60`]);

    // Arrival, still with no chest budget: the route asks for the exit from the 3D view, where F is
    // 調査. The loop opens the map instead, and the next tick presses F from the map.
    clock.advance(5_100);
    await world.tick();
    expect(actuator.calls).toEqual([
      `key ${SCAN.EXIT} 60`,
      `key ${SCAN.G} 60`,
    ]);
  });

  it('does not leave the farm floor on one empty map frame', async () => {
    // Measured 2026-11-14 on a 13-cycle soak: cycles 8 and 10 opened the map at the doorstep, read no
    // chest and ordered the exit inside the same second — and cycle 8's own exit walk put a
    // chest-opening screen up nine seconds later, so the floor had a chest the read missed. One frame
    // may not be the answer (operator rule 2026-11-14, policy/chest-sight.ts).
    const { world, host, actuator, clock } = makeWorld({
      observation: emptyMap, cfg: { chestSightHoldMs: CHEST_SIGHT_HOLD_MS },
    });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual([]);
    expect(host.logRecords.some((line) => line.message.includes('the map reads no chest; holding'))).toBe(true);

    // Still inside the hold: the reads pile up and the exit stays unsent.
    clock.advance(CHEST_SIGHT_HOLD_MS - 200);
    await world.tick();
    expect(actuator.calls).toEqual([]);

    // The hold is spent: now the empty read is the floor's answer and F may go.
    clock.advance(200);
    await world.tick();
    expect(actuator.calls).toEqual([`key ${SCAN.EXIT} 60`]);
    expect(host.logRecords.some((line) => line.message.includes('the map has read no chest for the whole hold'))).toBe(true);
  });

  it('takes a chest the map draws a moment later, instead of having left the floor', async () => {
    // The point of the hold: the floor is kept while the empty read is unconfirmed, so a chest icon
    // that lands on a later frame is still the farm's — a drawn chest is evidence at once.
    const { world, host, perceiver, actuator, clock } = makeWorld({
      observation: emptyMap, cfg: { chestSightHoldMs: CHEST_SIGHT_HOLD_MS },
    });
    await started(world, host);
    await world.tick();
    expect(actuator.calls).toEqual([]);

    clock.advance(400);
    perceiver.observation = dungeonMap;
    await world.tick();
    expect(actuator.calls).toEqual(walkOne());
  });

  it('refuses to open the map from the map: G there is 移動至目的地', async () => {
    // A model answer can name any intent. On the map, `open-map` is an unintended automove, so the
    // loop refuses it rather than pressing G.
    const doubtedMap: Observation = { ...dungeonMap, confidence: 0.3 };
    const { world, host, actuator } = makeWorld({ observation: doubtedMap, cfg: { escalateTimeoutMs: 5000 } });
    await started(world, host);
    const tick = world.tick();
    await until(() => host.pushed.length === 1, 'the question');

    const answer = outcome(await tool(world, 'wvd_resume').handler({ intent: { kind: 'open-map' } }, CTX));
    expect(answer.failed).toBeUndefined();
    await tick;

    expect(actuator.calls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// The task entry hands the party to the loop
// ---------------------------------------------------------------------------------------------

describe('the task entry hand-off', () => {
  /** An entry that starts no walk: the test walks the fake frame clock itself. */
  const entryTask = (entered: () => void): SessionTask => ({
    enter: async () => {
      entered();
      return { ok: true, steps: 1, ms: 1 };
    },
    runScript: async () => ({ ok: true, steps: 0, ms: 0 }),
    abort: () => {},
  });

  it('holds the first command until the walk the entry started arrives', async () => {
    let enters = 0;
    const { world, host, actuator, source, clock } = makeWorld({
      observation: dungeonView,
      task: entryTask(() => { enters += 1; }),
    });
    await started(world, host);
    expect(enters).toBe(1);

    // The entry's 自动移动 is under way: every frame is a new scene, so the loop sends nothing.
    source.moving = true;
    await world.tick();
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual([]);

    // The party stands: the stillness window starts on the frame it stopped on, and only a full
    // automoveStillSeconds releases the walk — the same arrival rule as the loop's own move.
    source.moving = false;
    await world.tick();
    clock.advance(4_900);
    await world.tick();
    expect(actuator.calls).toEqual([]);

    clock.advance(200);
    await world.tick();
    // Arrival releases the hand-off and the route's first command goes out in the same tick.
    expect(actuator.calls).toEqual([`key ${SCAN.G} 60`]);
  });
});

// ---------------------------------------------------------------------------------------------
// Stalls are the loop's
// ---------------------------------------------------------------------------------------------

describe('the stall policy', () => {
  it('turns no progress into an escalation, and the escalation into the fallback', async () => {
    const { world, host, actuator, clock } = makeWorld({
      observation: waiting,
      cfg: { stallStopSeconds: 1, escalateTimeoutMs: 25 },
    });
    await started(world, host);

    await world.tick();
    expect(host.pushed).toEqual([]);

    clock.advance(600);
    await world.tick();

    const stuck = host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck');
    expect(stuck).toHaveLength(1);
    // no answer → the policy's own recovery: open the map (G twice), never `F` blind — on the 3D
    // view F is 調査, and the exit is only a command on the map (navigation §3d)
    expect(actuator.calls).toEqual([`key ${SCAN.G} 60`]);
  });

  it('stops at stallStopSeconds, after the escalation has had its chance', async () => {
    const { world, host, clock } = makeWorld({
      observation: waiting,
      cfg: { stallStopSeconds: 1, escalateTimeoutMs: 10000 },
    });
    await started(world, host);

    await world.tick();
    clock.advance(600);
    const paused = world.tick();
    await until(() => host.pushed.length === 1, 'the question');
    clock.advance(500);
    // a diagnosis-only answer closes the question without redirecting the loop
    const answer = outcome(await tool(world, 'wvd_resume').handler({}, CTX));
    expect(answer.failed).toBeUndefined();
    await paused;

    clock.advance(500);
    await world.tick();

    expect(world.isRunning()).toBe(false);
    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stopped')).toHaveLength(1);
  });

  it('does not count an alternating screen as progress', async () => {
    const { world, host, perceiver, clock } = makeWorld({
      cfg: { stallStopSeconds: 4, escalateTimeoutMs: 25 },
    });
    await started(world, host);
    await world.tick(); // map read #1: progress, one command sent

    // The screen alternates, but the party never moves and no chest disappears. A loop that calls
    // that progress never asks for help, however stuck the farm is.
    for (const next of [dungeonView, dungeonMap, dungeonView]) {
      perceiver.observation = next;
      clock.advance(400);
      await world.tick();
    }

    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(1);
  });

  it('cooldowns after a timeout instead of asking again on the next tick', async () => {
    const { world, host, clock } = makeWorld({
      observation: waiting,
      cfg: { stallStopSeconds: 10, escalateTimeoutMs: 200 },
    });
    await started(world, host);

    await world.tick();
    clock.advance(3000);
    await world.tick(); // escalates and times out; the fallback runs
    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(1);

    clock.advance(100); // inside the cooldown, still stalled
    await world.tick();
    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(1);

    clock.advance(200); // past the cooldown
    await world.tick();
    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------------------------
// The character page: a menu the loop finishes (operator rule 2026-11-03)
// ---------------------------------------------------------------------------------------------

describe('the character page', () => {
  it('never opens the map from a page frame, or from a frame that has not held', async () => {
    // Live 2026-11-07 23:39 / 2026-11-08 00:00: the route pressed open-map, the frame was the page, the
    // page block closed it, and the route asked again — twenty seconds a turn, for minutes.
    const page: Observation = { screen: 'character-page', atMs: 100, confidence: 1, at: { x: 699, y: 1_012 } };
    const { world, host, actuator } = makeWorld({ observation: page });
    await started(world, host);
    for (let index = 0; index < 6; index += 1) await world.tick();
    expect(actuator.calls.filter((call) => call === 'key ' + SCAN.G + ' 60')).toEqual([]);
  });

  it('closes a page, and the next frame proves it', async () => {
    // Operator rule 2026-11-03: after open and heal there shall be a close of the character panel, so
    // go back to the dungeon. The page is a named screen now, so the close is verified, not hoped for.
    const page: Observation = { screen: 'character-page', atMs: 100, confidence: 1, at: { x: 699, y: 1_012 } };
    const { world, host, actuator, perceiver, clock, escCalls } = makeWorld({ observation: page });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(['tap 699,1012']);

    // The page is still up: one tap per pace (700 ms), and the cap says so once.
    for (let index = 0; index < 4; index += 1) { clock.advance(800); await world.tick(); }
    expect(actuator.calls.filter((call) => call === 'tap 699,1012')).toHaveLength(3);
    expect(host.logRecords.filter((line) => line.message.includes('did not close after 3 taps')).length).toBe(1);
    // A page that takes no close is a lost screen, and the measured way out is one Esc — not the
    // stall clock (live 2026-11-07 22:34: three presses returned ok, the page stayed, and the loop
    // waited ~45 s for the escalation to do what this press does at once).
    // The cap's way out goes through the command seam: the World's session field is not the tick's.
    expect(escCalls).toEqual(['esc']);

    // The page left: nothing more is sent.
    perceiver.observation = dungeonView;
    clock.advance(200);
    await world.tick();
    expect(actuator.calls.filter((call) => call === 'tap 699,1012')).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------------------------
// The game's mode: which pipeline owns the screen (operator rule 2026-11-03)
// ---------------------------------------------------------------------------------------------

describe('the mode owns the screens inside it', () => {
  const asked = (host: FakeHost) => host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck');

  it('does not ask about the unnamed frames inside a battle', async () => {
    // The measured case: a member died, the revive QTE draws (testdata/battle-2026-11-02/revive-qte.jpg,
    // unknown 0.80) and the loop used to spend a 90 s question on a battle it was already in.
    const { world, host, perceiver, clock } = makeWorld({ observation: combatView });
    await started(world, host);
    await world.tick();                        // the command phase: battle

    perceiver.observation = unknownButSeen;    // the revive QTE / a skill's resolution
    for (let index = 0; index < 6; index += 1) {
      clock.advance(500);
      await world.tick();
    }
    expect(asked(host)).toHaveLength(0);

    perceiver.observation = combatView;        // the battle carries on
    clock.advance(500);
    await world.tick();
    expect(asked(host)).toHaveLength(0);
  });

  it('does not ask about the unnamed frames inside a chest', async () => {
    const { world, host, perceiver, clock } = makeWorld({ observation: chestPrompt });
    await started(world, host);
    await world.tick();                        // the prompt: chest

    perceiver.observation = unknownButSeen;    // the lid's animation
    for (let index = 0; index < 6; index += 1) {
      clock.advance(500);
      await world.tick();
    }
    expect(asked(host)).toHaveLength(0);
  });

  it('still asks about an unnamed frame outside any mode', async () => {
    const { world, host } = makeWorld({ observation: unknownButSeen, cfg: { escalateTimeoutMs: 20 } });
    await started(world, host);

    await world.tick();

    expect(asked(host)).toHaveLength(1);
  });

  it('reports the mode in the console status', async () => {
    const { world, host } = makeWorld({ observation: combatView });
    await started(world, host);
    await world.tick();

    const status = await world.invoke('wvd-console', 'status');
    if (!status.ok) throw new Error('the status call failed');
    expect((status.value as { mode?: string }).mode).toBe('battle');
  });
});

// ---------------------------------------------------------------------------------------------
// The escalation exchange
// ---------------------------------------------------------------------------------------------

describe('the escalation exchange', () => {
  it('pushes exactly one event with one blob, then resumes with the fallback at the timeout', async () => {
    const { world, host, actuator, snapshotCalls, cfg } = makeWorld({
      observation: unknownButSeen,
      cfg: { escalateTimeoutMs: 25, escalationImageWidth: 1280 },
    });
    await started(world, host);

    await world.tick();

    const stuck = host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck');
    expect(stuck).toHaveLength(1);
    expect(stuck[0]!.opts?.trigger).toBe('flush');
    expect(stuck[0]!.event.tags).toEqual(['snapshot']);
    expect(stuck[0]!.contextDelivery).toBe('deliver');
    expect(stuck[0]!.event.blobs).toHaveLength(1);
    expect(stuck[0]!.event.blobs![0]!.mime).toBe('image/jpeg');
    expect(stuck[0]!.event.blobs![0]!.fallbackText).toBe('screenshot 1280×720');
    expect(stuck[0]!.event.text).toContain('Question:');
    // the snapshot is a second capture at the configured width, not a re-encode of the verdict frame
    expect(snapshotCalls).toEqual([cfg.escalationImageWidth]);
    // nobody answered, so the loop took its own recovery: an unnamed screen is one Esc
    expect(actuator.calls).toEqual([`key ${SCAN.ESC} 60`]);
    // exactly one question, counting pushes: the hourly budget is the loop's
    expect(world.escalationsThisHour()).toBe(1);
  });

  it('files the frame the reader judged, not a second capture', async () => {
    // The evidence rule (2026-11-08): a second capture is a different instant, and twice a saved frame
    // showed the page an `Esc` had just opened while the loop had escalated a correct dungeon. The
    // question now carries the pixels of the frame the verdict was taken on — filed, lossless, beside
    // it — so a triage script re-classifies the same picture the loop saw.
    const source = new ScriptedSource();
    source.script = (atMs) => ({
      atMs,
      width: 8,
      height: 8,
      toRgba: async () => {
        const data = new Uint8Array(8 * 8 * 4);
        for (let index = 0; index < data.length; index += 4) {
          data[index] = 0x42;
          data[index + 3] = 255;
        }
        return { data, width: 8, height: 8 };
      },
    });
    const { world, host, actuator, snapshotCalls } = makeWorld({
      source,
      observation: unknownButSeen,
      cfg: { escalateTimeoutMs: 20, escalationImageWidth: 8 },
    });
    await started(world, host);

    await world.tick();

    const stuck = host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck');
    expect(stuck).toHaveLength(1);
    // No second capture: the evidence did not come from the window.
    expect(snapshotCalls).toEqual([]);
    const blobs = stuck[0]!.event.blobs!;
    expect(blobs.map((blob) => blob.mime)).toEqual(['image/jpeg', 'image/png']);
    const pngBytes = blobs[1]!.bytes;
    if (pngBytes === undefined) throw new Error('the lossless blob carries no bytes');
    const png = decodePng(Buffer.from(pngBytes));
    expect([png.width, png.height]).toEqual([8, 8]);
    expect(Array.from(png.data.subarray(0, 4))).toEqual([0x42, 0, 0, 255]);
    // The fallback is unchanged: an unnamed frame is one Esc.
    expect(actuator.calls).toEqual([`key ${SCAN.ESC} 60`]);
  });

  it('raises the main character\'s death to Coo once, and presses nothing', async () => {
    // Operator rule 2026-11-05: the death is Coo's decision (close the game and the PC?). There is no
    // recovery module, and the escalation's fallback is a wait: a death cutscene is not a screen to
    // press into.
    const dead: Observation = { screen: 'main-character-dead', atMs: 100, confidence: 0.9 };
    const { world, host, actuator } = makeWorld({ observation: dead, cfg: { escalateTimeoutMs: 25 } });
    await started(world, host);

    // One frame of a greyscale scene is a fade to black passing through (DEATH_FRAMES): the question
    // waits for the scene to hold.
    await world.tick();
    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(0);
    await world.tick();
    await world.tick();
    const stuck = host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck');
    expect(stuck).toHaveLength(1);
    expect(stuck[0]!.event.text).toContain('Question:');
    expect(actuator.calls).toEqual([]);
    expect(world.isRunning()).toBe(true);

    await world.tick();                        // the same death: one question, not one per tick
    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(1);
  });

  it('does not stop on a fade to black that passes through the death rule', async () => {
    // Measured live 2026-11-15 10:32:08: the map closed for a walk, the frame dimmed, the greyscale
    // rule named the death scene, and stopOnDeath ended a run whose party was unhurt and walking to a
    // chest. A fade passes through greyscale for a frame or two; the scene holds until the player acts.
    const fade: Observation = { screen: 'main-character-dead', atMs: 100, confidence: 0.9 };
    const { world, host, perceiver, actuator } = makeWorld({ observation: fade, cfg: { stopOnDeath: true } });
    await started(world, host);

    await world.tick();                        // one dim frame: nothing yet
    expect(world.isRunning()).toBe(true);
    expect(actuator.calls).toEqual([]);

    perceiver.observation = dungeonView;       // the fade passes; the party is walking
    await world.tick();
    expect(world.isRunning()).toBe(true);

    // The counter is consecutive: a dim frame after a named one starts over, and still does not stop.
    perceiver.observation = fade;
    await world.tick();
    await world.tick();
    expect(world.isRunning()).toBe(true);
  });

  it('stops the session on a death when stopOnDeath is set (the unattended run)', async () => {
    // The operator's farm run (2026-11-05) wants the stop, not a question nobody answers: the death
    // ends the session with the frame attached, and nothing is pressed.
    const dead: Observation = { screen: 'main-character-dead', atMs: 100, confidence: 0.9 };
    const { world, host, actuator } = makeWorld({ observation: dead, cfg: { stopOnDeath: true, escalateTimeoutMs: 25 } });
    await started(world, host);

    await world.tick();
    await world.tick();
    await world.tick();

    expect(world.isRunning()).toBe(false);
    expect(actuator.calls).toEqual([]);
    const note = host.pushed.find((pushed) => pushed.event.type === 'wvd.note');
    expect(note?.event.text).toContain('the main character died');
    expect(note?.event.blobs).toHaveLength(1);
    expect(host.pushed.some((pushed) => pushed.event.type === 'wvd.stopped')).toBe(true);
    expect(host.pushed.some((pushed) => pushed.event.type === 'wvd.stuck')).toBe(false);
  });

  it('closes a party member\'s revive prompt and carries on, one press per death', async () => {
    // Operator rule 2026-11-14: *resume* — the loop answers the revive QTE. The modal's close X is
    // measured at (1857,1004) on both recorded frames; two frames make a death, one press closes it,
    // the farm continues, and a later death is a fresh press.
    const revive: Observation = { screen: 'revive-qte', atMs: 100, confidence: 0.85 };
    const { world, host, actuator, clock, perceiver } = makeWorld({ observation: revive, cfg: { stopOnDeath: false } });
    await started(world, host);

    await world.tick();                                  // one frame: the modal may still be drawing
    expect(actuator.calls).toEqual([]);
    await world.tick();                                  // two frames: a member is down
    expect(actuator.calls).toEqual(['tap 1857,1004']);
    expect(world.isRunning()).toBe(true);
    expect(host.logRecords.some((line) => line.message.includes('closed the revive prompt'))).toBe(true);

    await world.tick();                                  // one press per death, not per tick
    expect(actuator.calls).toEqual(['tap 1857,1004']);

    // The prompt clears and the battle resumes; a later death is a fresh one.
    perceiver.observation = dungeonView;
    clock.advance(100);
    await world.tick();
    perceiver.observation = revive;
    clock.advance(100);
    await world.tick();
    clock.advance(100);
    await world.tick();
    expect(actuator.calls.filter((call) => call === 'tap 1857,1004')).toHaveLength(2);
    expect(world.isRunning()).toBe(true);
  });

  it('plays the revive trial when it can be won, and presses no ✕', async () => {
    // 2026-12-01: the prompt is a trial. When the action reports it resolved, the World logs it and
    // leaves the party alone — the ✕ is the fallback, not the answer.
    const revive: Observation = { screen: 'revive-qte', atMs: 100, confidence: 0.85 };
    const { world, host, actuator } = makeWorld({
      observation: revive,
      cfg: { stopOnDeath: false },
      reviveQte: async () => ({
        ok: true, reason: 'resolved', presses: 1, misses: 0, loops: 3, engagedAtMs: 0, firstPressAtMs: 1_200,
      }),
    });
    await started(world, host);
    await world.tick();
    await world.tick();

    // The binding owns the trial's taps; the World itself presses nothing.
    expect(actuator.calls).toEqual([]);
    expect(host.logRecords.some((line) => line.message.includes('revived (presses 1, sweeps 3'))).toBe(true);
    expect(world.isRunning()).toBe(true);
  });

  it('passes the run log into the revive trial, so its steps land in the log', async () => {
    // Operator, 2026-12-01: the reason must be in the run log, step by step, like the chest QTE's line.
    const revive: Observation = { screen: 'revive-qte', atMs: 100, confidence: 0.85 };
    const { world, host } = makeWorld({
      observation: revive,
      cfg: { stopOnDeath: false },
      reviveQte: async (log) => {
        log('revive QTE: frame atMs=10 rF=214.0 rV=300.0 s=250.0');
        log('revive QTE: end reason=closed presses=0 misses=0 sweeps=1');
        return {
          ok: false, reason: 'closed', presses: 0, misses: 0, loops: 1, engagedAtMs: 0, firstPressAtMs: null,
        };
      },
    });
    await started(world, host);
    await world.tick();
    await world.tick();

    expect(host.logRecords.some((line) => line.message.includes('revive QTE: frame atMs=10'))).toBe(true);
    expect(host.logRecords.some((line) => line.message.includes('revive QTE: end reason=closed'))).toBe(true);
  });

  it('stops the session on a party death when stopOnDeath is set (the unattended run)', async () => {
    // Operator goal 2026-11-14: revive QTE means a hard stop. The same modal that is closed when the
    // run wants to carry on ends the session when it asked for the stop — nothing is pressed, and the
    // frame goes with the note exactly as the main character death does.
    const revive: Observation = { screen: 'revive-qte', atMs: 100, confidence: 0.85 };
    const { world, host, actuator } = makeWorld({ observation: revive, cfg: { stopOnDeath: true } });
    await started(world, host);

    await world.tick();                        // one frame: the modal may still be drawing
    expect(world.isRunning()).toBe(true);
    await world.tick();                        // two frames: a member is down

    expect(world.isRunning()).toBe(false);
    expect(actuator.calls).toEqual([]);
    const note = host.pushed.find((pushed) => pushed.event.type === 'wvd.note');
    expect(note?.event.text).toContain('a party member is down');
    expect(host.pushed.some((pushed) => pushed.event.type === 'wvd.stopped')).toBe(true);
  });

  it('spends one 再起之火 on a party wipe, once, and carries on', async () => {
    // Operator ruling 2026-12-01: 再起 is the default option. The wipe branch owns the tick while the
    // screen is up, so no chest, map, battle or escalation may act on it; two frames make a wipe, one
    // press spends one charge, and a lingering screen is not a tap loop.
    const wipe: Observation = { screen: 'party-wipe', atMs: 100, confidence: 0.9 };
    let calls = 0;
    const { world, host, actuator } = makeWorld({
      observation: wipe,
      cfg: { stopOnDeath: false, escalateTimeoutMs: 20 },
      reviveFull: async () => { calls += 1; return { ok: true, reason: 'rose', charges: 3 }; },
    });
    await started(world, host);

    await world.tick();                          // one frame: the screen may still be drawing
    expect(calls).toBe(0);
    await world.tick();                          // two frames: the wipe is answered
    expect(calls).toBe(1);
    await world.tick();                          // still up: one press per wipe
    expect(calls).toBe(1);

    expect(world.isRunning()).toBe(true);
    // The branch returns on every tick, so nothing else ran: no input, no question.
    expect(actuator.calls).toEqual([]);
    expect(host.pushed.some((pushed) => pushed.event.type === 'wvd.stuck')).toBe(false);
    expect(host.logRecords.some((line) => line.message.includes('rose again'))).toBe(true);
  });

  it('absorbs the rise animation instead of escalating on it', async () => {
    // The rise reads unnamed at 0.2 for a few seconds (measured 2026-12-01 22:43). The wipe's settle
    // window absorbs those frames: no `wvd.stuck`, no Esc ladder, just the wait for `combat`.
    const wipe: Observation = { screen: 'party-wipe', atMs: 100, confidence: 0.9 };
    const { world, host, clock, perceiver } = makeWorld({
      observation: wipe,
      cfg: { stopOnDeath: false, escalateTimeoutMs: 20 },
      reviveFull: async () => ({ ok: true, reason: 'rose', charges: 3 }),
    });
    await started(world, host);
    await world.tick();
    await world.tick();                          // the press: the settle window arms here

    perceiver.observation = unknownButSeen;      // the rise animation
    clock.advance(200);
    await world.tick();
    clock.advance(200);
    await world.tick();

    expect(host.pushed.some((pushed) => pushed.event.type === 'wvd.stuck')).toBe(false);
    expect(world.isRunning()).toBe(true);

    // A named frame ends the window and the loop is back in business.
    perceiver.observation = dungeonView;
    clock.advance(200);
    await world.tick();
    expect(world.isRunning()).toBe(true);
  });

  it('ends the session and presses nothing when no 再起之火 is left', async () => {
    // The operator's other half: with the chances spent, the machine is powered down. The World never
    // presses 接受死亡 itself — the decision to give up is not the loop's.
    const wipe: Observation = { screen: 'party-wipe', atMs: 100, confidence: 0.9 };
    const { world, host, actuator } = makeWorld({
      observation: wipe,
      cfg: { stopOnDeath: false },
      reviveFull: async () => ({ ok: false, reason: 'exhausted', charges: 0 }),
    });
    await started(world, host);

    await world.tick();
    await world.tick();

    expect(world.isRunning()).toBe(false);
    expect(actuator.calls).toEqual([]);
    const note = host.pushed.find((pushed) => pushed.event.type === 'wvd.note');
    expect(note?.event.text).toContain('no full revival is left');
    expect(host.pushed.some((pushed) => pushed.event.type === 'wvd.stopped')).toBe(true);
  });

  it('checks image support wrapped, so a throwing endpoint still gets the question', async () => {
    const host = new FakeHost();
    host.acceptsThrows = true;
    const { world } = makeWorld({ observation: unknownButSeen, cfg: { escalateTimeoutMs: 20 }, host });
    await started(world, host);

    await world.tick();

    const stuck = host.pushed.find((pushed) => pushed.event.type === 'wvd.stuck')!;
    expect(stuck.event.text).toContain('Question:');
  });

  it('still sends the question when the endpoint cannot show images', async () => {
    const host = new FakeHost();
    host.acceptsImage = false;
    const { world } = makeWorld({ observation: unknownButSeen, cfg: { escalateTimeoutMs: 20 }, host });
    await started(world, host);

    await world.tick();

    const stuck = host.pushed.find((pushed) => pushed.event.type === 'wvd.stuck')!;
    expect(stuck.event.blobs).toHaveLength(1);
    expect(stuck.event.text.toLowerCase()).toContain('cannot');
  });

  it('says so when the screenshot could not be captured at all', async () => {
    const { world, host } = makeWorld({
      observation: unknownButSeen,
      cfg: { escalateTimeoutMs: 20 },
      screenshot: () => null,
    });
    await started(world, host);

    await world.tick();

    const stuck = host.pushed.find((pushed) => pushed.event.type === 'wvd.stuck')!;
    expect(stuck.event.blobs).toBeUndefined();
    expect(stuck.event.text).toContain('could not be captured');
  });

  it('does not ask about an unnamed screen that resolves inside the settle window', async () => {
    // The chest panel's fade: unnamed for a few ticks, then the panel. It must not spend a question
    // (and the operator's 90 s) on a transition the next frames answer — measured 2026-10-31, both
    // chest runs paid 90 s for exactly these frames.
    const { world, host, perceiver, clock } = makeWorld({
      observation: unknownButSeen,
      cfg: { escalateSettleMs: 1_000, escalateTimeoutMs: 25 },
    });
    await started(world, host);

    await world.tick();                  // the fade's first unnamed frame
    clock.advance(150);
    await world.tick();                  // unnamed, 150 ms in
    perceiver.observation = dungeonMap;  // the panel settles
    clock.advance(150);
    await world.tick();

    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(0);
  });

  it('asks about an unnamed screen once it outlasts the settle window', async () => {
    const { world, host, clock } = makeWorld({
      observation: unknownButSeen,
      cfg: { escalateSettleMs: 1_000, escalateTimeoutMs: 25 },
    });
    await started(world, host);

    await world.tick();                  // unnamed since this tick
    clock.advance(900);
    await world.tick();                  // 900 ms: still settling
    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(0);

    clock.advance(200);                  // 1 100 ms: it has outlasted the window
    await world.tick();
    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(1);
  });

  it('asks the game for its map about a 3-D-looking frame before the question', async () => {
    // Operator rule 2026-11-03: the 3-D view can read unnamed (a bright scene fills the title band,
    // the menu legend draws a panel — t-mvy23qe2). The map states the floor in text, so the loop
    // presses it once before it spends the model's 90 s question.
    const { world, host, actuator } = makeWorld({ observation: dungeonLikeUnknown, cfg: { escalateTimeoutMs: 25 } });
    await started(world, host);

    await world.tick();

    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(0);
    expect(actuator.calls).toEqual(['key ' + SCAN.G + ' 60']);
    expect(host.logRecords.some((record) => record.message.includes('opening the map to ask the game'))).toBe(true);
  });

  it('asks once: a frame still unnamed after the map press becomes the question', async () => {
    const { world, host } = makeWorld({ observation: dungeonLikeUnknown, cfg: { escalateTimeoutMs: 25 } });
    await started(world, host);

    await world.tick();   // the map press
    await world.tick();   // still unnamed: the question

    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(1);
    expect(host.logRecords.filter((record) => record.message.includes('opening the map to ask the game'))).toHaveLength(1);
  });

  it('a map that opens after the press settles the frame without a question', async () => {
    const { world, host, perceiver, actuator, clock } = makeWorld({ observation: dungeonLikeUnknown, cfg: { escalateTimeoutMs: 25 } });
    await started(world, host);

    await world.tick();                  // the map press
    perceiver.observation = dungeonMap;  // the game answered with its map
    clock.advance(500);
    await world.tick();

    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(0);
    expect(actuator.calls.slice(0, 2)).toEqual(['key ' + SCAN.G + ' 60']);
  });

  it('says "cooling down" once per cooldown, not once per tick', async () => {
    const { world, host, clock } = makeWorld({
      observation: unknownButSeen,
      cfg: { escalateSettleMs: 1_000, escalateTimeoutMs: 100 },
    });
    await started(world, host);

    await world.tick();
    clock.advance(1_100);
    await world.tick();                  // asks; the question times out and the cooldown opens

    clock.advance(10);
    await world.tick();
    clock.advance(10);
    await world.tick();

    const cooling = () => host.logRecords.filter((record) => record.message.includes('cooling down'));
    expect(cooling()).toHaveLength(1);
  });

  it('does not wait when the host archived the event instead of delivering it', async () => {
    const host = new FakeHost();
    host.delivery = 'archive-only';
    const { world, actuator } = makeWorld({ observation: unknownButSeen, cfg: { escalateTimeoutMs: 30000 }, host });
    await started(world, host);

    const start = Date.now();
    await world.tick();
    expect(Date.now() - start).toBeLessThan(2000);
    expect(actuator.calls).toEqual([`key ${SCAN.ESC} 60`]);
  });

  it('a stop during the snapshot capture asks nothing and sends nothing', async () => {
    let release = (): void => {};
    const snapshotGate = new Promise<void>((resolve) => { release = resolve; });
    const { world, host, actuator, snapshotCalls } = makeWorld({
      observation: unknownButSeen,
      cfg: { escalateTimeoutMs: 5000 },
      snapshotGate,
    });
    await started(world, host);

    const tick = world.tick();
    await until(() => snapshotCalls.length === 1, 'the snapshot capture');
    await world.stop();
    release();
    await tick;

    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(0);
    expect(actuator.calls).toEqual([]);
  });

  it('treats a push that throws as undelivered and takes the fallback', async () => {
    const host = new FakeHost();
    host.failPush = true;
    const { world, actuator } = makeWorld({ observation: unknownButSeen, cfg: { escalateTimeoutMs: 30000 }, host });
    await started(world, host);

    await world.tick();

    expect(actuator.calls).toEqual([`key ${SCAN.ESC} 60`]);
  });

  it('treats a discarded question as undelivered and takes the fallback', async () => {
    const { world, host, actuator } = makeWorld({ observation: unknownButSeen, cfg: { escalateTimeoutMs: 30000 } });
    await started(world, host);

    const tick = world.tick();
    await until(() => host.pushed.length === 1, 'the question');
    const cursor = host.pushed[0]!.cursor;
    const envelope = { cursor, type: 'wvd.stuck', source: 'wvd', ts: '', text: '', origin: 'external' } as EventEnvelope;
    world.onEventsSettled([envelope], 'discarded');
    await tick;

    expect(actuator.calls).toEqual([`key ${SCAN.ESC} 60`]);
  });

  it('resumes with the answer\'s intent, and refuses a second answer', async () => {
    const { world, host, actuator } = makeWorld({ observation: unknownButSeen, cfg: { escalateTimeoutMs: 5000 } });
    await started(world, host);

    const tick = world.tick();
    await until(() => host.pushed.length === 1, 'the question');

    const resume = tool(world, 'wvd_resume');
    const answered = outcome(await resume.handler({ intent: { kind: 'open-map' }, note: 'map was closed' }, CTX));
    expect(answered.failed).toBeUndefined();
    expect(answered.text).toBe('resumed: the loop takes open-map');
    await tick;

    // the intent the model named, not the fallback
    expect(actuator.calls).toEqual([`key ${SCAN.G} 60`]);

    // a late answer hears "nothing is waiting" before its arguments are even looked at
    const late = outcome(await resume.handler({ intent: { kind: 'dance' } }, CTX));
    expect(late.failed).toBe(true);
    expect(late.text).toBe('not resumed: nothing is waiting for an answer');
  });

  it('names the fallback when an answer arrives after the timeout', async () => {
    const { world, host } = makeWorld({ observation: unknownButSeen, cfg: { escalateTimeoutMs: 20 } });
    await started(world, host);
    await world.tick();

    const late = outcome(await tool(world, 'wvd_resume').handler({}, CTX));
    expect(late.failed).toBe(true);
    expect(late.text).toContain('expired');
    // the fallback is screen-chosen: an unnamed screen takes one Esc (policy/recover.ts)
    expect(late.text).toContain('pressed Esc once');
  });
});

// ---------------------------------------------------------------------------------------------
// The tools
// ---------------------------------------------------------------------------------------------

describe('the tools', () => {
  it('wvd_status reports the session in prose', async () => {
    const { world, host } = makeWorld();
    await started(world, host);
    await world.tick();

    const status = outcome(await tool(world, 'wvd_status').handler({}, CTX));
    expect(status.failed).toBeUndefined();
    expect(status.text).toContain('session running');
    expect(status.text).toContain('last intent');
    expect(status.text).not.toMatch(/^\{/);
  });

  it('wvd_look captures, observes and returns the frame as a blob', async () => {
    const { world, host, source, snapshotCalls } = makeWorld();
    await started(world, host);

    const look = outcome(await tool(world, 'wvd_look').handler({}, CTX));

    expect(source.captures).toBe(1);
    expect(look.failed).toBeUndefined();
    expect(look.text).toContain('Image 1280×720');
    expect(look.blobs).toHaveLength(1);
    const blob = look.blobs![0]!;
    expect('mime' in blob ? blob.mime : null).toBe('image/jpeg');
    expect(blob.fallbackText).toBe('screenshot 1280×720');
    expect(snapshotCalls).toEqual([1280]);
  });

  it('wvd_look refuses when no session is running', async () => {
    const { world } = makeWorld();
    const look = outcome(await tool(world, 'wvd_look').handler({}, CTX));
    expect(look.failed).toBe(true);
    expect(look.text).toContain('no session');
  });

  it('wvd_act refuses unless a question is waiting', async () => {
    const { world, host, actuator } = makeWorld();
    await started(world, host);

    const act = outcome(await tool(world, 'wvd_act').handler({ kind: 'tap', x: 10, y: 10 }, CTX));

    expect(act.failed).toBe(true);
    expect(act.text).toContain('no question is waiting');
    expect(actuator.calls).toEqual([]);
  });

  it('wvd_act scales image pixels onto the window and refuses what is outside the image', async () => {
    const { world, host, actuator } = makeWorld({ observation: unknownButSeen, cfg: { escalateTimeoutMs: 5000 } });
    await started(world, host);
    const tick = world.tick();
    await until(() => host.pushed.length === 1, 'the question');

    const act = tool(world, 'wvd_act');
    const sent = outcome(await act.handler({ kind: 'tap', x: 960, y: 540 }, CTX));
    expect(sent.failed).toBeUndefined();
    expect(sent.text).toBe('sent: tap 1440, 810');
    expect(actuator.calls).toContain('tap 1440,810');

    const outside = outcome(await act.handler({ kind: 'doubleTap', x: 1280, y: 10 }, CTX));
    expect(outside.failed).toBe(true);
    expect(outside.text).toContain('1280×720');

    const held = outcome(await act.handler({ kind: 'holdKey', key: 'w', holdMs: 250 }, CTX));
    expect(held.failed).toBeUndefined();
    expect(held.text).toBe('sent: held w 250 ms');
    expect(actuator.calls).toContain(`key ${SCAN.W} 250`);

    await tool(world, 'wvd_resume').handler({}, CTX);
    await tick;
  });

  it('presses with the configured hold rather than the 60 ms default', async () => {
    const { world, host, actuator } = makeWorld({ cfg: { pressHoldMs: 90 } });
    await started(world, host);

    await world.tick();

    // `worlds.wvd.pressHoldMs` is threaded into the command by the composition root; the map's
    // 移動至宝箱 is one press, and it carries the tuned duration (Important 2).
    expect(actuator.calls).toEqual(walkOne(90));
  });

  it('clamps a hold to the contract ceiling: a longer one could outlive the engine teardown', async () => {
    const { world, host, actuator } = makeWorld({ observation: unknownButSeen, cfg: { escalateTimeoutMs: 5000 } });
    await started(world, host);
    const tick = world.tick();
    await until(() => host.pushed.length === 1, 'the question');

    const act = tool(world, 'wvd_act');
    const held = outcome(await act.handler({ kind: 'holdKey', key: 'w', holdMs: 5_000 }, CTX));
    expect(held.failed).toBeUndefined();
    expect(held.text).toBe(`sent: held w ${MAX_PRESS_HOLD_MS} ms`);
    expect(actuator.calls).toContain(`key ${SCAN.W} ${MAX_PRESS_HOLD_MS}`);

    // the schema says the same ceiling, so a model reading the declaration cannot ask for more
    const properties = (act.parameters as { properties: Record<string, { maximum?: number }> }).properties;
    expect(properties.holdMs!.maximum).toBe(MAX_PRESS_HOLD_MS);

    await tool(world, 'wvd_resume').handler({}, CTX);
    await tick;
  });

  it('wvd_act reports a rejected input as not sent', async () => {
    const actuator = new ScriptedActuator();
    actuator.result = { ok: false, reason: 'rejected', detail: 'not-foreground' };
    const { world, host } = makeWorld({ observation: unknownButSeen, actuator, cfg: { escalateTimeoutMs: 5000 } });
    await started(world, host);
    const tick = world.tick();
    await until(() => host.pushed.length === 1, 'the question');

    const act = outcome(await tool(world, 'wvd_act').handler({ kind: 'tap', x: 10, y: 10 }, CTX));
    expect(act.failed).toBe(true);
    expect(act.text).toBe('not sent: rejected (not-foreground)');

    await tool(world, 'wvd_resume').handler({}, CTX);
    await tick;
  });

  it('wvd_resume validates the intent it is given, and aims move at the nearest chest pixel', async () => {
    // The escalation is on a map the route will not act on (below its floor), because `move` is the
    // map's own gesture: the loop refuses to walk to a tile anywhere else (navigation §3d).
    const doubtedMap: Observation = { ...dungeonMap, confidence: 0.3 };
    const { world, host, actuator } = makeWorld({ observation: doubtedMap, cfg: { escalateTimeoutMs: 5000 } });
    await started(world, host);
    const tick = world.tick();
    await until(() => host.pushed.length === 1, 'the question');

    const resume = tool(world, 'wvd_resume');
    const unknown = outcome(await resume.handler({ intent: { kind: 'dance' } }, CTX));
    expect(unknown.failed).toBe(true);
    expect(unknown.text).toBe('not resumed: unknown intent kind: dance');

    const notObject = outcome(await resume.handler({ intent: 'open-map' }, CTX));
    expect(notObject.failed).toBe(true);
    expect(notObject.text).toBe('not resumed: intent must be an object');

    // The model names the verb, not a chest: the point is the nearest chest pixel of the last map read.
    const moved = outcome(await resume.handler({ intent: { kind: 'move' }, note: 'walk to the chest' }, CTX));
    expect(moved.failed).toBeUndefined();
    expect(moved.text).toBe('resumed: the loop takes move');
    await tick;
    expect(actuator.calls).toEqual(walkOne());
  });
});

// ---------------------------------------------------------------------------------------------
// Stop
// ---------------------------------------------------------------------------------------------

describe('stopping', () => {
  it('a stopHotkey ends the session and pushes one event saying so', async () => {
    const { world, host } = makeWorld();
    await started(world, host);
    await world.tick();
    expect(host.pushed).toEqual([]);

    await world.onEngineEvent({ kind: 'stopHotkey' } as EngineEvent);

    expect(world.isRunning()).toBe(false);
    const stopped = host.pushed.filter((pushed) => pushed.event.type === 'wvd.stopped');
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.event.text).toContain('hotkey');
  });

  it('a stopHotkey settles a pending question instead of holding the stop deadline', async () => {
    const { world, host, actuator } = makeWorld({ observation: unknownButSeen, cfg: { escalateTimeoutMs: 60000 } });
    await started(world, host);
    const tick = world.tick();
    await until(() => host.pushed.length === 1, 'the question');

    await world.onEngineEvent({ kind: 'stopHotkey' } as EngineEvent);
    await tick;

    // cancelled, not timed out: no fallback input, and the question is closed
    expect(actuator.calls).toEqual([]);
    expect(world.isRunning()).toBe(false);
  });

  it('stops when the stop hotkey could not be registered', async () => {
    const { world, host } = makeWorld();
    await started(world, host);

    await world.onEngineEvent({ kind: 'engineProblem', detail: 'stop-hotkey-unregistered' } as EngineEvent);

    expect(world.isRunning()).toBe(false);
    const stopped = host.pushed.filter((pushed) => pushed.event.type === 'wvd.stopped');
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.event.text).toContain('stop hotkey is not registered');
  });

  it('records a degraded engine without ending the session', async () => {
    const { world, host } = makeWorld();
    await started(world, host);

    await world.onEngineEvent({ kind: 'engineProblem', detail: 'native-encoder-unavailable' } as EngineEvent);

    expect(world.isRunning()).toBe(true);
    const status = outcome(await tool(world, 'wvd_status').handler({}, CTX));
    expect(status.text).toContain('native-encoder-unavailable');
  });

  it('mounting stops nothing and pushes nothing when no session ran', async () => {
    const { world, host } = makeWorld();
    await world.start(host as unknown as WorldHost);
    await world.stop();
    expect(host.pushed).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// The opener panel is clicked, once (Task 12)
// ---------------------------------------------------------------------------------------------

describe('the opener click', () => {
  it("clicks the chosen member's card centre, once, and treats the next screen as its answer", async () => {
    const { world, host, perceiver, actuator, clock } = makeWorld({ observation: openerPanel });
    await started(world, host);

    // Index 1 has the higher 陷阱解除, so it is the second card: (963, 784) from the measured boxes.
    await world.tick();
    expect(actuator.calls).toEqual(['tap 963,784']);

    // The panel is still up. The click is a command in flight, so the route's same `open-chest`
    // intent does not become a second click.
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 963,784']);

    // The screen after the panel is whatever follows: loot, for an untrapped chest (chest §3a). The
    // loop does not wait for a QTE bar that may never appear; it taps the loot card at its measured
    // centre — not a second opener click — but the claim is a new operation and waits the pace since
    // the card click (operator rule 2026-11-03).
    perceiver.observation = { screen: 'drop-item-claim', atMs: 200, confidence: 1 };
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 963,784']);
    clock.advance(800);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 963,784', 'tap 960,510']);
    expect(world.isRunning()).toBe(true);
  });

  it('does not take the prompt still on screen as the answer to the 打开 click', async () => {
    const { world, host, actuator, clock } = makeWorld({ observation: chestPrompt });
    await started(world, host);

    // The prompt's 打开 is tapped once. The screen has not changed: the click has not landed yet,
    // so it is one command in flight, not an answer — the live run re-tapped 11 times in a second.
    await world.tick();
    expect(actuator.calls).toEqual(['tap 955,858']);

    clock.advance(100);
    await world.tick();
    clock.advance(300);
    await world.tick();

    expect(actuator.calls).toEqual(['tap 955,858']);
    expect(world.isRunning()).toBe(true);
  });

  it('takes the panel arriving as the answer to the 打开 click and clicks a card', async () => {
    const { world, host, perceiver, actuator, clock } = makeWorld({ observation: chestPrompt });
    await started(world, host);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 955,858']);

    // 4.6 s after the click — the live panel arrived in 4.6–8 s — the panel is the screen. It is the
    // answer to the prompt click, but its first frame is a transition for the pacing primitive: the
    // card click follows on the frame that holds (operator rule 2026-11-03).
    perceiver.observation = openerPanel;
    clock.advance(4_600);
    await world.tick();

    expect(actuator.calls).toEqual(['tap 955,858']);
    expect(
      host.logRecords.some((record) => record.message.includes('open-chest took effect: the screen is now chest-open')),
    ).toBe(true);

    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 955,858', 'tap 963,784']);
  });

  it('waits through the chest-opening animation instead of escalating the unnamed frame', async () => {
    const { world, host, perceiver, actuator, clock } = makeWorld({
      observation: chestPrompt,
      // A regression asks the model; the test then fails on the pushed event instead of waiting.
      // The settle window is production's: the animation below is the measured 4.1 s of unnamed
      // frames, and the window is what must cover it.
      cfg: { escalateSettleMs: WVD_DEFAULTS.escalateSettleMs, escalateTimeoutMs: 25 },
    });
    await started(world, host);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 955,858']);

    // The click starts the opening animation, which no perceiver names for 4.1 s; the panel comes
    // after. The opener press is in flight, so the unnamed frame is a transition, not a question.
    perceiver.observation = unknownButSeen;
    for (const advance of [100, 1_000, 1_000, 1_000, 1_000]) {
      clock.advance(advance);
      await world.tick();
      expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(0);
    }

    perceiver.observation = openerPanel;
    clock.advance(100);
    await world.tick();                 // the panel's first frame: a transition to the pacer
    clock.advance(100);
    await world.tick();                 // stable: the card click
    expect(actuator.calls).toEqual(['tap 955,858', 'tap 963,784']);
  });

  it('gives up a click the panel never answered: one Esc clears it, then no more clicks', async () => {
    const { world, host, actuator, clock } = makeWorld({
      observation: openerPanel,
      cfg: { openerPanelTimeoutMs: 50 },
    });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(['tap 963,784']);

    // The panel never changed: the click is recorded failed and not re-sent — but the modal is cleared
    // with **one Esc** first (2026-11-18): the latch that follows forbids every action, and a wrong read
    // must be able to change the screen instead of waiting for the stall clock.
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 963,784', 'key 1 60']);
    expect(
      host.logRecords.some((record) => record.level === 'warn' && record.message.includes('the opener panel never answered the click')),
    ).toBe(true);

    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 963,784', 'key 1 60']);
  });

  it('clicks a panel that arrives after the give-up, because the screen change is progress', async () => {
    const { world, host, perceiver, actuator, clock } = makeWorld({
      observation: chestPrompt,
      cfg: { openerPanelTimeoutMs: 50 },
    });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(['tap 955,858']);

    // The prompt never answers: the click is given up and recorded failed, and one Esc clears it.
    clock.advance(100);
    await world.tick();
    expect(host.logRecords.some((record) => record.message.includes('never answered the click'))).toBe(true);
    expect(actuator.calls).toEqual(['tap 955,858', 'key 1 60']);

    // The panel arrives later. A screen the loop did not produce is the farm advancing, so the
    // failed latch must not survive it — the live bug held `intent: open-chest` for 25 s instead.
    // Its first frame is a transition: the card click follows on the frame that holds (pacing primitive).
    perceiver.observation = openerPanel;
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 955,858', 'key 1 60']);
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 955,858', 'key 1 60', 'tap 963,784']);
  });

  it('escalates instead of clicking when nobody is at or above the willpower floor', async () => {
    const { world, host, actuator } = makeWorld({ observation: openerNobody, cfg: { escalateTimeoutMs: 25 } });
    await started(world, host);

    await world.tick();

    expect(actuator.calls.filter((call) => call.startsWith('tap '))).toEqual([]);
    const stuck = host.pushed.find((pushed) => pushed.event.type === 'wvd.stuck');
    expect(stuck).toBeDefined();
    // The reason travels in the question: the model is told *why* the loop will not click.
    expect(stuck!.event.text).toContain('60 willpower floor');
    expect(world.escalationsThisHour()).toBe(1);
  });

  it('escalates on a card with no readable willpower, and never falls back to a lower member', async () => {
    const { world, host, actuator } = makeWorld({ observation: openerUnread, cfg: { escalateTimeoutMs: 25 } });
    await started(world, host);

    await world.tick();

    expect(actuator.calls.filter((call) => call.startsWith('tap '))).toEqual([]);
    const stuck = host.pushed.find((pushed) => pushed.event.type === 'wvd.stuck');
    expect(stuck).toBeDefined();
    // The reason names the unread card, so the model is not told "below the floor" about a value the
    // screen never showed.
    expect(stuck!.event.text).toContain('show no willpower');
    expect(stuck!.event.text).toContain('60 willpower floor');
  });

  it('escalates a panel it recognised but could not read, without clicking', async () => {
    // `ChestPerceiver` answers `unknown` at confidence 0.3 for this frame; the loop must ask, not
    // stop (confidence 0 would have ended the session) and not click a half-read roster.
    const { world, host, actuator } = makeWorld({ observation: refusedPanel, cfg: { escalateTimeoutMs: 25 } });
    await started(world, host);

    await world.tick();

    expect(actuator.calls.filter((call) => call.startsWith('tap '))).toEqual([]);
    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(1);
    expect(world.isRunning()).toBe(true);
  });

  it('honours the configured willpower floor, not only the policy default', async () => {
    const { world, host, actuator } = makeWorld({
      observation: { ...openerPanel, opener: { members: [openerMember(10, 90, 70)] } },
      cfg: { willpowerFloor: 80, escalateTimeoutMs: 25 },
    });
    await started(world, host);

    await world.tick();

    expect(actuator.calls.filter((call) => call.startsWith('tap '))).toEqual([]);
    expect(host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck')).toHaveLength(1);
  });

  it('refuses to click a card from a screen that is not the panel', async () => {
    const doubtedMap: Observation = { ...dungeonMap, confidence: 0.3 };
    const { world, host, actuator } = makeWorld({ observation: doubtedMap, cfg: { escalateTimeoutMs: 5000 } });
    await started(world, host);
    const tick = world.tick();
    await until(() => host.pushed.length === 1, 'the question');

    // A model answer can name any intent. `open-chest` is only valid on the panel.
    const answer = outcome(await tool(world, 'wvd_resume').handler({ intent: { kind: 'open-chest' } }, CTX));
    expect(answer.failed).toBeUndefined();
    await tick;

    expect(actuator.calls.filter((call) => call.startsWith('tap '))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// The opener's fixed slot — production's whole opener policy (2026-11-13)
// ---------------------------------------------------------------------------------------------

describe("the opener's fixed slot", () => {
  it('waits for the panel to hold, then taps the configured card, never asking chooseOpener', async () => {
    // The panel is a fade-in over the map: a click on the frame that first names it selects nothing
    // (live 2026-11-17 07:31:59, the tap went ~0.2 s after the panel appeared and never answered). The
    // card waits for OPENER_PANEL_HOLD_FRAMES frames of the panel, one fade longer than the pacer's two.
    vi.mocked(chooseOpener).mockClear();
    const { world, host, actuator, clock } = makeWorld({
      observation: fixedPanel,
      // A regression must fail on the tap, not wait out the escalation timeout.
      cfg: { openerSlot: 'top-right', escalateTimeoutMs: 25 },
    });
    await started(world, host);

    for (let index = 0; index < 3; index += 1) {
      await world.tick();
      expect(actuator.calls, `tick ${index + 1}`).toEqual([]);
      clock.advance(100);
    }
    await world.tick();

    // top-right is the third card (x 1057–1220, y 729–839): its measured centre is (1139, 784).
    expect(actuator.calls).toEqual(['tap 1139,784']);
    expect(chooseOpener).not.toHaveBeenCalled();
    expect(world.isRunning()).toBe(true);
  });

  it('clicks the same card once more when the panel did not answer the first click', async () => {
    // The latch that follows an unanswered click ("not clicking it again until the farm advances") can
    // never clear while the panel is the screen: the farm advances through that click. One retry, on a
    // screen the game is still redrawing.
    const source = new ScriptedSource();
    source.moving = true;                        // the panel is live: its pixels flicker
    const { world, host, actuator, clock } = makeWorld({
      observation: fixedPanel,
      source,
      cfg: { openerSlot: 'bottom-right', openerPanelTimeoutMs: 400, escalateTimeoutMs: 60_000 },
    });
    await started(world, host);
    for (let index = 0; index < 4; index += 1) { await world.tick(); clock.advance(100); }
    expect(actuator.calls).toEqual(['tap 1139,908']);

    // The panel did not move within the timeout: one more click of the same measured card.
    clock.advance(500);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 1139,908', 'tap 1139,908']);
    expect(host.logRecords.some(
      (record) => record.message.includes('tapping the same card once more'),
    )).toBe(true);

    // The retry is spent: a second timeout clears the panel with one Esc, then latches as before.
    clock.advance(500);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 1139,908', 'tap 1139,908', 'key 1 60']);
    expect(host.logRecords.some(
      (record) => record.message.includes('pressing Esc to clear it'),
    )).toBe(true);
  });

  it('clicks once more even when the frame has not moved, then clears the panel with Esc', async () => {
    // A modal is static by nature: "the frame did not change" cannot decide that the click was heard.
    // Live 2026-11-18 01:04 the retry was refused on exactly that ground, the loop had no action left,
    // and the stall clock took the run — so the click goes out regardless, and the log says which frame
    // it went into. Then the modal is cleared with one Esc, because the latch that follows forbids
    // every action and a wrong read must be able to self-correct.
    const { world, host, actuator, clock } = makeWorld({
      observation: fixedPanel,
      cfg: { openerSlot: 'bottom-right', openerPanelTimeoutMs: 400, escalateTimeoutMs: 60_000 },
    });
    await started(world, host);
    for (let index = 0; index < 4; index += 1) { await world.tick(); clock.advance(100); }
    expect(actuator.calls).toEqual(['tap 1139,908']);

    clock.advance(500);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 1139,908', 'tap 1139,908']);
    expect(host.logRecords.some(
      (record) => record.message.includes('had not moved'),
    )).toBe(true);

    // The retry is spent: the second timeout clears the modal with Esc before it latches.
    clock.advance(500);
    await world.tick();
    expect(actuator.calls.filter((call) => call === 'key 1 60')).toHaveLength(1);
    expect(host.logRecords.some(
      (record) => record.message.includes('pressing Esc to clear it'),
    )).toBe(true);
  });

  it('warns and does not tap when the configured slot is not a card', async () => {
    const { world, host, actuator } = makeWorld({
      observation: fixedPanel,
      cfg: { openerSlot: 'middle', escalateTimeoutMs: 25 },
    });
    await started(world, host);

    await world.tick();

    // A blind tap would spend the chest on a card the operator did not name: refuse, and let the
    // failed latch and the stall clock own the stop.
    expect(actuator.calls).toEqual([]);
    expect(host.logRecords.some(
      (record) => record.level === 'warn' && record.message.includes('worlds.wvd.openerSlot "middle"'),
    )).toBe(true);
    expect(world.isRunning()).toBe(true);
  });

  // Live 2026-11-25 00:18-00:37 (run 2026-11-24-soak-99b): a battle left two members down, and from
  // then on the 由谁打开? panel ignored the fixed bottom-right card. Every pass cost 20 s, ended with
  // one Esc, and the route re-opened the map and walked back to the same chest — 33 times, twenty
  // minutes, until the operator pressed the stop hotkey. Nothing in the loop said "this chest will
  // not open". These three tests pin the bound: one unanswered panel puts that chest on the cycle's
  // skip list, a chest counts only when its click is answered, and two chests in a row end the run.
  const nearChest: Point = { x: 780, y: 648 };
  const farChest: Point = { x: 636, y: 936 };
  const twoChests: Observation = {
    screen: 'dungeonmap',
    atMs: 100,
    confidence: 0.9,
    map: {
      floorTitle: 'B1F',
      titleKey: '0001c00003e6c00003efe00003874000',
      player: { x: 19, y: 21 },
      anchor: { at: { x: 960, y: 540 }, cell: { x: 19, y: 21 }, kind: 'chevron' },
      icons: [{ kind: 'chest', at: null, screen: nearChest }, { kind: 'chest', at: null, screen: farChest }],
    },
  };

  /** Are the last two actuator calls the walk's, aimed at `at`? */
  function aimedAt(actuator: ScriptedActuator, at: Point): boolean {
    const calls = actuator.calls.slice(-2);
    const expected = walkCalls(mapOf(twoChests), at);
    return calls.length === expected.length && calls.every((call, index) => call === expected[index]);
  }

  it('skips the chest for the cycle when its panel never answers, and aims at the other one', async () => {
    const { world, host, perceiver, actuator, clock } = makeWorld({
      observation: twoChests,
      cfg: { openerSlot: 'bottom-right', openerPanelTimeoutMs: 400, escalateTimeoutMs: 60_000 },
    });
    await started(world, host);

    await world.tick();                                   // the walk to the nearest chest
    expect(aimedAt(actuator, nearChest)).toBe(true);

    perceiver.observation = chestPrompt;
    clock.advance(100);
    await world.tick();                                   // arrival, then 打开
    expect(actuator.calls.slice(-1)).toEqual(['tap 955,858']);

    perceiver.observation = fixedPanel;
    for (let index = 0; index < 5; index += 1) {
      clock.advance(300);
      await world.tick();                                 // the panel's hold, then the card click
    }
    expect(actuator.calls.slice(-1)).toEqual(['tap 1139,908']);

    // The panel did not answer: one retry of the same card, then one Esc clears the modal.
    clock.advance(500);
    await world.tick();
    expect(actuator.calls.slice(-1)).toEqual(['tap 1139,908']);
    clock.advance(500);
    await world.tick();
    expect(actuator.calls.slice(-1)).toEqual(['key 1 60']);
    expect(host.logRecords.some((record) => record.level === 'warn'
      && record.message.includes('the chest at 780,648 did not open'))).toBe(true);

    // The map again: the chest the farm just failed to open is on this cycle's skip list, so the
    // next walk is the other chest — not the same pixel for the rest of the night.
    perceiver.observation = twoChests;
    clock.advance(900);
    await world.tick();                                 // the map's first frame: the pacer starts
    clock.advance(100);
    await world.tick();                                 // the walk
    expect(aimedAt(actuator, farChest)).toBe(true);
  });

  it('does not count a chest whose click was never answered, and counts one that was', async () => {
    const statsOf = async (world: WvdWorld): Promise<number> => {
      const result = await world.invoke('wvd-console', 'stats') as {
        readonly ok: boolean;
        readonly value?: { readonly running: { readonly chests: { readonly count: number } } };
      };
      if (!result.ok || result.value === undefined) throw new Error('the stats panel refused');
      return result.value.running.chests.count;
    };

    // The click went out and was never answered: the run opened no chest, whatever the press count.
    const unanswered = makeWorld({
      observation: fixedPanel,
      cfg: { openerSlot: 'bottom-right', openerPanelTimeoutMs: 400, escalateTimeoutMs: 60_000 },
    });
    await started(unanswered.world, unanswered.host);
    for (let index = 0; index < 4; index += 1) {
      await unanswered.world.tick();
      unanswered.clock.advance(100);
    }
    expect(unanswered.actuator.calls).toEqual(['tap 1139,908']);
    unanswered.clock.advance(500);
    await unanswered.world.tick();                        // the retry
    unanswered.clock.advance(500);
    await unanswered.world.tick();                        // the Esc: the panel never answered
    expect(await statsOf(unanswered.world)).toBe(0);

    // The same press on a panel that answers it is one chest opened.
    const answered = makeWorld({
      observation: chestPrompt,
      cfg: { openerSlot: 'bottom-right', openerPanelTimeoutMs: 400, escalateTimeoutMs: 60_000 },
    });
    await started(answered.world, answered.host);
    await answered.world.tick();                          // 打开
    answered.perceiver.observation = fixedPanel;
    for (let index = 0; index < 5; index += 1) {
      answered.clock.advance(300);
      await answered.world.tick();                        // the panel's hold, then the card click
    }
    expect(answered.actuator.calls).toEqual(['tap 955,858', 'tap 1139,908']);
    answered.perceiver.observation = { screen: 'chest-opening', atMs: 200, confidence: 1 };
    answered.clock.advance(100);
    await answered.world.tick();                          // the click is answered
    expect(await statsOf(answered.world)).toBe(1);
  });

  it('ends the session when two chests in a row never answer the opener click', async () => {
    const { world, host, perceiver, actuator, clock } = makeWorld({
      observation: twoChests,
      cfg: { openerSlot: 'bottom-right', openerPanelTimeoutMs: 400, escalateTimeoutMs: 60_000 },
    });
    await started(world, host);

    // Both chests on the floor ignore the click: each costs its retry and its Esc, and the second
    // one is the stop — the party cannot open chests, and a farm that cannot open one is not farming.
    for (const chest of [nearChest, farChest]) {
      clock.advance(100);
      await world.tick();                                 // the map's first frame: the pacer starts
      clock.advance(100);
      await world.tick();                                 // the walk to `chest`
      expect(aimedAt(actuator, chest), 'walk aim').toBe(true);
      perceiver.observation = chestPrompt;
      clock.advance(100);
      await world.tick();                                 // arrival, then 打开
      perceiver.observation = fixedPanel;
      for (let index = 0; index < 5; index += 1) {
        clock.advance(300);
        await world.tick();
      }
      clock.advance(500);
      await world.tick();                                 // the retry
      clock.advance(500);
      await world.tick();                                 // the Esc
      perceiver.observation = twoChests;
      clock.advance(900);
    }

    expect(world.isRunning()).toBe(false);
    const stopped = host.pushed.filter((pushed) => pushed.event.type === 'wvd.stopped');
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.event.text).toContain('the opener panel has not answered a click');
  });
});

// ---------------------------------------------------------------------------------------------
// The chest module is paced (operator rule 2026-11-03)
// ---------------------------------------------------------------------------------------------

/**
 * The operator's rule: *a tap is one primitive operation in game control; each has to be done with
 * stable frames or animations, with 0.5 to 1 second pacing.* `policy/pacing.ts` implements the
 * primitive and the World applies it to the chest's direct operations outside the QTE sub-loop — the
 * member card that chooses who opens the chest, and the loot taps that claim the item once the chest
 * opens (a trapped chest has the bar before it; an untrapped one goes straight to the loot).
 * The QTE itself is the timing sub-loop and keeps its own clock.
 */
describe('the chest module is paced', () => {
  it('does not click the opener card on the frame the panel arrives', async () => {
    const { world, host, perceiver, actuator, clock } = makeWorld({ observation: chestPrompt });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(['tap 955,858']);

    // The panel is the answer to 打开, but its first frame is a transition: the card click is one
    // operation and waits for the panel to hold for a second frame.
    perceiver.observation = openerPanel;
    clock.advance(4_600);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 955,858']);

    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 955,858', 'tap 963,784']);
  });

  it('waits the pace between two card clicks, not only for the panel to hold', async () => {
    const timing: QteTimer = async () => ({ ok: false, reason: 'resolved' });
    const { world, host, perceiver, actuator, clock } = makeWorld({ observation: openerPanel, timing });
    await started(world, host);

    await world.tick();                 // the seeded session: the first card click
    expect(actuator.calls).toEqual(['tap 963,784']);

    // The bar takes the screen 100 ms later, and the panel comes back 200 ms after the click: two
    // frames would allow a click on the panel's second frame, but one operation per pace has not
    // passed yet. This is the half the panel-appearance test alone does not pin.
    perceiver.observation = qteBar;
    clock.advance(100);
    await world.tick();
    perceiver.observation = openerPanel;
    clock.advance(200);
    await world.tick();                 // the panel's first frame: not stable yet
    expect(actuator.calls).toEqual(['tap 963,784']);
    clock.advance(100);
    await world.tick();                 // stable, but only 400 ms since the first click
    expect(actuator.calls).toEqual(['tap 963,784']);
    clock.advance(300);
    await world.tick();                 // 700 ms since the first click: the second card click is sent
    expect(actuator.calls).toEqual(['tap 963,784', 'tap 963,784']);
  });

  it('does not claim the loot on the frame the card click is answered', async () => {
    const { world, host, perceiver, actuator, clock } = makeWorld({ observation: openerPanel });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(['tap 963,784']);

    // The loot card replaces the panel 100 ms later: claiming it is a new operation and the pace has
    // not passed. Without the pacer the loop tapped the card centre on that very frame.
    perceiver.observation = { screen: 'drop-item-claim', atMs: 200, confidence: 1 };
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 963,784']);

    clock.advance(800);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 963,784', 'tap 960,510']);
  });

  it("paces the loot banner's continue arrow like any other tap", async () => {
    const loot: Observation = { screen: 'drop-item-claim', atMs: 120, confidence: 0.6 };
    const { world, host, actuator, clock } = makeWorld({
      observation: loot,
      cfg: { lootTapMax: 1, lootTapIntervalMs: 1 },
    });
    await started(world, host);

    await world.tick();                 // the card's one tap (lootTapMax = 1)
    expect(actuator.calls).toEqual(['tap 960,510']);

    // The banner is up and the tap interval has passed, but the pace has not: the arrow waits.
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,510']);

    clock.advance(800);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,510', 'tap 960,880']);
  });

  it('keeps a configured loot interval longer than the pace', async () => {
    const loot: Observation = { screen: 'drop-item-claim', atMs: 120, confidence: 0.6 };
    const { world, host, actuator, clock } = makeWorld({ observation: loot, cfg: { lootTapIntervalMs: 2_000 } });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,510']);
    clock.advance(800);                 // past the pace, inside the configured 2 s interval
    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,510']);
    clock.advance(1_300);               // 2.1 s since the last tap: the interval has passed too
    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,510', 'tap 960,510']);
  });
});

// ---------------------------------------------------------------------------------------------
// The reroll's re-engage (2026-10-31)
// ---------------------------------------------------------------------------------------------

/**
 * After a QTE cancel the party stands on the chest's own tile and the game returns to the 3-D view;
 * the 打开 prompt only comes back once the party steps off. The cancel is therefore a command whose
 * answer is `chest-prompt`, with one while-waiting step — and while it waits the route policy must
 * not run: on a 3-D frame its answer is `open-map`, i.e. a G pressed over the chest.
 */
describe('the chest re-engage after a QTE cancel', () => {
  it('cancels, steps off the chest once, and routes nothing until the prompt answers', async () => {
    const { world, host, perceiver, actuator, cfg } = makeWorld({
      observation: qteBar,
      timing: async () => ({ ok: false, reason: 'no-reachable-zone' }),
    });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toContain('tap 738,758');
    expect(actuator.calls.some((call) => call.startsWith('key '))).toBe(false);
    expect(host.logRecords.some((record) => record.message.includes('chest QTE reroll 1/5'))).toBe(true);

    // The game is back in the 3-D view: the re-engage goes out once — S (away) then W (back in) — and
    // the route gets no turn. One step off alone is silent live (2026-10-31, two 10 s attempts).
    perceiver.observation = { screen: 'dungeon', atMs: 200, confidence: 1 };
    await world.tick();
    expect(actuator.calls.filter((call) => call.startsWith('key '))).toEqual([
      `key 31 ${cfg.hazardEscapeHoldMs}`,
      `key 17 ${cfg.hazardEscapeHoldMs}`,
    ]);
    const afterStep = actuator.calls.length;

    // A second 3-D tick: no second step, and no G.
    await world.tick();
    expect(actuator.calls.length).toBe(afterStep);

    // The prompt answers the cancel; the ordinary policy now presses 打开.
    perceiver.observation = { screen: 'chest-prompt', atMs: 300, confidence: 1 };
    await world.tick();
    expect(actuator.calls.at(-1)).toBe('tap 955,858');
  });
});


// ---------------------------------------------------------------------------------------------
// The orientation: resume the farm from any screen (contracts §10, the goal form)
// ---------------------------------------------------------------------------------------------

describe('the orientation', () => {
  const CLIMB = '0c0280000d6ff0000d7ffc0008c37000';
  const FARM = '000000007f3ffe007ffeff00220bb600';
  const STRANGER = 'ffffffffffffffffffffffffffffffff';

  const mapWith = (titleKey: string, icons: readonly MapIcon[] = []): Observation => ({
    screen: 'dungeonmap',
    atMs: 100,
    confidence: 0.9,
    map: { floorTitle: 'B1F', titleKey, player: { x: 19, y: 21 }, anchor: { at: { x: 960, y: 540 }, cell: { x: 19, y: 21 }, kind: 'chevron' }, icons },
  });
  const townView: Observation = { screen: 'town', atMs: 100, confidence: 0.9 };

  const goalDefinition = (options: { climb?: boolean } = {}): TaskDefinition => ({
    id: 'ffxi-4f',
    label: '[Chest] FFXI 4F',
    floor: { titleKey: FARM },
    goal: {
      site: 'ffxi-gcn',
      zone: 'ffxi-zone3',
      ...(options.climb === false
        ? {}
        : { climb: { from: CLIMB, script: { timeoutMs: 60_000, steps: [{ op: 'wait' as const, ms: 1 }] } } }),
    },
    exit: { timeoutMs: 1_000, steps: [{ op: 'tap' as const, at: [1, 2] as const }] },
  });
  /** The loop's view of a goal task: the orientation descriptor, and a script recorder. */
  function goalTask(definition = goalDefinition()): { task: SessionTask; calls: string[] } {
    const calls: string[] = [];
    const task: SessionTask = {
      enter: async () => {
        calls.push('enter');
        return { ok: true, steps: 0, ms: 0 };
      },
      runScript: async (name) => {
        calls.push(name);
        return { ok: true, steps: 1, ms: 1 };
      },
      abort: () => {},
      orient: { goal: definition.goal!, floor: definition.floor.titleKey },
    };
    return { task, calls };
  }

  /** The one press of openMap (2026-11-08: the second was a walk order), as the fake records it. */
  const GG = ['key ' + SCAN.G + ' 60'];


  it('asks the minimap when the map key changes nothing: one fallback, then the farm', async () => {
    // Live 2026-11-14 16:51: the engine reported the map key delivered and the game ignored it, and
    // the next tap on the minimap opened the same map. One failed open-map must not become the
    // command's failure while a second way to ask exists.
    const { task } = goalTask();
    const view: Observation = { screen: 'dungeon', atMs: 100, confidence: 0.9 };
    const { world, host, actuator, perceiver, clock } = makeWorld({ observation: view, task });
    await started(world, host);

    // The orientation claims the loop and presses the map key on the 3-D view; the frame stays put.
    await world.tick();
    expect(actuator.calls).toContain('key ' + SCAN.G + ' 60');
    expect(actuator.calls.some((call) => call.startsWith('tap 1787,96'))).toBe(false);

    // The key's own bound passes with no map: one fallback tap, and the attempt's clock restarts.
    clock.advance(3_100);
    await world.tick();
    expect(actuator.calls.some((call) => call.startsWith('tap 1787,96'))).toBe(true);
    expect(host.logRecords.some((line) => line.message.includes('tapping the minimap'))).toBe(true);
    expect(host.logRecords.some((line) => line.message.includes('changed nothing; not sending it again'))).toBe(false);

    // The fallback's map answers on the next frame: the orientation carries on, no stop, no second tap.
    perceiver.observation = mapWith(FARM);
    clock.advance(100);
    await world.tick();
    expect(host.logRecords.some((line) => line.message.includes('open-map took effect'))).toBe(true);
    expect(actuator.calls.filter((call) => call.startsWith('tap 1787,96'))).toHaveLength(1);
    expect(world.isRunning()).toBe(true);
  });

  it('reads the harken menu: the named row when it is offered, 归还 when it is not', async () => {
    // Operator rule 2026-11-03: the harken's list is not fixed — it offers a floor only once that
    // floor's harken is reconstructed — so the climb reads the menu instead of assuming a layout.
    const definition: TaskDefinition = {
      ...goalDefinition(),
      goal: {
        site: 'ffxi-gcn',
        zone: 'ffxi-zone3',
        climb: {
          from: CLIMB,
          destination: '第四区-城内2F深处-',
          script: { timeoutMs: 60_000, steps: [{ op: 'wait' as const, ms: 1 }] },
        },
      },
    };
    const { task } = goalTask(definition);
    const rows = [
      { at: { x: 960, y: 484 }, label: '第一区-城外-' },
      { at: { x: 960, y: 556 }, label: '第二区-城内1F-' },
      { at: { x: 960, y: 628 }, label: '第四区-城内2F深处-' },
      { at: { x: 960, y: 700 }, label: '归还' },
    ];
    const menu: Observation = { screen: 'harken-menu', atMs: 100, confidence: 1, rows };
    const { world, host, actuator, perceiver, clock } = makeWorld({ observation: menu, task });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,628']);
    expect(host.logRecords.some((line) => line.message.includes('the harken offers 第四区-城内2F深处-'))).toBe(true);

    // The same menu on a harken that offers nothing but 归还: the World backs out, and the stair icon
    // is the way up.
    perceiver.observation = { ...menu, rows: [rows[3]!] };
    clock.advance(800);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,628', 'tap 960,700']);
    expect(host.logRecords.some((line) => line.message.includes('does not offer the farm floor'))).toBe(true);
  });

  it('resumes from inside the dungeon: no entry runs, and the map is opened to read the floor', async () => {
    const { task, calls } = goalTask();
    const { world, host, actuator } = makeWorld({ observation: dungeonView, task });
    await started(world, host);

    // A scripted entry would have stopped at its own expect-town; a goal task never runs one.
    expect(world.isRunning()).toBe(true);
    expect(calls).toEqual([]);

    await world.tick();
    expect(actuator.calls).toEqual(GG);
  });

  it('asks the question when a stalled owner declines to command, then pumps it again', async () => {
    // The pump rule (arbiter, 2026-11-09): an owner marks progress only when it commands. G is
    // refused on a static off-floor view, so the guard above the send declines to press it again —
    // and the stall promotion sits **above** the pump point (final review, Important 1), so the
    // stalled owner cannot take the tick the question belongs to. Both properties are asserted here:
    // the question is asked at the stall window, and the pump resumes on a tick that is not
    // escalating (a changed map readout is progress, so the orientation commands again).
    const { task, calls } = goalTask();
    const { world, host, perceiver, actuator, clock } = makeWorld({
      observation: dungeonView,
      task,
      cfg: { escalateTimeoutMs: 25 },
    });
    await started(world, host);

    actuator.result = { ok: false, reason: 'timeout', detail: 'the map did not open' };
    await world.tick();                              // G: refused, so `open-map` is marked failed
    expect(actuator.calls).toEqual(GG);
    const asked = (): number => host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck').length;
    expect(asked()).toBe(0);

    // The stall window is a quarter of the shipped stop (30 s), and this is the tick the owner would
    // have spent: the promotion runs **before** the pump, so the question is asked here instead of
    // being swallowed. With the reversed ordering it was never asked: the owner spent the stalled tick
    // and the session stopped on the shipped stall clock — the 180 s bound only became reachable when
    // a test raised the stop.
    clock.advance((WVD_DEFAULTS.stallStopSeconds * 1000) / 4);
    await world.tick();
    expect(asked()).toBe(1);
    // The escalation's own recovery is the only press after the declined G: the owner still declines
    // to re-send the command that changed nothing, and it is not released.
    expect(actuator.calls).toEqual([...GG, ...GG]);
    expect(host.logRecords.some((line) => line.message.includes('held the loop'))).toBe(false);

    // The pump resumes afterwards: the map readout moving is progress (the promotion stays quiet on
    // this tick), so the orientation's own command — the climb from the known stair floor — goes out.
    perceiver.observation = mapWith(CLIMB);
    clock.advance(800);
    await world.tick();                              // the map's first frame: the pacer's transition
    clock.advance(800);
    await world.tick();
    expect(calls).toEqual(['climb']);
  });

  it('travels: to the site from town or the map, to the zone from Dungeon Select', async () => {
    const cases: ReadonlyArray<readonly [Observation, string]> = [
      [townView, 'ffxi-gcn'],
      [{ screen: 'worldmap', atMs: 100, confidence: 0.9 }, 'ffxi-gcn'],
      [{ screen: 'dungeon-select', atMs: 100, confidence: 0.9 }, 'ffxi-zone3'],
    ];
    for (const [screen, to] of cases) {
      const { task } = goalTask();
      const { world, host, travelCalls } = makeWorld({ observation: screen, task });
      await started(world, host);

      await world.tick();
      expect(travelCalls, screen.screen).toEqual([to]);
    }
  });

  it('farms as soon as the map shows the farm floor', async () => {
    const { task } = goalTask();
    const farm = mapWith(FARM, [{ kind: 'chest', at: CHEST, screen: { x: 848, y: 584 } }]);
    const { world, host, actuator, travelCalls } = makeWorld({ observation: farm, task });
    await started(world, host);

    await world.tick();
    expect(travelCalls).toEqual([]);
    expect(actuator.calls).toEqual(walkCalls(mapOf(farm)));
  });

  it('climbs from the stair floor, then hands the walk to the loop', async () => {
    const { task, calls } = goalTask();
    const { world, host, actuator, perceiver, clock } = makeWorld({ observation: mapWith(CLIMB), task });
    await started(world, host);

    await world.tick();
    expect(calls).toEqual(['climb']);
    expect(actuator.calls).toEqual([]);

    // The climb's last press closes the map and starts a game-driven walk: the loop commands nothing
    // until the party stands. The first named frame that is not the climb's screen (dungeon) closes
    // the load window the climb opened.
    perceiver.observation = dungeonView;
    clock.advance(600);
    await world.tick();
    expect(actuator.calls).toEqual([]);

    clock.advance(5_100);
    const farm = mapWith(FARM, [{ kind: 'chest', at: CHEST, screen: { x: 848, y: 584 } }]);
    perceiver.observation = farm;
    await world.tick();
    // The farm floor's first frame is a transition to the pacer; the next one may walk (2026-11-07).
    clock.advance(100);
    await world.tick();
    expect(actuator.calls).toEqual(walkCalls(mapOf(farm)));
  });

  it('reopens a map that draws no 楼梯-门 three times, then stops and reports it', async () => {
    // Operator ladder 2026-11-17, steps 3 and 4: "if not, reopen and try only up to three times"; "if
    // no, stop and report". A redraw puts every glyph back and clears whatever the last interaction left
    // on top of one — on 2026-11-15/16 a standing 自動移動 pill hid this floor's door for twenty reads
    // and stopped two runs a floor short of the farm — so the map is asked three times before the
    // session gives up, and the give-up carries the frame that shows what was drawn instead.
    const { task } = goalTask();
    const { world, host, actuator, clock } = makeWorld({ observation: mapWith(STRANGER), task });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual([]);
    expect(world.isRunning()).toBe(true);

    for (let index = 0; index < 120; index += 1) { clock.advance(200); await world.tick(); }

    // `Esc` (the map's own 返回) exactly three times: on a live frame that close is what lets the
    // orientation's next tick see the 3-D view and open the map again through the policy. The fourth
    // patience is the ladder's stop.
    expect(actuator.calls.filter((call) => call === 'key 1 60')).toHaveLength(3);
    const stopped = host.pushed.filter((pushed) => pushed.event.type === 'wvd.stopped');
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.event.text).toContain('楼梯-门');
    expect(world.isRunning()).toBe(false);
  });

  it('does not let the orientation starve the battle panel: the owed confirm is pressed on its unnamed frame', async () => {
    // Live 2026-11-07 22:13: the session started inside the previous run's battle and was still
    // orienting; the skill panel read 'unknown', and the orientation's own wait returned the tick
    // before the route or the battle branch — so the confirm the sequence owed never went out: 45 s,
    // the stall clock stopped the run, and the press only landed after the recovery's Esc named the
    // screen again (22:14:20). A battle is not the orientation's business, even when no recogniser
    // names the frame the battle is drawing.
    const { task } = goalTask();
    const reader: BattleMemberReader = { readActiveMember: async () => '爱丽丝' };
    const battle = { openers: [{ name: '爱丽丝', slot: '左下' as const, target: 'enemy' as const }], reader };
    const { world, host, perceiver, slotCalls, confirmCalls, clock } = makeWorld({
      observation: combatView, task, battle, cfg: { battleSettleMs: 0, battleStepMs: 1_000 },
    });
    await started(world, host);

    await world.tick();                              // the first read of the turn card
    await world.tick();                              // the same name again: the slot
    expect(slotCalls).toEqual(['爱丽丝']);

    perceiver.observation = refusedPanel;            // the skill panel: unnamed, inside the battle
    clock.advance(1_000);
    await world.tick();                              // the owed confirm, not a wait for the floor
    expect(confirmCalls).toEqual(['1053,1006']);
  });

  it('never abandons a chest: a prompt during the orientation is the route that finishes it', async () => {
    const { task } = goalTask();
    const { world, host, actuator, travelCalls } = makeWorld({ observation: chestPrompt, task });
    await started(world, host);

    await world.tick();
    expect(travelCalls).toEqual([]);
    expect(actuator.calls).toHaveLength(1);
  });

  it('does not stop on the black frame a travel lands on', async () => {
    // Live 2026-11-02: the travel to 北穿幽冥城 returned when the world map left, the next frame was
    // the load's fade (unknown at confidence 0), and the session classifier stopped a run that had
    // just arrived. The settle window watches that load instead of asking about it.
    const { task } = goalTask();
    const { world, host, perceiver, clock, travelCalls } = makeWorld({ observation: townView, task });
    await started(world, host);

    await world.tick();
    expect(travelCalls).toEqual(['ffxi-gcn']);

    perceiver.observation = { screen: 'unknown', atMs: 100, confidence: 0 } as Observation;
    clock.advance(500);
    await world.tick();
    expect(world.isRunning()).toBe(true);

    // The window is a wait, not a shield: the first named frame closes it and the loop acts — after the
    // pacing primitive sees that screen stable and the pace has passed (operator rule 2026-11-03).
    perceiver.observation = { screen: 'dungeon-select', atMs: 100, confidence: 0.9 } as Observation;
    clock.advance(800);
    await world.tick();                       // the first frame of the new screen: not stable yet
    clock.advance(800);
    await world.tick();                       // stable, and the pace has passed
    expect(travelCalls).toEqual(['ffxi-gcn', 'ffxi-zone3']);
  });

  it('retries the world-map travel once, then stops with the reason', async () => {
    const { task } = goalTask();
    const { world, host, travelCalls, clock } = makeWorld({
      observation: townView,
      task,
      travelResult: { ok: false, reason: 'location-not-found', detail: 'not in view' },
    });
    await started(world, host);

    await world.tick();
    expect(travelCalls).toEqual(['ffxi-gcn']);
    expect(world.isRunning()).toBe(true);

    // The retry waits the pace: one operation at a time (operator rule 2026-11-03).
    clock.advance(800);
    await world.tick();
    expect(travelCalls).toEqual(['ffxi-gcn', 'ffxi-gcn']);
    expect(world.isRunning()).toBe(false);
  });

  it('does not read a long exit script as a stall', async () => {
    // Live 2026-11-05: the exit script took 48.7 s inside one tick, and the stall clock read that as
    // "nothing changed" and escalated the loop the moment the next cycle began. The script's own
    // screens and presses are progress, even though the loop cannot see them until it returns.
    const definition = goalDefinition();
    let clockRef: { advance(ms: number): void } | null = null;
    const task: SessionTask = {
      enter: async () => ({ ok: true, steps: 0, ms: 0 }),
      runScript: async (name) => {
        if (name === 'exit') clockRef?.advance(49_000);   // the script's own duration, real time
        return { ok: true, steps: 15, ms: name === 'exit' ? 49_000 : 1 };
      },
      abort: () => {},
      orient: { goal: definition.goal!, floor: definition.floor.titleKey },
    };
    const { world, host, perceiver, clock } = makeWorld({
      observation: mapWith(FARM),
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      // A stalled loop asks Coo; the timeout keeps the test from waiting on the question.
      cfg: { cycles: 2, escalateTimeoutMs: 25 },
    });
    clockRef = clock;
    await started(world, host);

    await world.tick();                        // the exit script, 49 s of it inside this tick
    expect(world.isRunning()).toBe(true);

    perceiver.observation = townView;
    clock.advance(800);
    await world.tick();
    clock.advance(800);
    await world.tick();
    expect(world.isRunning()).toBe(true);
    expect(host.pushed.filter((entry) => entry.event.type === 'wvd.stuck')).toEqual([]);
  });

  it('keeps the stage cursor when the game interrupts it, and finishes the stage after', async () => {
    // Operator rule 2026-11-05: a stage is one step per tick, so a battle (or the chest after it)
    // is the loop's to dispatch; the stage yields and resumes. An interruption is not a failure.
    const definition = goalDefinition();
    const screens: (string | null)[] = [];
    let interrupted = true;
    const task: SessionTask = {
      enter: async () => ({ ok: true, steps: 0, ms: 0 }),
      runScript: async (name, observation) => {
        screens.push(observation?.screen ?? null);
        if (interrupted) return { ok: false, step: 0, reason: 'interrupted', detail: 'combat' };
        return { ok: true, steps: 15, ms: 1, complete: true };
      },
      abort: () => {},
      orient: { goal: definition.goal!, floor: definition.floor.titleKey },
    };
    const { world, host, clock } = makeWorld({
      observation: mapWith(FARM),
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      cfg: { cycles: 1 },
    });
    await started(world, host);

    await world.tick();
    expect(screens).toEqual(['dungeonmap']);
    expect(world.isRunning()).toBe(true);

    interrupted = false;
    clock.advance(100);
    await world.tick();
    expect(screens).toEqual(['dungeonmap', 'dungeonmap']);
    // The stage completed on the second call, and with one cycle the session is done.
    expect(world.isRunning()).toBe(false);
  });

  it('keeps driving a stage on screens the route has no intent for', async () => {
    // The exit script walks through the Dungeon Select list and a harken menu, screens the route
    // answers with a wait. The stage in progress is still the tick's work (operator rule 2026-11-05),
    // or the loop would wait the stage to death at the first screen it does not own.
    const definition = goalDefinition();
    const screens: (string | null)[] = [];
    let complete = false;
    const task: SessionTask = {
      enter: async () => ({ ok: true, steps: 0, ms: 0 }),
      runScript: async (name, observation) => {
        screens.push(observation?.screen ?? null);
        if (name === 'exit' && !complete) return { ok: true, steps: 1, ms: 1, complete: false };
        return { ok: true, steps: 15, ms: 1, complete: true };
      },
      abort: () => {},
      orient: { goal: definition.goal!, floor: definition.floor.titleKey },
    };
    const { world, host, perceiver, clock } = makeWorld({
      observation: mapWith(FARM),
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      cfg: { cycles: 2 },
    });
    await started(world, host);

    await world.tick();                              // the route says exit: the stage starts
    expect(screens).toEqual(['dungeonmap']);

    // The Dungeon Select list: the route waits, the stage must not.
    perceiver.observation = { screen: 'dungeon-select', atMs: 200, confidence: 0.9 };
    clock.advance(200);
    await world.tick();
    expect(screens).toEqual(['dungeonmap', 'dungeon-select']);

    complete = true;
    clock.advance(200);
    await world.tick();
    expect(world.isRunning()).toBe(true);             // cycle 1 done; cycle 2 orients back in
    expect(screens).toEqual(['dungeonmap', 'dungeon-select', 'dungeon-select']);
  });

  it('re-orients after the exit script instead of running a scripted entry', async () => {
    const definition = goalDefinition();
    const { task, calls } = goalTask(definition);
    const { world, host, perceiver, travelCalls, clock } = makeWorld({
      // A farm floor with no chest left: the route next move is the exit.
      observation: mapWith(FARM),
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      cfg: { cycles: 2 },
    });
    await started(world, host);

    await world.tick();
    expect(calls).toEqual(['exit']);

    // The exit script ends in town; the next cycle must orient back in, not run an entry — after the
    // pacing primitive sees the town stable and the pace has passed.
    perceiver.observation = townView;
    clock.advance(800);
    await world.tick();
    clock.advance(800);
    await world.tick();
    expect(calls).not.toContain('enter');
    expect(travelCalls).toEqual(['ffxi-gcn']);
  });

  it('keeps the session when the orientation is re-claimed on an off-floor map', async () => {
    // Live 2026-11-14 01:18:03: the entry's own 180 s bound expired on the tick the route was asked,
    // the frame was the entry floor's map, and the task's floor gate stopped the run ("the map is not
    // the task floor") one line after the orientation had re-armed to climb off it. A re-claimed
    // orientation is that frame's answer; the gate must not outrun the climb.
    const definition = goalDefinition();
    const { task, calls } = goalTask(definition);
    const { world, host, perceiver, clock } = makeWorld({
      observation: townView,
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
    });
    await started(world, host);
    // The entry leg: the orientation travels from the town, one command per tick, so it keeps the
    // stall clock alive while its own episode bound runs out.
    for (let index = 0; index < 9; index += 1) {
      await world.tick();
      clock.advance(21_000);
    }
    expect(world.isRunning()).toBe(true);

    // The entry floor's map, 189 s into the episode and 21 s after the last command: the bound
    // releases the orientation at the pump point, and the re-arm below it must be the frame's last
    // word (not the floor gate's stop).
    perceiver.observation = mapWith(CLIMB);
    await world.tick();
    expect(world.isRunning()).toBe(true);
    expect(host.logRecords.some((line) => line.message.includes('not on the farm floor; the orientation takes over again'))).toBe(true);
    // The climb is the next tick's: the pump point already ran when the re-arm happened.
    expect(calls).not.toContain('climb');
  });

  it('re-claims the orientation in town instead of starting a leave the run never began', async () => {
    // The entry's bound can expire while the party is still in town (the start-of-run rest alone eats
    // 60 s of it). The route's town frame says exit; claimed there, that leave's own arrived would rest
    // the party and count a cycle the run never farmed. The town is the entry's until a leave starts.
    const definition = goalDefinition();
    const { task, calls } = goalTask(definition);
    const { world, host, clock } = makeWorld({
      observation: townView,
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
    });
    await started(world, host);
    for (let index = 0; index < 9; index += 1) {
      await world.tick();
      clock.advance(21_000);
    }
    // A town tick 189 s into the episode: the entry's bound releases the orientation here.
    await world.tick();
    expect(world.isRunning()).toBe(true);
    expect(host.logRecords.some((line) => line.message.includes('not on the farm floor; the orientation takes over again'))).toBe(true);
    expect(calls).not.toContain('exit');
    expect(host.logRecords.some((line) => line.message.includes('cycle 1 stats'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// The exit's single owner (operator rule 2026-11-09; live run 7's harken deadlock)
// ---------------------------------------------------------------------------------------------

describe('the exit goal', () => {
  const FARM = '000000007f3ffe007ffeff00220bb600';
  /** The entry floor of the same colliery: a floor the site knows, so a leave may take its F. */
  const ENTRY = '0c0280000deff0000d7ffc0008c37000';
  /** E, 移动至宝箱 (the chest check's key), as the fake actuator records it. */
  const CHEST_SCAN = 0x12;

  const onFloor = (titleKey: string, floorTitle: string): Observation => ({
    screen: 'dungeonmap',
    atMs: 100,
    confidence: 0.9,
    map: { floorTitle, titleKey, player: { x: 19, y: 21 }, anchor: { at: { x: 960, y: 540 }, cell: { x: 19, y: 21 }, kind: 'chevron' }, icons: [] },
  });
  /** The farm floor's map with no chest drawn: the route's exit, and the E check's start. */
  const farmMap = (): Observation => onFloor(FARM, 'B1F');

  /** The harken page live run 7 stalled on: the four measured rows, 归还 last. */
  const harkenMenu = (): Observation => ({
    screen: 'harken-menu',
    atMs: 100,
    confidence: 1,
    rows: [
      { at: { x: 960, y: 484 }, label: '第一区-城外-' },
      { at: { x: 960, y: 556 }, label: '第二区-城内1F-' },
      { at: { x: 960, y: 628 }, label: '第四区-城内2F深处-' },
      { at: { x: 960, y: 700 }, label: '归还' },
    ],
  });
  /** The row the leave must tap: the point the reader matched, not a constant. */
  const BACK_ROW = 'tap 960,700';

  const definition: TaskDefinition = {
    id: 'ffxi-4f',
    label: '[Chest] FFXI 4F',
    floor: { titleKey: FARM },
    goal: {
      site: 'ffxi-gcn',
      zone: 'ffxi-zone3',
      climb: { from: ENTRY, script: { timeoutMs: 60_000, steps: [{ op: 'wait' as const, ms: 1 }] } },
    },
    leave: { to: 'vnh' },
  };

  /** The loop's view of a leave task: the orientation, the leave route, and a script recorder. */
  function leaveTask(): { task: SessionTask; calls: string[] } {
    const calls: string[] = [];
    const task: SessionTask = {
      enter: async () => ({ ok: true, steps: 0, ms: 0 }),
      runScript: async (name) => {
        calls.push(name);
        return { ok: true, steps: 1, ms: 1 };
      },
      abort: () => {},
      orient: { goal: definition.goal!, floor: definition.floor.titleKey },
      leave: { to: 'vnh', farmFloor: FARM, knownFloors: [FARM, ENTRY] },
    };
    return { task, calls };
  }

  /** The loop on the farm floor's map, the exit owning the loop. */
  function makeExitWorld(options: { cfg?: Partial<WvdConfigSection> } = {}) {
    const { task, calls } = leaveTask();
    const loop = makeWorld({
      observation: farmMap(),
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      ...options,
    });
    return { ...loop, calls };
  }

  /** The exit's first three ticks: the E check, the probe's "no chest" answer, and F. */
  async function exitTheMap(loop: ReturnType<typeof makeExitWorld>): Promise<void> {
    await loop.world.tick();                       // E on the farm floor's map
    expect(loop.actuator.calls).toEqual([`key ${CHEST_SCAN} 60`]);
    loop.clock.advance(5_100);                     // the map stays up past the probe's window
    await loop.world.tick();                       // the answer: the game has no reachable chest
    loop.clock.advance(100);
    await loop.world.tick();                       // the exit proceeds: F (移動至出口)
    expect(loop.actuator.calls).toEqual([`key ${CHEST_SCAN} 60`, `key ${SCAN.EXIT} 60`]);
  }

  /** The game walks the party off the floor and lands on its harken page: the deadlock's frame. */
  async function landOnHarken(loop: ReturnType<typeof makeExitWorld>): Promise<void> {
    loop.perceiver.observation = dungeonView;
    loop.clock.advance(1_000);
    await loop.world.tick();                       // the walk is outstanding: nothing is pressed
    loop.perceiver.observation = harkenMenu();
    loop.clock.advance(5_200);                     // the scene stands still: the walk has arrived
    await loop.world.tick();
  }

  it('holds the exit the task script asks for while the empty read is unconfirmed', async () => {
    // The leave reaches the floor by two roads, and the task's exit script is the one the run uses: the
    // hold has to cover it too (live 2026-11-14 23:18 — the first arrival ordered F through it while the
    // first empty map read was still unconfirmed).
    const loop = makeExitWorld({ cfg: { chestSightHoldMs: CHEST_SIGHT_HOLD_MS } });
    await started(loop.world, loop.host);

    await loop.world.tick();
    expect(loop.actuator.calls).toEqual([]);

    loop.clock.advance(CHEST_SIGHT_HOLD_MS);
    await loop.world.tick();
    expect(loop.actuator.calls).toEqual([`key ${CHEST_SCAN} 60`]);
  });

  it('issues the exit when nothing is owed: no heal debt, no chest on the map', async () => {
    // The P1 gate withholds only a heal the party owes on a frame it can be paid from. With no debt
    // and no chest, the leave claims and acts on the first frame it can: the E check, then F.
    const loop = makeExitWorld();
    await started(loop.world, loop.host);
    await exitTheMap(loop);
    expect(loop.host.logRecords.some((line) => line.message.includes('the exit waits for the heal'))).toBe(false);
    expect(loop.host.logRecords.some((line) => line.message.includes('the heal starts'))).toBe(false);
  });

  it('walks to the 楼梯-门 when the exit key changes nothing: the mouse fallback', async () => {
    // Live 2026-11-14 17:11: the map legend binds 移動至出口 to Shift+F, so the plain F the action sends
    // was inert; the leave then refused to re-press and sat until the stall stop. The 楼梯-门 icon is
    // the same exit as a clickable cell — the orientation already walks to it that way — so one failed
    // exit gets one mouse walk before it is called failed.
    const base = farmMap();
    if (base.screen !== 'dungeonmap') throw new Error('the fixture must be the farm map');
    const withStairDoor: Observation = {
      ...base,
      map: { ...base.map, icons: [{ kind: 'stair-door', at: { x: 16, y: 26 }, screen: { x: 852, y: 360 } }] },
    };
    const { task } = leaveTask();
    // This harness has no frame source for the walk's popup, so the walk itself is scripted to succeed;
    // what is under test is that the failed key is answered by a walk at all.
    const loop = makeWorld({
      observation: withStairDoor,
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      moveResult: { ok: true },
      // The hard bound, not the stillness watch: the harness's frame clock makes the stillness one
      // nondeterministic across these ticks, and the fallback is the same on either path.
      cfg: { automoveArrivalTimeoutMs: 200 },
    });
    await started(loop.world, loop.host);

    // The E check, the probe's answer, then F — which changes nothing.
    await loop.world.tick();
    loop.clock.advance(5_100);
    await loop.world.tick();
    loop.clock.advance(100);
    await loop.world.tick();
    expect(loop.actuator.calls).toEqual([`key ${CHEST_SCAN} 60`, `key ${SCAN.EXIT} 60`]);

    // The scene stands still with the map up: the fallback walks to the icon instead of latching.
    loop.clock.advance(300);
    await loop.world.tick();
    expect(loop.host.logRecords.some((line) => line.message.includes('walking to the 楼梯-门'))).toBe(true);
    expect(loop.host.logRecords.some((line) => line.message.includes('exit changed nothing; not sending it again'))).toBe(false);
    expect(loop.world.isRunning()).toBe(true);
  });

  it('declines the 楼梯-门 fallback when the give-up frame draws no icon at all', async () => {
    // Live 2026-11-14 17:49: the map frame the exit gave up on carried no stair-door icon. The fallback
    // used to walk to a door remembered from an earlier frame — an offset from the anchor, which the
    // operator retired on 2026-11-17: a point computed from another frame names a different glyph once
    // the canvas has scrolled (it tapped a harken once). Only a glyph **this frame draws** is walked to,
    // and a frame that draws none says so.
    const base = farmMap();
    if (base.screen !== 'dungeonmap') throw new Error('the fixture must be the farm map');
    const withStairDoor: Observation = {
      ...base,
      map: { ...base.map, icons: [{ kind: 'stair-door', at: { x: 16, y: 26 }, screen: { x: 852, y: 360 } }] },
    };
    const iconless: Observation = { ...base, map: { ...base.map, icons: [] } };
    const { task } = leaveTask();
    const loop = makeWorld({
      observation: withStairDoor,
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      moveResult: { ok: true },
      cfg: { automoveArrivalTimeoutMs: 200 },
    });
    await started(loop.world, loop.host);

    await loop.world.tick();                       // the E check: the icon is named on this frame
    loop.perceiver.observation = iconless;         // the frame the exit will give up on names none
    loop.clock.advance(5_100);
    await loop.world.tick();                       // the probe's answer
    loop.clock.advance(100);
    await loop.world.tick();                       // F, which changes nothing
    loop.clock.advance(300);
    await loop.world.tick();                       // the bound: no icon on the frame, so no walk

    expect(loop.host.logRecords.some((line) => line.message.includes('draws no 楼梯-门 to walk to'))).toBe(true);
    expect(loop.host.logRecords.some((line) => line.message.includes('walking to the 楼梯-门'))).toBe(false);
    // Nothing was clicked: the fallback declines instead of tapping a point it remembered.
    expect(loop.actuator.calls.filter((call) => call.startsWith('tap'))).toEqual([]);
  });

  it('taps the matched 归还 on the harken page instead of owning the loop with no driver', async () => {
    // Live run 7: 06:00:02 "leaving: walking to this floor exit with F", 06:00:20 STATE running |
    // harken-menu, 06:02:50 STATE stopped | harken-menu | nothing changed for 150 s. The leave owned
    // the page — the harken branch deferred to it — and nothing pumped it, because the route says
    // wait on this screen. The page is the leave's to judge (policy/leave.ts), so the tick must
    // reach the pump and tap the row the reader matched.
    const loop = makeExitWorld();
    await started(loop.world, loop.host);

    await exitTheMap(loop);
    await landOnHarken(loop);

    // Within five ticks of the page being up, the leave taps the row's own point.
    let tapped = loop.actuator.calls.includes(BACK_ROW);
    for (let index = 0; index < 5 && !tapped; index += 1) {
      loop.clock.advance(800);
      await loop.world.tick();
      tapped = loop.actuator.calls.includes(BACK_ROW);
    }
    expect(tapped).toBe(true);
    expect(loop.host.logRecords.some((line) => line.message.includes('tapped the matched 归还 row'))).toBe(true);

    // And the session is alive: the page is one step of the exit, not the stall clock's stop.
    expect(loop.world.isRunning()).toBe(true);
    for (let index = 0; index < 5; index += 1) { loop.clock.advance(800); await loop.world.tick(); }
    expect(loop.world.isRunning()).toBe(true);
    expect(loop.host.logRecords.some((line) => line.message.includes('nothing changed for'))).toBe(false);
  });

  it('lets only the exit own an off-floor map: the orientation neither re-arms nor commands', async () => {
    // Live run 7 put two owners on the same exit path in the same tick: the leave pressed F, and the
    // orientation re-armed off the same floor. A map that is not the farm floor is the leave's until
    // the leave releases it — the orientation may not claim the loop, and it sends nothing.
    const loop = makeExitWorld();
    await started(loop.world, loop.host);
    await exitTheMap(loop);

    // An off-floor map of the same site: the orientation's re-arm condition is true on this frame.
    loop.perceiver.observation = onFloor(ENTRY, 'B2F');
    loop.clock.advance(1_000);
    await loop.world.tick();                       // the F walk starts (the readout moved)
    loop.clock.advance(5_200);
    await loop.world.tick();                       // the walk arrives; the leave's own command goes out

    expect(loop.host.logRecords.some((line) => line.message.includes('the orientation is re-armed'))).toBe(false);
    expect(loop.host.logRecords.some((line) => line.message.includes('the orientation takes over again'))).toBe(false);
    expect(loop.calls).not.toContain('climb');
    // The refusal is the positive evidence, not the silence: the arbiter names the holder, and this
    // is the line `docs/status.md` quotes from live run 10 (`the orientation asked for the loop while
    // exit owns it`, twice). Absence of a re-arm alone would also pass if the site never ran.
    expect(
      loop.host.logRecords.some((line) => line.message.includes('the orientation asked for the loop while exit owns it')),
    ).toBe(true);
    // The leave's own F is the only command sent after the walk arrived.
    expect(loop.actuator.calls).toEqual([
      `key ${CHEST_SCAN} 60`,
      `key ${SCAN.EXIT} 60`,
      `key ${SCAN.EXIT} 60`,
    ]);
  });

  it('bounds the exit strictly below the shipped stall stop', () => {
    // The finding (2026-11-09): a bound equal to the shipped stall clock is dead at the default — the
    // stall check runs earlier in the tick than the release, so at the same instant the stop wins and
    // a 120 s bound would only ever fire by accident of the claim/progress skew. Pin the
    // **relationship** to the shipped configuration, not a second magic number: its 120 s minus 10 s.
    expect(LEAVE_DEADLINE_MS).toBeLessThan(WVD_DEFAULTS.stallStopSeconds * 1000);
  });

  it('releases the exit at its own deadline with one warning, before the shipped stall clock', async () => {
    // At the shipped configuration, not a live run sheet's 150 s: the bound must fire before the
    // stop the package actually ships, and the exit is released to the route rather than stopped.
    // The guard of the constant's *value* is the property test above, not this case: the claim is
    // stamped a tick before the last progress mark, so even a 120 s constant releases here.
    const loop = makeExitWorld({ cfg: { escalateTimeoutMs: 25 } });
    await started(loop.world, loop.host);
    await loop.world.tick();                        // the E check: the exit owns the loop from here
    expect(loop.actuator.calls).toEqual([`key ${CHEST_SCAN} 60`]);

    // Every frame is a load that never ends: the exit owns the loop and has nothing to send.
    loop.perceiver.observation = { screen: 'loading', atMs: 100, confidence: 0.9 };
    const released = (): string[] => loop.host.logRecords
      .filter((line) => line.level === 'warn' && line.message.includes('held the loop'))
      .map((line) => line.message);
    const asked = (): number => loop.host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck').length;
    for (let index = 0; index < 30 && released().length === 0; index += 1) {
      loop.clock.advance(5_000);
      await loop.world.tick();
      // The owner itself commands nothing here (a load fade allows no leave). Every press after the
      // E check is the escalation's own fallback, which presses G on a fade exactly as it did before
      // the arbiter: the stall promotion sits above the pump point (final review, Important 1), so a
      // silent owner is asked about at the stall window instead of taking every stalled tick.
      if (released().length === 0) {
        expect(
          loop.actuator.calls.slice(1).every((call) => call === `key ${SCAN.G} 60`),
          `tick ${index}`,
        ).toBe(true);
      }
    }
    // The cascade the tick takes when an owner is silent: the question first (at the stall window),
    // then the arbiter's own bound. One warning for one release, worded with the constant's bound,
    // and the session is still running: released, not stopped.
    expect(asked()).toBeGreaterThan(0);
    expect(released()).toEqual([`wvd: the exit held the loop for ${LEAVE_DEADLINE_MS / 1000} s; releasing it`]);
    expect(loop.world.isRunning()).toBe(true);

    // The stall clock still ends a session in which nothing at all is commanded — at the shipped
    // stop, the very clock the release above had to beat.
    for (let index = 0; index < 8 && loop.world.isRunning(); index += 1) {
      loop.clock.advance(5_000);
      await loop.world.tick();
    }
    expect(loop.world.isRunning()).toBe(false);
    const stopped = loop.host.pushed.filter((pushed) => pushed.event.type === 'wvd.stopped');
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.event.text).toContain(`nothing changed for ${WVD_DEFAULTS.stallStopSeconds} s`);
  });

  it('does not release an exit that is still working, however long the episode', async () => {
    // Live 2026-11-14 02:48:53: the exit was released at its bound while it was mid-leg — it had
    // yielded to a chest flow and the loot card, so its episode clock had run out even though it kept
    // commanding; 5 s of re-claim and an 80 s travel later the cycle rested. The bound is for a
    // **silent** exit (it must beat the stall stop), not an episode clock over a working one.
    const loop = makeExitWorld();
    await started(loop.world, loop.host);
    await exitTheMap(loop);
    await landOnHarken(loop);

    // The page stays up: the leave taps its matched row every tick, so it keeps acting for 150 s.
    for (let index = 0; index < 15; index += 1) {
      loop.clock.advance(10_000);
      await loop.world.tick();
    }
    expect(loop.host.logRecords.filter((line) => line.message.includes('held the loop'))).toEqual([]);
    expect(loop.world.isRunning()).toBe(true);
  });

  it('does not release a silent exit on a frame it can act on, and rests from it', async () => {
    // Live 2026-11-14 04:10: the travel overran the leave's bound and the party stood in the town —
    // the leave's own `arrived` — but its episode clock had run out, the release dropped it, and the
    // stalled tick asked instead of resting. A frame the leave can act on is not a release.
    const loop = makeExitWorld({ cfg: { stallStopSeconds: 300, escalateTimeoutMs: 25 } });
    await started(loop.world, loop.host);
    await loop.world.tick();                       // the E check, t+0: the exit owns the loop
    loop.perceiver.observation = { screen: 'loading', atMs: 100, confidence: 0.9 };
    for (let index = 0; index < 21; index += 1) {  // 105 s of silence: still under the bound
      loop.clock.advance(5_000);
      await loop.world.tick();
    }
    // The party lands in the town past the bound: the arrival is this frame's action, not a release.
    loop.perceiver.observation = { screen: 'town', atMs: 100, confidence: 0.9 };
    loop.clock.advance(6_000);
    await loop.world.tick();
    expect(loop.host.logRecords.filter((line) => line.message.includes('held the loop'))).toEqual([]);
    expect(loop.host.logRecords.some((line) => line.message.includes('the leave arrived in the town'))).toBe(true);
    // The task carries no rest block: the arrival completes the only cycle.
    expect(loop.world.isRunning()).toBe(false);
  });

  it('lets the route act on a named stalled frame that no stage owns', async () => {
    // The other half of the 04:10 deadlock: the release had already fired on the load, so the town
    // frame had no owner — and the stall question pre-empted the route, which is the only actor
    // left. A named frame whose route intent acts must act; a waiting route still asks.
    const loop = makeExitWorld({ cfg: { stallStopSeconds: 300, escalateTimeoutMs: 25 } });
    await started(loop.world, loop.host);
    await loop.world.tick();                       // the E check
    loop.perceiver.observation = { screen: 'loading', atMs: 100, confidence: 0.9 };
    for (let index = 0; index < 23; index += 1) {  // 115 s: the release fires on the silent load
      loop.clock.advance(5_000);
      await loop.world.tick();
    }
    expect(loop.host.logRecords.some((line) => line.message.includes('held the loop'))).toBe(true);
    loop.perceiver.observation = { screen: 'town', atMs: 100, confidence: 0.9 };
    loop.clock.advance(5_000);
    await loop.world.tick();
    expect(loop.host.logRecords.some((line) => line.message.includes('the leave arrived in the town'))).toBe(true);
    expect(loop.world.isRunning()).toBe(false);
  });

  it('pumps the owner every tick it owns: one matched tap per tick on the harken page', async () => {
    // One pump point: while an owner holds the loop it is driven once per tick, and it sends at most
    // one command. The page stays up here (a fake), so every tick is a fresh judgement of it.
    const loop = makeExitWorld();
    await started(loop.world, loop.host);
    await exitTheMap(loop);
    await landOnHarken(loop);

    const before = loop.actuator.calls.length;
    for (let index = 1; index <= 3; index += 1) {
      loop.clock.advance(800);
      await loop.world.tick();
      expect(loop.actuator.calls, `tick ${index}`).toHaveLength(before + index);
      expect(loop.actuator.calls.at(-1)).toBe(BACK_ROW);
    }
  });

  it('re-arms a released exit on the Dungeon Select list instead of sitting on it', async () => {
    // Live 2026-11-14 00:52: the exit was released at its own bound on the harken page, the route's
    // climb branch then backed the party out with 归还, and the run stopped on the Dungeon Select list
    // ("nothing changed for 180 s"): the route says wait there — a stage travels that screen — and the
    // released exit left no owner to do it. The leave is still owed, so the list must go back to it.
    const loop = makeExitWorld({ cfg: { escalateTimeoutMs: 25 } });
    await started(loop.world, loop.host);
    await loop.world.tick();                        // the E check: the exit owns the loop
    expect(loop.actuator.calls).toEqual([`key ${CHEST_SCAN} 60`]);

    // Every frame is a load that never ends: the exit has nothing to send and is released at its bound.
    loop.perceiver.observation = { screen: 'loading', atMs: 100, confidence: 0.9 };
    const released = (): boolean => loop.host.logRecords.some((line) => line.message.includes('held the loop'));
    for (let index = 0; index < 30 && !released(); index += 1) {
      loop.clock.advance(5_000);
      await loop.world.tick();
    }
    expect(released()).toBe(true);
    expect(loop.world.isRunning()).toBe(true);

    // The game put the party back on the world map, with no owner: the owed leave travels it.
    loop.perceiver.observation = { screen: 'dungeon-select', atMs: 100, confidence: 0.78 };
    loop.clock.advance(1_000);
    await loop.world.tick();
    expect(loop.travelCalls).toEqual(['vnh']);
    expect(loop.host.logRecords.some((line) => line.message.includes('still owed out of the dungeon'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// The cycle boundary: the Dungeon Select page, with a rest every N cycles (operator, 2026-11-14)
// ---------------------------------------------------------------------------------------------

describe('the cycle boundary', () => {
  const FARM = '000000007f3ffe007ffeff00220bb600';
  const ENTRY = '0c0280000deff0000d7ffc0008c37000';
  /** E, 移動至宝箱 (the chest check's key), as the fake actuator records it. */
  const CHEST_SCAN = 0x12;
  /** The row the leave must tap: the point the reader matched, not a constant. */
  const BACK_ROW = 'tap 960,700';
  const INN_AT: Point = { x: 916, y: 488 };
  /** The inn's own room row, as the rest gate's tests drive it. */
  const ROOM_ROW = 'tap 1114,606';

  /** The farm floor's map with no chest drawn: the route's exit, and the E check's start. */
  const farmMap = (): Observation => ({
    screen: 'dungeonmap',
    atMs: 100,
    confidence: 0.9,
    map: { floorTitle: 'B1F', titleKey: FARM, player: { x: 19, y: 21 }, anchor: { at: { x: 960, y: 540 }, cell: { x: 19, y: 21 }, kind: 'chevron' }, icons: [] },
  });

  /** The harken page: the four measured rows, 归还 last. */
  const harkenMenu = (): Observation => ({
    screen: 'harken-menu',
    atMs: 100,
    confidence: 1,
    rows: [
      { at: { x: 960, y: 484 }, label: '第一区-城外-' },
      { at: { x: 960, y: 556 }, label: '第二区-城内1F-' },
      { at: { x: 960, y: 628 }, label: '第四区-城内2F深处-' },
      { at: { x: 960, y: 700 }, label: '归还' },
    ],
  });

  const selectPage: Observation = { screen: 'dungeon-select', atMs: 200, confidence: 0.9 };
  const townPage: Observation = { screen: 'town', atMs: 200, confidence: 0.9 };
  const innRoom: Observation = {
    screen: 'inn', atMs: 300, confidence: 0.9, rows: [{ at: { x: 1114, y: 606 }, label: '标准房' }],
  };
  const innRest: Observation = { screen: 'inn-rest', atMs: 400, confidence: 0.75, at: { x: 794, y: 672 } };
  const innBack: Observation = {
    screen: 'inn', atMs: 500, confidence: 0.9, rows: [{ at: { x: 1114, y: 488 }, label: '住宿' }],
  };

  /** The operator's configuration (tasks/ffxi-4f.json): one rest every three cycles. */
  const definition: TaskDefinition = {
    id: 'ffxi-4f',
    label: '[Chest] FFXI 4F',
    floor: { titleKey: FARM },
    goal: { site: 'ffxi-gcn', zone: 'ffxi-zone3' },
    leave: { to: 'vnh' },
    rest: { at: INN_AT, timeoutMs: 90_000, every: 3 },
  };

  function boundaryTask(): SessionTask {
    return {
      enter: async () => ({ ok: true, steps: 0, ms: 0 }),
      runScript: async () => ({ ok: true, steps: 1, ms: 1 }),
      abort: () => {},
      orient: { goal: definition.goal!, floor: FARM },
      leave: { to: 'vnh', farmFloor: FARM, knownFloors: [FARM, ENTRY] },
      rest: definition.rest,
    };
  }

  function makeBoundaryWorld() {
    return makeWorld({
      observation: farmMap(),
      task: boundaryTask(),
      policy: createTaskPolicy(() => definition, routePolicy),
      cfg: { cycles: 3 },
    });
  }

  /**
   * The cycle's exit as far as the harken page: exit-to-harken. The E check on the farm floor's map,
   * its no-chest answer, F (移動至出口), the walk, and the matched 归还 row. The presses this one
   * cycle sent are returned, so each cycle's own commands can be asserted on their own.
   */
  async function exitToHarken(loop: ReturnType<typeof makeBoundaryWorld>): Promise<string[]> {
    const from = loop.actuator.calls.length;
    const E = `key ${CHEST_SCAN} 60`;
    const F = `key ${SCAN.EXIT} 60`;
    const sent = (call: string): boolean => loop.actuator.calls.slice(from).includes(call);
    // Every step here is polled for rather than assumed on a fixed tick: the pacer wants two frames
    // of the same screen before an operation, and the World hands the tick to the leave only once the
    // map has been read. The order is the exit's: E (移動至宝箱), its no-chest answer, F (移動至出口),
    // the walk, the harken page, the matched 归还 row.
    for (let index = 0; index < 4 && !sent(E); index += 1) {
      loop.clock.advance(800);
      await loop.world.tick();
    }
    expect(sent(E), 'the E check goes out').toBe(true);
    loop.clock.advance(5_100);                     // the map stays up past the probe's window
    await loop.world.tick();                       // the answer: the game has no reachable chest
    for (let index = 0; index < 4 && !sent(F); index += 1) {
      loop.clock.advance(800);
      await loop.world.tick();
    }
    expect(sent(F), 'F walks the party to the floor exit').toBe(true);
    loop.perceiver.observation = dungeonView;
    loop.clock.advance(1_000);
    await loop.world.tick();                       // the walk is outstanding: nothing is pressed
    loop.perceiver.observation = harkenMenu();
    loop.clock.advance(5_200);                     // the scene stands still: the walk has arrived
    await loop.world.tick();
    for (let index = 0; index < 5 && !sent(BACK_ROW); index += 1) {
      loop.clock.advance(800);
      await loop.world.tick();
    }
    return loop.actuator.calls.slice(from);
  }

  /** The harken's 归还 lands on the Dungeon Select page: the one frame a cycle can end on. */
  async function landOnSelect(loop: ReturnType<typeof makeBoundaryWorld>): Promise<void> {
    loop.perceiver.observation = selectPage;
    loop.clock.advance(1_500);
    await loop.world.tick();
  }

  /** The orientation travels from the select back into the zone: the non-rest cycle's re-entry. */
  async function reenter(loop: ReturnType<typeof makeBoundaryWorld>): Promise<void> {
    loop.perceiver.observation = selectPage;
    // The orientation travels the zone row from the select, once the page has held for the pacer's
    // two frames: the travel is polled for, not assumed on the first tick after the cycle ended.
    const before = loop.travelCalls.length;
    for (let index = 0; index < 4 && loop.travelCalls.length === before; index += 1) {
      loop.clock.advance(800);
      await loop.world.tick();
    }
    loop.perceiver.observation = farmMap();
  }

  /** What one cycle pressed, in order: the E check, F, and the harken's matched row. */
  const cycleExit = [`key ${CHEST_SCAN} 60`, `key ${SCAN.EXIT} 60`, BACK_ROW];

  it('ends each cycle at the Dungeon Select page and visits the inn on the third', async () => {
    // The operator's cadence (2026-11-14): one rest every three cycles. Cycles 1 and 2 end at the
    // Dungeon Select page — exit-to-floor-select — and the orientation re-enters the zone from it;
    // the third walks out to the town and the inn (exit-to-town). exit-to-harken is the leg both
    // kinds share: the E check (移動至宝箱), one F (移動至出口), the walk, and 归还 on the harken page.
    const loop = makeBoundaryWorld();
    await started(loop.world, loop.host);
    const said = (text: string): boolean => loop.host.logRecords.some((line) => line.message.includes(text));

    // --- cycle 1: not a rest cycle (1 of every 3) ---
    expect(await exitToHarken(loop)).toEqual(cycleExit);
    await landOnSelect(loop);
    expect(said('the leave arrived at the dungeon select')).toBe(true);
    expect(said('cycle 1 done; orienting back to the farm')).toBe(true);
    // The cycle is over on the select page: no town travel, no inn.
    expect(loop.travelCalls).toEqual([]);
    expect(loop.actuator.calls).not.toContain(`tap ${INN_AT.x},${INN_AT.y}`);
    expect(said('the cycle ends with a rest at the inn')).toBe(false);

    // --- cycle 2: not a rest cycle either; the orientation re-enters from the select ---
    await reenter(loop);
    expect(loop.travelCalls).toEqual(['ffxi-zone3']);
    expect(await exitToHarken(loop)).toEqual(cycleExit);
    await landOnSelect(loop);
    expect(said('cycle 2 done; orienting back to the farm')).toBe(true);
    expect(loop.travelCalls).toEqual(['ffxi-zone3']);
    expect(loop.actuator.calls).not.toContain(`tap ${INN_AT.x},${INN_AT.y}`);

    // --- cycle 3: the rest is due (3 of every 3) — exit-to-town ---
    await reenter(loop);
    expect(loop.travelCalls).toEqual(['ffxi-zone3', 'ffxi-zone3']);
    expect(await exitToHarken(loop)).toEqual(cycleExit);
    await landOnSelect(loop);
    // The select is not this cycle's end: the rest is due, so the leave travels on to the town site.
    expect(loop.travelCalls).toEqual(['ffxi-zone3', 'ffxi-zone3', 'vnh']);
    loop.perceiver.observation = townPage;
    loop.clock.advance(1_500);
    await loop.world.tick();
    expect(said('the leave arrived in the town')).toBe(true);
    expect(said('the cycle ends with a rest at the inn')).toBe(true);
    expect(loop.actuator.calls.at(-1)).toBe(`tap ${INN_AT.x},${INN_AT.y}`);

    // The visit itself is the rest gate's (its own tests above drive every step): the room row, the
    // rest scene's centre taps, and the inn page that ends the visit. Three cycles were asked for,
    // so the session ends here.
    const tapped = async (call: string, ticks = 4): Promise<void> => {
      for (let index = 0; index < ticks && loop.actuator.calls.at(-1) !== call; index += 1) {
        loop.clock.advance(800);
        await loop.world.tick();
      }
    };
    loop.perceiver.observation = innRoom;
    await tapped(ROOM_ROW);                        // the room row, once the inn page has held
    expect(loop.actuator.calls.at(-1)).toBe(ROOM_ROW);
    loop.perceiver.observation = innRest;
    loop.clock.advance(100);
    await loop.world.tick();                       // the rest scene: the visit's phase starts here
    await tapped('tap 960,540');                   // the centre tap, due 1.5 s into the rest
    expect(loop.actuator.calls.at(-1)).toBe('tap 960,540');
    loop.perceiver.observation = innBack;
    loop.clock.advance(100);
    await loop.world.tick();
    expect(loop.world.isRunning()).toBe(false);
    expect(said('the simplified rest is over; the cycle ends here')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// The other two stage bounds (final review, item 2: only the exit's release had a case)
// ---------------------------------------------------------------------------------------------

describe('the stage bounds', () => {
  const FARM = '000000007f3ffe007ffeff00220bb600';

  /** The release warnings a host recorded, in order. */
  const releases = (host: FakeHost): string[] => host.logRecords
    .filter((line) => line.level === 'warn' && line.message.includes('held the loop'))
    .map((line) => line.message);

  /** The questions the loop asked. */
  const asked = (host: FakeHost): number =>
    host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck').length;

  /** A goal task: the orientation owns the loop from the first tick, and no entry script runs. */
  function goalOnly(): { task: SessionTask } {
    const task: SessionTask = {
      enter: async () => ({ ok: true, steps: 0, ms: 0 }),
      runScript: async () => ({ ok: true, steps: 1, ms: 1 }),
      abort: () => {},
      orient: { goal: { site: 'ffxi-gcn', zone: 'ffxi-zone3' }, floor: FARM },
    };
    return { task };
  }

  it('releases the orientation at its own backstop, above the shipped stall stop', async () => {
    // `ORIENT_DEADLINE_MS` (180 s) is **above** the shipped 120 s stall stop by design: it is the
    // backstop for an episode that keeps commanding and never arrives, not a bound that beats the
    // stop. The test therefore widens the stop to a value whose stall question (a quarter of it,
    // 300 s) is above the bound — otherwise the question, not the release, is what the tick reaches.
    const { task } = goalOnly();
    const { world, host, actuator, clock } = makeWorld({
      observation: { screen: 'loading', atMs: 100, confidence: 0.9 },
      task,
      cfg: { stallStopSeconds: 1_200 },
    });
    await started(world, host);
    // Owned and silent: a load fade is the orientation's `wait` and the pump sends nothing.
    expect(actuator.calls).toEqual([]);

    for (let index = 0; index < 40 && releases(host).length === 0; index += 1) {
      clock.advance(5_000);
      await world.tick();
      if (releases(host).length === 0) expect(actuator.calls, `tick ${index}`).toEqual([]);
    }
    expect(releases(host)).toEqual(['wvd: the orientation held the loop for 180 s; releasing it']);
    // Released, not stopped: the bound is the arbiter's, the session lives on, and nothing is sent
    // before or after it — no question was needed to reach the bound.
    expect(asked(host)).toBe(0);
    expect(world.isRunning()).toBe(true);
    clock.advance(5_000);
    await world.tick();
    expect(actuator.calls).toEqual([]);
    expect(world.isRunning()).toBe(true);
  });

  it('releases a scripted stage at its own backstop, and the session lives on', async () => {
    // A stage that keeps making progress — one step a tick, `complete: false` — is exactly what
    // `SCRIPT_DEADLINE_MS` is the backstop for: every step marks progress, so the stall clock never
    // fires and without the bound the stage could hold the loop for ever. Its cursor is the step;
    // this bound sits behind the cursor.
    const steps: string[] = [];
    const task: SessionTask = {
      enter: async () => ({ ok: true, steps: 0, ms: 0 }),
      runScript: async (name) => {
        steps.push(name);
        return { ok: true, steps: 1, ms: 1, complete: false };
      },
      abort: () => {},
      // The orientation descriptor makes the session a goal task: no entry script runs, so the
      // first tick is the route's (an entry's hand-off would spend it waiting out the walk).
      orient: { goal: { site: 'ffxi-gcn', zone: 'ffxi-zone3' }, floor: FARM },
    };
    const definition: TaskDefinition = {
      id: 'ffxi-4f',
      label: '[Chest] FFXI 4F',
      floor: { titleKey: FARM },
      exit: { timeoutMs: 1_000, steps: [{ op: 'tap' as const, at: [1, 2] as const }] },
    };
    const farm: Observation = {
      screen: 'dungeonmap',
      atMs: 100,
      confidence: 0.9,
      map: { floorTitle: 'B1F', titleKey: FARM, player: { x: 19, y: 21 }, anchor: { at: { x: 960, y: 540 }, cell: { x: 19, y: 21 }, kind: 'chevron' }, icons: [] },
    };
    const { world, host, actuator, clock } = makeWorld({
      observation: farm,
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      cfg: { cycles: 2 },
    });
    await started(world, host);

    await world.tick();                              // the route says exit: the stage takes the loop
    expect(steps).toEqual(['exit']);
    for (let index = 0; index < 70 && releases(host).length === 0; index += 1) {
      clock.advance(5_000);
      await world.tick();
      // Every step is progress: the question is never asked while the stage keeps taking steps.
      expect(asked(host), `tick ${index}`).toBe(0);
    }
    expect(releases(host)).toEqual(['wvd: the scripted stage held the loop for 300 s; releasing it']);
    expect(world.isRunning()).toBe(true);
    // The stage sends no command to the game itself, before or after the release.
    expect(actuator.calls).toEqual([]);

    // The bound is per episode, not a ban: the next tick's route re-claims the stage and the
    // cursor-driven work continues.
    const before = steps.length;
    clock.advance(5_000);
    await world.tick();
    expect(steps.length).toBeGreaterThan(before);
    expect(world.isRunning()).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// A chest the party cannot walk to (operator rule, 2026-11-02)
// ---------------------------------------------------------------------------------------------

describe('a chest the party cannot walk to', () => {
  /**
   * The two chests' **glyph pixels**, nearest and farthest from the chevron at (960,540). Their cells
   * are null on purpose: the route and the failure book must work from the pixels alone (operator
   * rule 2026-11-15).
   */
  const near: Point = { x: 780, y: 648 };
  const far: Point = { x: 636, y: 936 };
  const twoChests: Observation = {
    screen: 'dungeonmap',
    atMs: 100,
    confidence: 0.9,
    map: {
      floorTitle: 'B1F',
      titleKey: '0001c00003e6c00003efe00003874000',
      player: { x: 19, y: 21 },
      anchor: { at: { x: 960, y: 540 }, cell: { x: 19, y: 21 }, kind: 'chevron' },
      icons: [{ kind: 'chest', at: null, screen: near }, { kind: 'chest', at: null, screen: far }],
    },
  };

  it('skips it, aims at the next chest, and leaves when none is left', async () => {
    const { world, host, actuator, clock } = makeWorld({ observation: twoChests });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(walkCalls(mapOf(twoChests), near));
    clock.advance(100);
    await world.tick(); // the stillness baseline

    // The party never moves. The first refusal is retried on the settled map, not acted on.
    clock.advance(5_100);
    await world.tick();
    expect(actuator.calls).toEqual([...walkCalls(mapOf(twoChests), near), ...walkCalls(mapOf(twoChests), near)]);

    // The second refusal makes that chest (by its pixel) unreachable in the same tick: the next walk is the other chest.
    clock.advance(100);
    await world.tick();
    clock.advance(5_100);
    await world.tick();
    expect(actuator.calls.slice(-2)).toEqual(walkCalls(mapOf(twoChests), far));
    expect(host.logRecords.some((line) => line.message.includes('trying once more'))).toBe(true);
    expect(host.logRecords.some((line) => line.message.includes('skipping it this cycle'))).toBe(true);
  });

  it('skips the cell at once when the tile raises no 自動移動 element, and then leaves', async () => {
    // The walk refuses as soon as the game raises no element (2026-11-02): no five-second wait, no
    // pressed L, and the farm moves on to the other chest in the next tick.
    const { world, host, actuator, clock } = makeWorld({
      observation: twoChests,
      moveResult: { ok: false, reason: 'timeout', detail: 'the tile raised no 自動移動 element' },
    });
    await started(world, host);

    // Each walk is a paced operation: the pace between two of them is real time (2026-11-07).
    for (let index = 0; index < 5; index += 1) {
      await world.tick();
      clock.advance(800);
    }

    // Each chest is refused twice before it is skipped: the first refusal is often the map's fade,
    // and the operator's rule is to claim every chest that is available. With both skipped, the farm
    // leaves by the exit.
    expect(actuator.calls).toEqual([`key ${SCAN.EXIT} 60`]);
    const skips = host.logRecords.filter((line) => line.message.includes('cannot be walked to'));
    expect(skips.filter((line) => line.message.includes('trying once more'))).toHaveLength(2);
    expect(skips.filter((line) => line.message.includes('skipping it this cycle'))).toHaveLength(2);
    expect(skips[0]!.message).toContain('the tile raised no 自動移動 element');
  });

  it('does not mark a chest unreachable when the walk could not be aimed', async () => {
    // Live 2026-11-06 02:05 (`t-mw3veimb-ppbm9u`): the map read that aimed the tap was stale, every tap
    // landed three cells off, and two reachable chests were put on the unreachable list and left behind.
    // A walk nobody could aim is no evidence about the cell, so it is retried, never skipped.
    const { world, host, actuator, clock } = makeWorld({ observation: twoChests, blindAim: true });
    await started(world, host);

    await world.tick();
    clock.advance(800);
    await world.tick();

    // Two walks were attempted, neither tapped a point — and neither pressed `R`: the pointer toggle
    // is the walk's retry after a click, and an unaimed walk never clicked (ladder 2026-11-17).
    expect(actuator.calls).toEqual([]);
    expect(host.logRecords.filter((line) => line.message.includes('the walk was not aimed'))).toHaveLength(2);
    expect(host.logRecords.some((line) => line.message.includes('cannot be walked to'))).toBe(false);
    expect(host.logRecords.some((line) => line.message.includes('skipping it this cycle'))).toBe(false);
    expect(world.isRunning()).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// The cycle's rest at the inn (operator rule 2026-11-06)
// ---------------------------------------------------------------------------------------------

describe("the cycle's rest", () => {
  const FARM = '000000007f3ffe007ffeff00220bb600';
  const INN_AT = { x: 916, y: 488 };
  const village: Observation = { screen: 'town', atMs: 100, confidence: 0.9 };
  const farmMap: Observation = {
    screen: 'dungeonmap',
    atMs: 100,
    confidence: 0.9,
    map: { floorTitle: 'B1F', titleKey: FARM, player: { x: 19, y: 21 }, anchor: { at: { x: 960, y: 540 }, cell: { x: 19, y: 21 }, kind: 'chevron' }, icons: [] },
  };

  function restTask(
    timeoutMs: number,
    every?: number,
  ): { task: SessionTask; definition: TaskDefinition } {
    const definition: TaskDefinition = {
      id: 'ffxi-4f',
      label: '[Chest] FFXI 4F',
      floor: { titleKey: FARM },
      goal: { site: 'ffxi-gcn', zone: 'ffxi-zone3' },
      exit: { timeoutMs: 1_000, steps: [{ op: 'tap' as const, at: [1, 2] as const }] },
      rest: { at: INN_AT, timeoutMs, ...(every === undefined ? {} : { every }) },
    };
    const task: SessionTask = {
      enter: async () => ({ ok: true, steps: 0, ms: 0 }),
      runScript: async () => ({ ok: true, steps: 15, ms: 1, complete: true }),
      abort: () => {},
      orient: { goal: definition.goal!, floor: definition.floor.titleKey },
      rest: definition.rest,
    };
    return { task, definition };
  }

  it('taps the inn, then blind-taps the centre until the inn page returns', async () => {
    const { task, definition } = restTask(90_000);
    const { world, host, actuator, perceiver, clock } = makeWorld({
      observation: farmMap,
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      cfg: { cycles: 1 },
    });
    await started(world, host);

    await world.tick();
    expect(actuator.calls.at(-1)).toBe(`tap ${INN_AT.x},${INN_AT.y}`);
    expect(world.isRunning()).toBe(true);
    expect(host.logRecords.some((line) => line.message.includes('the cycle ends with a rest at the inn'))).toBe(true);

    perceiver.observation = {
      screen: 'inn', atMs: 200, confidence: 0.9,
      rows: [{ at: { x: 1114, y: 606 }, label: '标准房' }],
    };
    clock.advance(100);
    await world.tick();
    clock.advance(100);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe('tap 1114,606');

    // The rest is not classified. The first centre tap is due 1.5 s after the confirmation.
    perceiver.observation = { screen: 'inn-rest', atMs: 300, confidence: 0.75, at: { x: 794, y: 672 } };
    clock.advance(100);
    await world.tick();
    clock.advance(1_500);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe('tap 960,540');
    expect(host.logRecords.some((line) => line.message.includes('the simplified rest: tapped the frame centre'))).toBe(true);
    expect(world.isRunning()).toBe(true);

    // The initial inn page is the only stop marker.
    perceiver.observation = {
      screen: 'inn', atMs: 400, confidence: 0.9,
      rows: [{ at: { x: 1114, y: 488 }, label: '住宿' }],
    };
    clock.advance(100);
    await world.tick();
    expect(world.isRunning()).toBe(false);
    expect(host.logRecords.some((line) => line.message.includes('the simplified rest is over; the cycle ends here'))).toBe(true);
  });

  it('blind-taps the centre after the confirmation and stops at the inn page', async () => {
    const { task, definition } = restTask(90_000);
    const { world, host, actuator, perceiver, clock } = makeWorld({
      observation: farmMap,
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      cfg: { cycles: 1 },
    });
    await started(world, host);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe(`tap ${INN_AT.x},${INN_AT.y}`);

    perceiver.observation = { screen: 'inn', atMs: 200, confidence: 0.9, rows: [{ at: { x: 1114, y: 606 }, label: '标准房' }] };
    clock.advance(100);
    await world.tick();
    clock.advance(100);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe('tap 1114,606');

    perceiver.observation = { screen: 'inn-rest', atMs: 300, confidence: 0.75, at: { x: 794, y: 672 } };
    clock.advance(100);
    await world.tick();
    clock.advance(1_500);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe('tap 960,540');

    perceiver.observation = { screen: 'inn', atMs: 400, confidence: 0.9, rows: [{ at: { x: 1114, y: 488 }, label: '住宿' }] };
    clock.advance(100);
    await world.tick();
    expect(world.isRunning()).toBe(false);
  });

  it('ends the cycle unrested when the simplified rest never returns to the inn', async () => {
    const { task, definition } = restTask(5_000);
    const { world, host, actuator, perceiver, clock } = makeWorld({
      observation: farmMap,
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      cfg: { cycles: 1 },
    });
    await started(world, host);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe(`tap ${INN_AT.x},${INN_AT.y}`);

    perceiver.observation = { screen: 'inn', atMs: 200, confidence: 0.9, rows: [{ at: { x: 1114, y: 606 }, label: '标准房' }] };
    clock.advance(100);
    await world.tick();
    clock.advance(100);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe('tap 1114,606');

    perceiver.observation = { screen: 'inn-rest', atMs: 300, confidence: 0.75, at: { x: 794, y: 672 } };
    clock.advance(100);
    await world.tick();
    clock.advance(5_000);
    await world.tick();
    expect(world.isRunning()).toBe(false);
    expect(host.logRecords.some((line) => line.message.includes('the cycle ends unrested'))).toBe(true);
    // The bound is answered before the doom-tick's centre tap (2026-11-14): a doomed visit gets no
    // extra tap. The centre taps belong to a visit that is still plausibly resting.
    expect(actuator.calls.includes('tap 960,540')).toBe(false);
  });

  it('gives up on an inn page that stops reading, at the task bound', async () => {
    // Live 2026-11-14 18:17 (run F): one 住宿 tap, then the inn page kept being named for 6.5 minutes
    // with no readable room rows. The phase-'inn' branch returned before the bound, so nothing ended
    // the visit and the gate fed the stall clock every tick.
    const { task, definition } = restTask(5_000);
    const { world, host, perceiver, clock } = makeWorld({
      observation: farmMap,
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      cfg: { cycles: 1 },
    });
    await started(world, host);
    await world.tick();                                  // the gate arms and taps the inn control
    expect(host.logRecords.some((line) => line.message.includes('tapping the town inn control'))).toBe(true);

    // The page stays the inn; its rows never read again.
    perceiver.observation = { screen: 'inn', atMs: 200, confidence: 0.9, rows: [] };
    clock.advance(100);
    await world.tick();
    clock.advance(5_100);
    await world.tick();

    expect(host.logRecords.some((line) => line.message.includes('the cycle ends unrested'))).toBe(true);
    expect(world.isRunning()).toBe(false);
  });

  it('does not back out of the inn once the confirmation is answered', async () => {
    // Live 2026-11-14 19:42 (run I): 确定 at 19:42:22, then 返回 at :22 and :23 — the branch backed out
    // of the rest it had just committed (the 2026-11-06 cancelling pattern) and the rest scene never
    // came. With the gate armed, the inn page after the confirmation is the gate's, not the branch's.
    const { task, definition } = restTask(5_000);
    const { world, host, actuator, perceiver, clock } = makeWorld({
      observation: farmMap,
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      cfg: { cycles: 1 },
    });
    await started(world, host);
    await world.tick();                                  // the gate arms: the inn control tap

    const room: Observation = { screen: 'inn', atMs: 200, confidence: 0.9, rows: [{ at: { x: 1114, y: 606 }, label: '标准房' }] };
    perceiver.observation = room;
    clock.advance(100);
    await world.tick();                                  // the pacer: the first inn frame is not stable yet
    clock.advance(100);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe('tap 1114,606');

    const confirm: Observation = {
      screen: 'inn', atMs: 200, confidence: 0.9,
      rows: [{ at: { x: 854, y: 675 }, label: '取消' }, { at: { x: 1062, y: 675 }, label: '确定' }],
    };
    perceiver.observation = confirm;
    clock.advance(800);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe('tap 1062,675');

    // The page still offers only 返回 (the dialog closing): once the confirmation is committed this
    // branch must not tap it.
    const closing: Observation = { screen: 'inn', atMs: 200, confidence: 0.9, rows: [{ at: { x: 1114, y: 660 }, label: '返回' }] };
    perceiver.observation = closing;
    clock.advance(800);
    await world.tick();
    expect(actuator.calls.includes('tap 1114,660')).toBe(false);
    expect(host.logRecords.some((line) => line.message.includes('the inn: leave'))).toBe(false);
    expect(world.isRunning()).toBe(true);
  });

  it('bounds a rest page that goes back to being named the inn and stays there', async () => {
    // Live 2026-11-14 19:02 (run G): after 住宿 and 标准房 the screen flicked unknown -> inn, the gate
    // moved to its rest phase, and the "dialog is still closing" return sat above the bound: the visit
    // held cycle 3 for 11.5 min. The bound now runs before every phase's early return.
    const { task, definition } = restTask(5_000);
    const { world, host, perceiver, clock } = makeWorld({
      observation: farmMap,
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      cfg: { cycles: 1 },
    });
    await started(world, host);
    await world.tick();                                  // the gate arms and taps the inn control

    const inn: Observation = { screen: 'inn', atMs: 200, confidence: 0.9, rows: [{ at: { x: 1114, y: 606 }, label: '标准房' }] };
    perceiver.observation = inn;
    clock.advance(100);
    await world.tick();                                  // the page is named: seenInn
    perceiver.observation = { screen: 'inn-rest', atMs: 300, confidence: 0.75, at: { x: 794, y: 672 } };
    clock.advance(100);
    await world.tick();                                  // a non-inn frame: the rest phase
    perceiver.observation = inn;
    clock.advance(100);
    await world.tick();                                  // back to the inn name, then it stays

    clock.advance(5_100);
    await world.tick();
    expect(host.logRecords.some((line) => line.message.includes('the cycle ends unrested'))).toBe(true);
    expect(world.isRunning()).toBe(false);
  });

  it('arms the simplified loop when the run starts on the inn page, without finishing a cycle', async () => {
    const { task, definition } = restTask(90_000);
    const inn: Observation = {
      screen: 'inn', atMs: 100, confidence: 0.9,
      rows: [{ at: { x: 1114, y: 606 }, label: '标准房' }],
    };
    const { world, host, actuator, perceiver, clock } = makeWorld({
      observation: inn,
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      cfg: { cycles: 1 },
    });
    await started(world, host);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe('tap 1114,606');

    // The confirmation is the moment the blind loop starts: the 確定 tap goes out first, one per
    // pace behind the room tap above.
    perceiver.observation = {
      screen: 'inn', atMs: 150, confidence: 0.9,
      rows: [{ at: { x: 1062, y: 675 }, label: '确定' }],
    };
    clock.advance(800);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe('tap 1062,675');
    expect(host.logRecords.some((line) => line.message.includes('start-of-run inn rest'))).toBe(true);

    // The dialog closes on the inn page itself: that frame is not the visit's end, and the route must
    // not answer the page again while the rest is still starting.
    clock.advance(100);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe('tap 1062,675');
    expect(host.logRecords.some((line) => line.message.includes('back to the town'))).toBe(false);

    perceiver.observation = { screen: 'inn-rest', atMs: 200, confidence: 0.75, at: { x: 794, y: 672 } };
    clock.advance(100);
    await world.tick();
    clock.advance(1_500);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe('tap 960,540');

    perceiver.observation = inn;
    clock.advance(100);
    await world.tick();
    expect(world.isRunning()).toBe(true);
    expect(host.logRecords.some((line) => line.message.includes('back to the town'))).toBe(true);
    expect(host.logRecords.some((line) => line.message.includes('cycle 1 done'))).toBe(false);
  });

  it('gives up on a start-of-run rest without counting a cycle', async () => {
    const { task, definition } = restTask(5_000);
    const inn: Observation = {
      screen: 'inn', atMs: 100, confidence: 0.9,
      rows: [{ at: { x: 1114, y: 606 }, label: '标准房' }],
    };
    const { world, host, actuator, perceiver, clock } = makeWorld({
      observation: inn,
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      cfg: { cycles: 1 },
    });
    await started(world, host);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe('tap 1114,606');

    perceiver.observation = {
      screen: 'inn', atMs: 150, confidence: 0.9,
      rows: [{ at: { x: 1062, y: 675 }, label: '确定' }],
    };
    clock.advance(800);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe('tap 1062,675');

    perceiver.observation = { screen: 'inn-rest', atMs: 200, confidence: 0.75, at: { x: 794, y: 672 } };
    clock.advance(5_100);
    await world.tick();
    expect(host.logRecords.some((line) => line.message.includes('the start-of-run rest did not return to the inn'))).toBe(true);
    expect(world.isRunning()).toBe(true);
    expect(host.logRecords.some((line) => line.message.includes('cycle 1 done'))).toBe(false);
  });

  it('rests a scripted exit only on the cycle the cadence earns', async () => {
    // Whole-branch review (2026-11-14), item 1: a scripted exit called `#beginRestGate()` directly, so
    // `rest.every` was ignored on that form and every cycle rested. It makes the same cycle-end
    // decision the leave does now: the scripted form cannot stop at the Dungeon Select page — its steps
    // end where they were written — so a cycle whose rest is not due ends in the town without the inn,
    // and only the due one takes today's gate.
    const { task, definition } = restTask(90_000, 3);
    const { world, host, actuator, clock } = makeWorld({
      observation: farmMap,
      task,
      policy: createTaskPolicy(() => definition, routePolicy),
      cfg: { cycles: 3 },
    });
    await started(world, host);
    const innTap = `tap ${INN_AT.x},${INN_AT.y}`;
    const finished = (cycle: number): boolean =>
      host.logRecords.some((line) => line.message.includes(`cycle ${cycle} done; orienting back to the farm`));

    // Cycles 1 and 2 (1 and 2 of every 3): the exit script completes and the cycle finishes unrested.
    for (const cycle of [1, 2]) {
      clock.advance(800);
      await world.tick();
      expect(finished(cycle), `cycle ${cycle} finishes`).toBe(true);
      expect(host.logRecords.some((line) => line.message.includes(`cycle ${cycle} is not a rest cycle`))).toBe(true);
      expect(actuator.calls, `cycle ${cycle} taps no inn`).not.toContain(innTap);
    }

    // Cycle 3 (3 of every 3): the rest is due and takes today's gate.
    clock.advance(800);
    await world.tick();
    expect(actuator.calls.at(-1)).toBe(innTap);
    expect(host.logRecords.some((line) => line.message.includes('the cycle ends with a rest at the inn'))).toBe(true);
    expect(world.isRunning()).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// The rest town's inn (operator, 2026-11-06)
// ---------------------------------------------------------------------------------------------

describe("the game's one-off message box", () => {
  const box: Observation = { screen: 'message', atMs: 100, confidence: 0.85, at: { x: 960, y: 570 } };

  it('advances the box with one tap at the frame\'s own point, once per pace', async () => {
    const { world, host, actuator, clock } = makeWorld({ observation: box });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,570']);
    expect(host.logRecords.some((line) => line.message.includes('advanced the message box'))).toBe(true);

    // The pace is the pacing primitive's: a second tap waits for it.
    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,570']);
    clock.advance(1_200);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,570', 'tap 960,570']);
    expect(world.isRunning()).toBe(true);
  });

  it('keeps the stall clock alive while it advances a long story', async () => {
    // Live 2026-11-14 02:04: a story scene was advanced 13 times and the run still ended on the stall
    // clock — the taps were moving the story forward, but none of them marked progress. The 9.5 s
    // tick is the measured cost the OCR tier added to each message frame before the reader moved
    // ahead of it, kept here as the worst case the clock must tolerate.
    const { world, host, actuator, clock } = makeWorld({ observation: box });
    await started(world, host);
    for (let index = 0; index < 15; index += 1) {
      clock.advance(9_500);
      await world.tick();
      expect(world.isRunning(), `tick ${index}`).toBe(true);
    }
    expect(actuator.calls).toHaveLength(15);
    expect(host.logRecords.some((line) => line.message.includes('nothing changed for'))).toBe(false);
  });
});

describe('the knowledge base pages', () => {
  const records: Observation = {
    screen: 'ui-menu',
    atMs: 100,
    confidence: 0.93,
    page: 'records',
    title: '记录 (records menu)',
    exit: { x: 960, y: 870 },
  };

  it('closes a named page by the catalog exit, once per pace', async () => {
    const { world, host, actuator, clock } = makeWorld({ observation: records });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,870']);
    expect(host.logRecords.some((line) => line.message.includes('记录 (records menu): leaving by its exit'))).toBe(true);

    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,870']);
    clock.advance(1_200);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 960,870', 'tap 960,870']);
    expect(world.isRunning()).toBe(true);
  });
});

describe("the inn's rest", () => {
  const roomList = [
    { at: { x: 1114, y: 549 }, label: '马房' },
    { at: { x: 1114, y: 606 }, label: '标准房' },
    { at: { x: 1114, y: 660 }, label: '返回' },
  ];
  const innView: Observation = { screen: 'inn', atMs: 100, confidence: 0.9, rows: roomList };

  it('takes the room the World is configured for', async () => {
    const { world, host, actuator } = makeWorld({ observation: innView, cfg: { innRoom: '马房' } });
    await started(world, host);

    await world.tick();

    expect(actuator.calls).toEqual(['tap 1114,549']);
    expect(host.logRecords.some((line) => line.message.includes('the inn: rest at 马房'))).toBe(true);
    expect(world.isRunning()).toBe(true);
  });

  it('takes 标准房 when the configured room is not offered', async () => {
    const { world, host, actuator } = makeWorld({ observation: innView, cfg: { innRoom: '上等房' } });
    await started(world, host);

    await world.tick();

    expect(actuator.calls).toEqual(['tap 1114,606']);
    expect(host.logRecords.some((line) => line.message.includes('the inn: rest at 标准房'))).toBe(true);
  });

  it('answers the rest confirmation once the visit has rested, instead of cancelling it', async () => {
    // Live 2026-11-06 02:03: the room tap committed the rest, the 确定 / 取消 confirmation came up, and
    // the rested branch backed out of it with 取消 — the party left the inn without sleeping.
    const { world, host, actuator, perceiver, clock } = makeWorld({ observation: innView });
    await started(world, host);

    await world.tick();
    // 标准房 is the configured default: the room tap opens the confirmation.
    expect(actuator.calls).toEqual(['tap 1114,606']);

    perceiver.observation = {
      screen: 'inn',
      atMs: 200,
      confidence: 0.9,
      rows: [
        { at: { x: 854, y: 675 }, label: '取消' },
        { at: { x: 1062, y: 675 }, label: '确定' },
      ],
    };
    clock.advance(1_200);
    await world.tick();

    // The confirmation belongs to the rest the room opened, so it is answered, not cancelled.
    expect(actuator.calls).toEqual(['tap 1114,606', 'tap 1062,675']);
    expect(host.logRecords.some((line) => line.message.includes('the inn: confirm at 确定'))).toBe(true);
  });

  it('re-takes the room while its confirmation is arriving, instead of backing out of the list', async () => {
    // Live 2026-11-14 01:12:07-01:12:16: the 标准房 tap opened the confirmation, the next frame still
    // read the room list, and the baked-in "rested" flag turned that frame into a 返回 tap — one row
    // away from cancelling the rest the room had just opened. A visit is rested when the confirmation
    // is answered, not when a room is tapped, so the stale list re-takes the room.
    const { world, host, actuator, clock } = makeWorld({ observation: innView });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(['tap 1114,606']);

    clock.advance(1_200);
    await world.tick();
    expect(actuator.calls).toEqual(['tap 1114,606', 'tap 1114,606']);
    expect(actuator.calls).not.toContain('tap 1114,660');
  });

  it('backs out of a room list with no room it can take, and warns once', async () => {
    const bare: Observation = {
      screen: 'inn',
      atMs: 100,
      confidence: 0.9,
      rows: [
        { at: { x: 1114, y: 549 }, label: '对话' },
        { at: { x: 1114, y: 660 }, label: '离开' },
      ],
    };
    const { world, host, actuator } = makeWorld({ observation: bare });
    await started(world, host);

    await world.tick();

    expect(actuator.calls).toEqual(['tap 1114,660']);
    expect(host.logRecords.some((line) => line.message.includes('the inn: leave at 离开'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// The recovery policy in the loop (operator, 2026-11-07)
// ---------------------------------------------------------------------------------------------

describe('the recovery', () => {
  /** The named page the stepper leaves by its own exit; the frame carries the measured point. */
  const records: Observation = {
    screen: 'ui-menu',
    atMs: 100,
    confidence: 0.93,
    page: 'records',
    title: '记录 (records menu)',
    exit: { x: 960, y: 870 },
  };
  const townView: Observation = { screen: 'town', atMs: 100, confidence: 0.9 };

  it('leaves a named page by its exit step, and records the intent', async () => {
    const { world, host, actuator } = makeWorld({ observation: records });
    await started(world, host);

    await world.tick();

    expect(actuator.calls).toEqual(['tap 960,870']);
    expect(host.logRecords.some((line) => line.message.includes('记录 (records menu): leaving by its exit'))).toBe(true);
    // The page's close is now the recovery intent, not a private tap in the tick.
    const status = outcome(await tool(world, 'wvd_status').handler({}, CTX));
    expect(status.text).toContain('last intent recover');
  });

  it('collapses the party panel when the town page is the lost screen', async () => {
    // The route on town says exit, and the exit is the map's own command — but the town's world map
    // is behind the party panel (operator, 2026-11-07). The lost path is answered by the same
    // fallback the question's timeout takes: the collapse control, not a blind G.
    const { world, host, actuator } = makeWorld({ observation: townView });
    await started(world, host);

    await world.tick();

    expect(actuator.calls).toEqual(['tap ' + PARTY_PANEL_COLLAPSE.x + ',' + PARTY_PANEL_COLLAPSE.y]);
    expect(host.logRecords.some((line) => line.message.includes('party panel'))).toBe(true);
  });

  it('takes one Esc on an unnamed screen when the question times out', async () => {
    // The stepper's answer for a screen nothing named: one Esc, the transition's own key. The map
    // press this used to take belongs to the dungeon-like frame, not to a lost screen.
    const { world, host, actuator } = makeWorld({ observation: unknownButSeen, cfg: { escalateTimeoutMs: 25 } });
    await started(world, host);

    await world.tick();

    expect(actuator.calls).toEqual(['key ' + SCAN.ESC + ' 60']);
    expect(host.logRecords.some((line) => line.message.includes('has no name'))).toBe(true);
  });

  it('records what an unnamed frame was, once the probe s Esc is answered', async () => {
    // Operator rule 2026-11-08: an unnamed frame is a probe, and its result is evidence. Live 14:02 a
    // HUD-less cutscene held the run for four minutes and the log could only say "unknown 0.20"; one Esc
    // returns the walking view, and that is what the frame was.
    const { world, host, perceiver, actuator, clock } = makeWorld({ observation: unknownButSeen, cfg: { escalateTimeoutMs: 25 } });
    await started(world, host);

    await world.tick();
    expect(actuator.calls).toEqual(['key ' + SCAN.ESC + ' 60']);
    expect(host.logRecords.some((line) => line.message.includes('it was dungeon'))).toBe(false);

    perceiver.observation = dungeonView;
    clock.advance(500);
    await world.tick();

    const answer = host.logRecords.find((line) => line.message.includes('one Esc cleared the unnamed frame'));
    expect(answer?.message).toContain('it was dungeon');
  });

  it('does not recover the same screen more than three times', async () => {
    // Six stalled reads of one page: the first three leave it, the rest wait for the stall clock.
    const { world, host, actuator, clock } = makeWorld({ observation: records });
    await started(world, host);

    for (let tick = 0; tick < 6; tick += 1) {
      await world.tick();
      clock.advance(1_200);
    }

    expect(actuator.calls).toEqual(['tap 960,870', 'tap 960,870', 'tap 960,870']);
    expect(host.logRecords.some((line) => line.message.includes('did not recover after 3 steps'))).toBe(true);
  });

  it('sends nothing of its own when the stepper is done: the existing fallback stands', async () => {
    // The 3-D view is a screen the route can act on, so the stepper is `done`: no tap, no Esc — the
    // loop's own fallback (open the map) is what happens.
    const { world, host, actuator, clock } = makeWorld({
      observation: dungeonView,
      cfg: { stallStopSeconds: 2, escalateTimeoutMs: 25 },
    });
    await started(world, host);

    clock.advance(600);
    await world.tick();

    expect(actuator.calls).toEqual(['key ' + SCAN.G + ' 60']);
    // Not a recover intent at all: the loop's own fallback is the last decision it took.
    expect(host.logRecords.some((line) => line.message.includes('no step to press'))).toBe(false);
    const status = outcome(await tool(world, 'wvd_status').handler({}, CTX));
    expect(status.text).toContain('last intent open-map');
  });

  it('waits, rather than pressing the map, when a chest prompt is the stalled screen', async () => {
    // Live 2026-11-09 08:38:53: the escalation's fallback pressed G on a chest prompt, where G does
    // nothing — "open-map changed nothing" repeated until the stall clock stopped the session. The
    // chest flow is the route's own screen, so the honest fallback is a wait: the route owns the
    // screen and the stall clock is the bound; a blind press is not a recovery.
    const { world, host, actuator, clock } = makeWorld({
      observation: chestPrompt,
      cfg: { stallStopSeconds: 2, escalateTimeoutMs: 25 },
    });
    await started(world, host);

    await world.tick();                    // the prompt's 打开, in flight
    const calls = actuator.calls.length;
    clock.advance(600);
    await world.tick();                    // the stall: the question, then its timeout

    const stuck = host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck');
    expect(stuck).toHaveLength(1);
    // The recorded question's fallback is a wait, and nothing is pressed for it.
    const meta = stuck[0]!.event.meta as { escalation: { fallback: string } };
    expect(meta.escalation.fallback).toBe('wait');
    expect(stuck[0]!.event.text).toContain('waits and looks again');
    expect(actuator.calls.slice(calls)).toEqual([]);
  });

  it('answers a revive QTE itself and never presses the map into it', async () => {
    // Operator rule 2026-11-14 replaced the "ask Coo" rule: the World closes the revive prompt with the
    // modal's measured X and carries on, whichever way stopOnDeath is set. What still holds is the old
    // lesson behind this case: the recovery fallback must never press the map key into that screen.
    const revive: Observation = { screen: 'revive-qte', atMs: 100, confidence: 0.85 };
    const { world, host, actuator, clock } = makeWorld({
      observation: revive,
      cfg: { stopOnDeath: false, stallStopSeconds: 2, escalateTimeoutMs: 25 },
    });
    await started(world, host);
    const calls = actuator.calls.length;

    clock.advance(600);
    await world.tick();                    // one revive frame is a modal still drawing
    clock.advance(600);
    await world.tick();                    // the second: the close X, one press

    const presses = actuator.calls.slice(calls);
    expect(presses).toEqual(['tap 1857,1004']);
    expect(presses).not.toContain('key 34 60');
    expect(world.isRunning()).toBe(true);
    expect(host.pushed.some((pushed) => pushed.event.type === 'wvd.stuck')).toBe(false);
  });

  it('waits, rather than pressing the map, when a spent heal left its dialog up', async () => {
    // The 一键恢复 dialog is the heal's own screen. With no episode left to act on it (its deadline
    // ran out), nothing handles `quick-heal`, so the stall clock's fallback pressed G into the dialog
    // — the same class as the chest prompt, one screen further along.
    const { world, host, actuator, clock } = makeWorld({
      observation: quickHealView,
      cfg: { stallStopSeconds: 2, escalateTimeoutMs: 25 },
    });
    await started(world, host);
    const calls = actuator.calls.length;

    clock.advance(600);
    await world.tick();                    // the stall: the question, then its timeout

    const stuck = host.pushed.filter((pushed) => pushed.event.type === 'wvd.stuck');
    expect(stuck).toHaveLength(1);
    const meta = stuck[0]!.event.meta as { escalation: { fallback: string } };
    expect(meta.escalation.fallback).toBe('wait');
    expect(actuator.calls.slice(calls)).toEqual([]);
  });
});

/**
 * The frame that decided the exit (operator, 2026-11-11): `WVD_EXIT_FRAME=1` writes the map read the
 * F press was decided on - the one decision a farm cycle cannot take back, and the one whose read
 * (2026-11-11 02:38:43) had no frame on record. Off by default, and the press is identical either way.
 */
describe('the exit frame record (WVD_EXIT_FRAME)', () => {
  async function exitOnce(): Promise<{ world: WvdWorld; host: FakeHost; actuator: ScriptedActuator }> {
    const built = makeWorld({ observation: emptyMap });
    await started(built.world, built.host);
    await built.world.tick();
    return built;
  }

  it('writes the judged map and its read when the switch is on', async () => {
    const previous = process.env.WVD_EXIT_FRAME;
    process.env.WVD_EXIT_FRAME = '1';
    try {
      const { host, actuator } = await exitOnce();
      // The exit is the same press it always was.
      expect(actuator.calls).toEqual([`key ${SCAN.EXIT} 60`]);
      const record = host.pushed.find((entry) => entry.event.type === 'wvd.exit-frame');
      expect(record, 'the exit frame event').toBeDefined();
      expect(record?.event.text).toContain('floor 0001c00003e6c00003efe00003874000');
      expect(record?.event.text).toContain('player 19,21');
      expect(record?.event.text).toContain('chests none');
      expect(record?.event.text).toContain('budget 0');
      // The read is on the log too, so a run with the switch on has it in the console trail.
      expect(host.logRecords.some((line) => line.message.includes('exit decided on this frame')))
        .toBe(true);
    } finally {
      if (previous === undefined) delete process.env.WVD_EXIT_FRAME;
      else process.env.WVD_EXIT_FRAME = previous;
    }
  });

  it('writes nothing when the switch is off', async () => {
    const previous = process.env.WVD_EXIT_FRAME;
    delete process.env.WVD_EXIT_FRAME;
    try {
      const { host, actuator } = await exitOnce();
      expect(actuator.calls).toEqual([`key ${SCAN.EXIT} 60`]);
      expect(host.pushed.some((entry) => entry.event.type === 'wvd.exit-frame')).toBe(false);
    } finally {
      if (previous !== undefined) process.env.WVD_EXIT_FRAME = previous;
    }
  });
});
