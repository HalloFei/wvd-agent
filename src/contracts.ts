/**
 * Mirror of `docs/specs/2026-10-24-contracts.md`, declaration for declaration. The spec is binding:
 * when one changes the other changes in the same commit, and nothing is added here that the spec
 * does not have. The independence rules in §0 govern every module that imports this file.
 *
 * This file declares; it implements nothing. `planTap` is implemented by
 * `src/policy/qte.ts` (contracts §7, §9).
 */

// §1 Frame and capture

export interface RgbaImage {
  readonly data: Uint8Array;   // RGBA, row-major, 4 bytes per pixel
  readonly width: number;
  readonly height: number;
}

/** A captured frame. The encoding is private to the FrameSource that produced it. */
export interface Frame {
  readonly atMs: number;                 // performance.now() at capture start, World domain
  readonly width: number;
  readonly height: number;               // device pixels of the game window
  toRgba(): Promise<RgbaImage>;          // decoding happens inside the source
}

export interface FrameSource {
  capture(): Promise<Frame>;
  /** A band of the next frame: `rect`'s own rectangle, in the frame's device pixels. Optional, so
   *  every existing realizer still conforms and the QTE sub-loop falls back to `capture()`. The
   *  returned Frame is the crop — its `width`/`height` are the rect's — and its `atMs` is stamped
   *  as `capture()` stamps one. */
  captureBand?(rect: PixelRect): Promise<Frame>;
}

// §2 Screens

/** `dungeon` is the 3D exploration view: party walking, HUD up, no map open. The route opens the map
 *  from it; it is distinct from `unknown` (a black or uniform frame has no HUD at all).
 *
 *  `unknown` has two strengths (§2): confidence 0 means nothing was drawn (a uniform or black
 *  frame), the only confidence that may end a session; a positive confidence below every act floor
 *  means something is drawn and no recogniser can name it, which escalates. */
export type ScreenId =
  | 'town' | 'worldmap' | 'dungeon' | 'dungeonmap' | 'combat'
  /**
   * The battle's skill detail panel: the slot tap's dialog, its 取消/確定 pair and the 確定 the battle
   * owes (2026-11-08). Named so a 20 s question and its Esc can never cancel the panel again.
   */
  | 'skill-panel'
  | 'chest-open' | 'chest-qte' | 'chest-opening' | 'drop-item-claim' | 'loading' | 'chest-prompt'
  | 'dungeon-select' | 'character-page' | 'main-character-dead' | 'revive-qte' | 'harken-menu'
  /**
   * The party wipe's full revival (再起之火, operator 2026-12-01): the red field, the counter of lit
   * flames and the 再起 / 接受死亡 rows. Named so the loop spends a charge and rises instead of pacing on
   * an unnamed frame until the stall clock stops the segment (2026-12-01 22:42).
   */
  | 'party-wipe'
  /**
   * The harken's blessing choice (2026-11-11): the 加护 rows and 什么也不做, no 归还. The choices are
   * random and change daily, so the loop never reads them - it always takes the **first row**.
   */
  | 'blessing-choice'
  /**
   * The 一键恢复 dialog (2026-11-09): the heal's own page over the character page — its 关闭 / 恢复
   * buttons are the evidence, and the 恢复 button's matched point is the press target.
   */
  | 'quick-heal'
  | 'inn' | 'inn-rest' | 'message' | 'ui-menu' | 'unknown';

// §3 Perception

export interface Point { readonly x: number; readonly y: number }

/**
 * One icon drawn on the dungeon map, at its **grid cell**.
 *
 * Which markers cross a floor and which do not is the operator's account (2026-10-24), and it is the
 * distinction the route needs:
 * - **`harken`** — the white 4-point sparkle. The harken, and the point a party changes floor by.
 * - **`stairs`, `hole`** — the entries and exits: the staircase, and the down-arrow over an oval.
 *   No fixture carries the mirrored (`stair_down`) staircase, so no up/down direction is published.
 * - **`teleport`** — the orchid ring (the mobile art's `stair_teleport`). **Within one floor only**:
 *   it never crosses, so no route may use it to change floor.
 * - **`chest`, `hazard`** — the resource and the obstacle.
 *
 * The kind names the glyph; where a mechanic is asserted above it is the operator's, not the
 * picture's. Navigation design §6 records what is measured and what is not.
 */
export interface MapIcon {
  readonly kind: 'chest' | 'stairs' | 'stair-door' | 'hazard' | 'teleport' | 'hole' | 'harken';
  /**
   * The icon's **screen** point in the frame's own pixels: where the glyph is drawn, measured from the
   * frame and never from a cell. A chest is a place on the screen, so tapping it needs this and only
   * this — the coordinate pair is a convenience the map draws, not the identity of the glyph.
   */
  readonly screen: Point;
  /**
   * The glyph's grid cell, or null when this frame carries no anchor to index the grid with. Null is
   * not a failure: the map is still the map, its title, floor and glyphs are all read.
   */
  readonly at: Point | null;
}

/**
 * The pixel↔cell anchor a map read publishes: where a known point is on this frame, and which cell it
 * is. `kind` names the evidence, so a caller can tell a party-relative read from a floor-fixed one.
 */
export interface MapAnchor {
  readonly at: Point;
  readonly cell: Point;
  readonly kind: 'chevron' | 'stair-door' | 'harken' | 'teleport';
}

export interface MapState {
  readonly floorTitle: string;          // the Latin token (`B1F`), or '' when the title is not Latin
  readonly titleKey: string;            // §3 R27a: the floor's 32-hex title fingerprint
  readonly player: Point;               // grid coordinates, e.g. {x:19,y:21}
  /**
   * The map's grid anchor: a point the frame draws, and the cell it is the centre of. The canvas
   * scrolls, so the anchor is measured per frame; a consumer converts a grid target with
   * `anchor.at + ((x−anchor.cell.x)·36, −(y−anchor.cell.y)·36)`.
   *
   * **The party is one anchor, not the anchor** (operator rule 2026-11-15): every grid reference used
   * to be the party chevron, so a frame that hid the chevron — a selection pill drawn over it — was
   * refused and the whole drawn map became `unknown`. The map is static; the party moves. Any fixed
   * feature on the floor (the 楼梯-门, a harken, a teleport ring) anchors the same grid, and `null`
   * means this frame offers none — the map is still read, only grid targets are unavailable.
   */
  readonly anchor: MapAnchor | null;
  readonly icons: readonly MapIcon[];
}

export interface QteZone { readonly from: number; readonly to: number }

export interface QteState {
  readonly zones: readonly QteZone[];
  readonly markerX: number;
  readonly button: Point;               // the 解除 control
  readonly attempts: number | null;
}

export interface OpenerMember {
  readonly name: string;
  readonly detect: number;              // 陷阱发现
  readonly disarm: number;              // 陷阱解除
  /**
   * 心, as the panel draws it. `null` is a card that draws **no heart at all** — the main character,
   * whose willpower the game does not display (operator rule 2026-10-31): there is no number to hold
   * against a floor, so an absent heart passes the opener's pick gate. A heart that *is* drawn but
   * cannot be read is `NaN`, and that member stays ineligible — the numeral might have been below
   * the floor. Nothing is ever substituted for either case.
   */
  readonly willpower: number | null;
  readonly feared: boolean;
}
export interface OpenerPanel { readonly members: readonly OpenerMember[] }

/** One answer, carrying the payload its screen type owns. */
export type Observation =
  | { readonly screen: 'dungeonmap'; readonly atMs: number; readonly confidence: number; readonly map: MapState }
  | { readonly screen: 'chest-qte'; readonly atMs: number; readonly confidence: number; readonly qte: QteState }
  | { readonly screen: 'chest-open'; readonly atMs: number; readonly confidence: number; readonly opener: OpenerPanel }
  | {
      readonly screen: 'harken-menu';
      readonly atMs: number;
      readonly confidence: number;
      /**
       * The menu's rows, top to bottom: where each label sits, and the label the measured library
       * knows (`null` for one it has never seen). The list is not fixed — a harken offers a floor only
       * once that floor's harken is reconstructed — so the climb decides from the rows, not a layout.
       */
      readonly rows: readonly { readonly at: Point; readonly label: string | null }[];
    }
  | {
      readonly screen: 'blessing-choice';
      readonly atMs: number;
      readonly confidence: number;
      /**
       * The choices, top to bottom: each row's point and the word the OCR read. The choice itself is
       * random and changes daily, so the loop never picks by label - it takes the first row.
       */
      readonly rows: readonly { readonly at: Point; readonly label: string | null }[];
    }
  | {
      readonly screen: 'inn';
      readonly atMs: number;
      readonly confidence: number;
      /**
       * The inn dialog's rows, top to bottom: where each row sits, and the label the measured library
       * knows. Only named rows are reported — a row the loop cannot name is one it will not tap. The
       * room options are the screen's own evidence (operator rule 2026-11-06), so a dialog offering
       * room types the library has never seen is still the inn: the policy takes the first room it
       * does not know to be a non-room.
       */
      readonly rows: readonly { readonly at: Point; readonly label: string }[];
    }
  | {
      readonly screen: 'combat';
      readonly atMs: number;
      readonly confidence: number;
      /**
       * The battle's two toggles, read off their highlight on this frame: 倍速 (multi-speed) and 自動
       * (auto battle). Absent when the frame does not show the buttons (a caller's own observation, a
       * non-1920 frame). The loop's battle order is speed → opener → auto → finish, and each press is
       * sent only when the frame says its toggle is off (operator rule 2026-11-03): both are toggles,
       * so a blind re-press would turn one back off.
       */
      readonly speedOn?: boolean;
      readonly autoOn?: boolean;
    }
  | {
      readonly screen: 'drop-item-claim';
      readonly atMs: number;
      readonly confidence: number;
      /**
       * The drop's own name, when the caption under the reward matches a recorded drop
       * (`src/perception/drops.ts`). The game draws 获得了 <item>！！, and the operator's rule (2026-11-06)
       * is that a drop the World has not seen is named after that line and recorded, so the run's
       * record says what it claimed. Absent when the line has not been recorded yet: the screen is the
       * claim screen either way, which is what keeps an unfamiliar drop from stalling the farm.
       */
      readonly item?: string;
    }
  | {
      readonly screen: 'inn-rest';
      readonly atMs: number;
      readonly confidence: number;
      /**
       * The inn's rest scene (operator, 2026-11-07): the party has taken the room and the game plays the
       * rest — a blurred inn interior with the rest caption and the yellow continue mark. The mark's own
       * centroid is the tap that advances it to the after-rest box; the rest gate counts this screen as
       * the visit, so the cycle no longer waits 90 s for a dialog that has already happened.
       */
      readonly at: Point;
    }
  | {
      readonly screen: 'ui-menu';
      readonly atMs: number;
      readonly confidence: number;
      /**
       * A page of the knowledge base (`src/ui/pages.ts`), matched by the title it draws. The World's
       * one job with it is the close: the payload carries the measured point, so the tick that reads
       * this observation sends exactly one command (operator rule 2026-11-06: a named page can always
       * be left). A page the catalog does not know stays `unknown` and escalates as before.
       */
      readonly page: string;
      /** The page's own title, for the log line and the escalation question. */
      readonly title: string;
      /** The catalog's exit row: the tap that returns to the page this one opened over. */
      readonly exit: Point;
    }
  | {
      readonly screen: 'message';
      readonly atMs: number;
      readonly confidence: number;
      /**
       * The game's one-off message box (operator, 2026-11-06): a centred dark panel with a caption line
       * and the yellow continue mark below it. The tap advances it.
       */
      readonly at: Point;
    }
  | {
      readonly screen: 'unknown';
      readonly atMs: number;
      readonly confidence: number;
      /**
       * The frame carries the dungeon's own corner evidence (the minimap arrow) although no recogniser
       * named it: the 3-D view with something drawn over it — a menu legend, a bright scene filling the
       * title band. The loop asks the game's own map about such a frame before it asks the model
       * (operator rule 2026-11-03).
       */
      readonly dungeonLike?: boolean;
    }
  | {
      readonly screen: 'character-page';
      readonly atMs: number;
      readonly confidence: number;
      /**
       * The page's X 关闭 tile on this frame: the close is a tap at the tile the reader **matched**,
       * not at a fixed coordinate (live 2026-11-09: the fixed point missed a page whose tile had moved
       * a few pixels, and the page stayed while the loop tapped it three times).
       */
      readonly at: Point;
    }
  | {
      readonly screen: 'quick-heal';
      readonly atMs: number;
      readonly confidence: number;
      /** The 恢复 button the reader matched: the press target. */
      readonly at: Point;
      /** The 关闭 button's matched point, so a scope test can reach it without a second reader. */
      readonly cancel: Point;
    }
  | { readonly screen: Exclude<ScreenId, 'dungeonmap' | 'chest-qte' | 'chest-open' | 'combat' | 'harken-menu' | 'blessing-choice' | 'inn' | 'inn-rest' | 'message' | 'ui-menu' | 'drop-item-claim' | 'character-page' | 'quick-heal' | 'unknown'>;
      readonly atMs: number; readonly confidence: number };

export interface Perceiver { observe(frame: Frame): Promise<Observation>; }

/**
 * One screen's standing on one frame (§2). `support` is the frame's cheap evidence for the screen,
 * 0 (none) to 1 (strongest measured) — ordinal, not a calibrated probability; `ruledOut` means the
 * frame's own evidence makes the screen impossible, whatever a recogniser says.
 */
export interface ScreenStanding {
  readonly screen: ScreenId;
  readonly support: number;
  readonly ruledOut: boolean;
}

/** Every screen's standing on one frame, and the answer those standings produced (§3). */
export interface Classification {
  readonly atMs: number;
  readonly standings: readonly ScreenStanding[];
  readonly answer: Observation;
}

export interface Classifier extends Perceiver {
  classify(frame: Frame): Promise<Classification>;
}

// §4 Actuation

export type ActionFailure = 'unavailable' | 'rejected' | 'timeout';

export type ActionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: ActionFailure; readonly detail?: string };

export interface Actuator {
  tap(at: Point): Promise<ActionResult>;
  doubleTap(at: Point): Promise<ActionResult>;
  holdKey(scan: number, holdMs: number): Promise<ActionResult>;   // WASD escape
  /** Press at `from`, move on a straight line, release at `to`: the world map's pan. */
  drag(from: Point, to: Point, durationMs: number): Promise<ActionResult>;
}

/**
 * The hold ceiling the World enforces on every `holdKey`, and the grace the engine's teardown gives
 * a request in flight (§5) before it kills the child.
 *
 * They are one fact, not two: on Windows the kill is `TerminateProcess`, which skips the child's
 * `releaseHeld()`, so **a hold that outlived the teardown would leave a key down** — and a stuck key
 * is worse than a refused press (§4). The invariant is `MAX_PRESS_HOLD_MS < TEARDOWN_GRACE_MS`;
 * `tests/engine.test.ts` asserts it and that no kill lands inside a maximum-length hold. The grace
 * covers the worst queue the child can still be draining: the maximum hold plus the 500 ms a first
 * capture may wait for warm-up (§5), with margin.
 */
export const MAX_PRESS_HOLD_MS = 500;
/** The longest drag the World sends: the button is down for its whole duration (§4, §5). */
export const MAX_DRAG_MS = 500;
export const TEARDOWN_GRACE_MS = 1_200;

// §5 Engine protocol (World ↔ child)

/** A rectangle in the frame's own device pixels: the origin is the window's client top-left. A crop
 *  must lie inside the frame (`x + width <= frameWidth`, `y + height <= frameHeight`), and that fit
 *  is the child's check because the codec does not know the frame; the codec only requires a
 *  non-negative integer origin and a positive integer size. */
export interface PixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The value of a successful `capture` reply. The child captures on its own cadence and serves its
 *  newest frame; the reply is **metadata only** — the pixels travel through the shared frame channel
 *  (`src/engine/vision/frame-channel.ts`), and `seq` names the slot the reply describes. `ageMs` is
 *  the duration from capture start to reply on the child's clock. */
export interface EngineCapture {
  /** The published frame's sequence in the channel: which slot this reply describes. */
  readonly seq: number;
  /** The frame's client size in device pixels — the window's, never a crop's or a downscale's. */
  readonly width: number;
  readonly height: number;
  readonly ageMs: number;  // capture start → reply, on the child's clock
}

export type EngineRequest =
  /** Ask the child for its newest frame. The reply carries the frame's metadata; the pixels are read
   *  from the channel. Cropping and downscaling are the World's own work, below the frame. */
  | { op: 'capture' }
  | { op: 'foreground' }
  /** Restore and raise the game window, then report whether it holds the foreground. The child taps
   *  Alt first: Windows only lets the foreground process hand focus away (§4). */
  | { op: 'focus' }
  | { op: 'tap'; x: number; y: number; count: 1 | 2 }
  | { op: 'key'; scan: number; holdMs: number }
  /** A press at (x1,y1), a straight-line move, a release at (x2,y2); duration in ms. */
  | { op: 'drag'; x1: number; y1: number; x2: number; y2: number; durationMs: number };

export type EngineReply =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: ActionFailure; detail?: string };

// A successful `tap` or `key` reply's `value` is `{ inputMs: number }`: the duration from request
// receipt to the `SendInput` completing, on the child's clock. `doubleTap` is one request.
// Unsolicited child → World messages: an unregistered stop hotkey is
// `{ kind:'engineProblem', detail:'stop-hotkey-unregistered' }`. The capture host reports a child it
// restarted, and a capture it gave up on, the same way (vision module).
export type EngineEvent =
  | { kind: 'stopHotkey' }
  | { kind: 'engineProblem'; detail: string };

// §6 Policy

/**
 * The recovery policy's next control (`src/policy/recover.ts`): a page leaves by its own exit, a
 * screen nothing named takes one `Esc`, the town page reveals the world map its party panel covers,
 * and a screen the route can act on is `done` — the caller's route decides from there. Carried by
 * the `recover` intent, so what the loop presses and what the model is told are one decision.
 */
export type RecoveryStep =
  | { readonly kind: 'exit-page'; readonly at: Point; readonly page: string; readonly label: string }
  | { readonly kind: 'back' }
  | { readonly kind: 'collapse-party-panel'; readonly at: Point }
  | { readonly kind: 'done'; readonly why: string };

export type Intent =
  | { kind: 'open-map' }
  /**
   * Walk to a chest. `target` is **the chest glyph's screen pixel on the frame this observation was
   * read from** (operator rule 2026-11-15: a chest is a place on the screen, and it needs no
   * coordinate pair to be found). It is an identity handle, not a tap point: the map's canvas scrolls
   * (measured 112 px / 3.1 cells between two reads on 2026-11-06), so the aim re-identifies the chest
   * glyph nearest this pixel on a frame captured at tap time and never re-uses a pixel blind.
   */
  | { kind: 'move'; target: Point }
  | { kind: 'open-chest' }
  | { kind: 'loot' }
  | { kind: 'fight' }
  | { kind: 'exit' }
  | { kind: 'recover'; step: RecoveryStep }
  | { kind: 'run-script'; name: ScriptId }
  | { kind: 'wait'; ms: number }
  | { kind: 'stop'; reason: string };

/**
 * The game's mode: which pipeline owns the screen, held between frames (operator rule 2026-11-03).
 *
 * `battle` and `chest` are modal — they own the screen until their named end, and hold through the
 * unnamed frames inside them (a skill's resolution, the revive QTE, a QTE bar's fade). `dungeon` is the
 * 3-D view and its map, `travel` the world map and Dungeon Select, `town` the rest town. `unknown`
 * is the mode nothing has named yet: the only one where an unnamed frame is the loop's own problem.
 */
export type GameMode = 'unknown' | 'battle' | 'chest' | 'dungeon' | 'travel' | 'town';

export interface RouteState {
  readonly observation: Observation;
  /** Which pipeline owns this screen; the World dispatches by it (contracts §6, `policy/mode.ts`). */
  readonly mode: GameMode;
  readonly willpower: readonly number[];
  readonly chestsRemaining: number;
  /**
   * The **screen pixels** of the chests the farm gave up on this cycle. Two causes: the walk raised
   * no 自动移動 element and the party did not move, so the game has no path there (operator rule
   * 2026-11-02); or the `由谁打开?` panel ignored the click and its one retry, so the chest cannot
   * be opened (2026-11-25). A chest is one of these when its glyph pixel is within 24 px of an
   * entry (`policy/chest-pixel.ts`). The route never aims at one again, and a map whose chests are
   * all here is done — the next stage is the exit (rest, then a fresh cycle). Pixel identity
   * 2026-11-15; the opener's cause added 2026-11-25.
   */
  readonly unreachable: readonly Point[];
}

export interface FarmPolicy { next(state: RouteState): Intent; }

export type SessionVerdict = 'ok' | 'escalate' | 'stop';

// §10 Farm tasks

/**
 * A script a task file can name. `enter` runs at session start (a scripted task only); `exit` when
 * the policy says leave; `climb` when the orientation finds the party on the stair floor.
 */
export type ScriptId = 'enter' | 'exit' | 'climb';

export type TaskKeyName = 'g' | 'e' | 'l' | 'q' | 'f' | 'r' | 'tab' | 'esc' | 'space';

export interface TaskStep {
  /**
   * `harken` reads the harken's floor menu (contracts §2 `harken-menu`) and taps one row: the
   * `destination` row when the menu offers it (the teleport), else `归还` (the party backs out and the
   * stair icon is the way up). A perceptual step, not a measured tile — the operator's rule 2026-11-03:
   * the list is not fixed, so the script reads it.
   */
  readonly op: 'tap' | 'key' | 'wait' | 'expect' | 'expectFloor' | 'travel' | 'harken' | 'open-map';
  /** `harken` only: the row's label, as the menu draws it (第一区-城外- etc.). */
  readonly destination?: string;
  readonly at?: readonly [number, number];
  readonly count?: 1 | 2;
  readonly key?: TaskKeyName;
  readonly holdMs?: number;
  readonly ms?: number;
  /** The destination id a `travel` step names; validated against the catalog at load. */
  readonly to?: string;
  readonly screen?: ScreenId;
  /** `expectFloor` only: the 32-hex floor key to gate; the task's own key when absent. */
  readonly titleKey?: string;
  /**
   * `open-map` only: none. The step means "the map is open", and the runner looks before it presses:
   * one `G` opens it from the walking view (measured live 2026-11-08, 8 of 8), while a `G` on an
   * already-open map is 移動至目的地 — a walk order that closes the map again. A blind two-press opener
   * stopped the exit script at step 1 (live 2026-11-08 13:32).
   */
  readonly timeoutMs?: number;
}

export interface TaskScript { readonly timeoutMs: number; readonly steps: readonly TaskStep[] }

/**
 * Where a farm lives, and the one measured detour on the way (contracts §10).
 *
 * A goal task does not say how to drive the game from a known starting screen: it says where the
 * farm is, and the World orients toward it from whatever screen the party is on. `site` is the
 * world-map node, `zone` the Dungeon Select row that opens one of its zones.
 */
export interface TaskGoal {
  readonly site: string;
  readonly zone?: string;
  /**
   * The floor whose map carries the measured stair-up. A party already on that floor runs the climb
   * script; the World never presses a blind tile from another floor.
   */
  readonly climb?: TaskClimb;
}

export interface TaskClimb {
  /** The 32-hex floor key the climb script's own `expectFloor` falls back to. */
  readonly from: string;
  readonly script: TaskScript;
  /**
   * The harken menu's row for the farm's floor, as the menu draws it (`harken-menu` rows, contracts
   * §2). A harken offers a floor only once that floor's harken is reconstructed (operator rule
   * 2026-11-03), so the World reads the menu: the named row is tapped when it is offered; when it is
   * not, the `归还` row backs the party out and the stair icon is the way up.
   */
  readonly destination?: string;
}

/**
 * The cycle's rest (operator rule 2026-11-06): a **rest cycle** ends where it began — asleep at the
 * inn — and every other cycle ends at the Dungeon Select page (2026-11-14, `every` below).
 *
 * `at` is the rest town's **inn control** on the town view, measured 2026-11-06 at 1920×1080: one
 * tap opens the innkeeper's dialog, and from there the inn plug-in rests the party (its rows are
 * the dialogue's own evidence). `timeoutMs` bounds the visit: the whole thing — the three dialogs,
 * the rest scene, the after-rest box and the way out — measured 23 s, and a visit that has not
 * taken the party by then is given up on so an unattended run cannot wedge on one missed tap. A
 * cycle whose rest is not due never taps `at`.
 *
 * `every` is the cadence (operator, 2026-11-14): one rest every this many cycles. Absent means 1 —
 * every cycle, the rule as first written. The rest is due **after** a finished cycle whose count is
 * a multiple of `every`, so with 3 the cycles 3, 6 and 9 rest and every other cycle ends at the
 * Dungeon Select page instead of walking out to the town.
 */
export interface TaskRest {
  readonly at: Point;
  readonly timeoutMs: number;
  /** One rest every this many cycles; absent = 1 (every cycle, the operator's rule of 2026-11-06). */
  readonly every?: number;
}

/**
 * The leave goal (contracts §10, goal form): where a cycle returns to.
 *
 * The mirror of `TaskGoal`: a scripted exit assumes the floor it starts on and the steps it has
 * already taken, which is exactly why an interrupted exit could press 归还 on the farm floor or wait
 * for a step that never ran. A leave goal names only the destination; the World judges **each frame**
 * (the screen and the floor the map carries) and sends the one command that frame allows.
 */
export interface TaskLeave {
  /** The catalogue id the leave travels to once the party is out of the dungeon (the rest town). */
  readonly to: string;
}

export interface TaskDefinition {
  readonly id: string;
  readonly label: string;
  readonly floor: { readonly titleKey: string };
  /** A scripted entry, for a task that drives itself from a known screen. Absent for a goal task. */
  readonly entry?: TaskScript;
  /** A scripted exit, for a task whose way out is a measured sequence. Exclusive with `leave`. */
  readonly exit?: TaskScript;
  /** The goal the World orients to, from any screen. Absent for a scripted task. */
  readonly goal?: TaskGoal;
  /**
   * The exit as a goal: the World judges the frame and the floor every tick, so an interrupted step
   * is re-derived instead of assumed. Exclusive with a scripted `exit` (two answers to one question).
   */
  readonly leave?: TaskLeave;
  /** The rest the cycle ends with. Absent for a task whose floor cycle has no inn. */
  readonly rest?: TaskRest;
}

/** What the World needs to orient: where the farm is, and the floor it farms on. */
export interface TaskOrient {
  readonly goal: TaskGoal;
  /** The task's own `floor.titleKey`: the floor the farm happens on. */
  readonly floor: string;
}

/**
 * The leave goal as the loop consumes it: where to return, the farm floor, and every floor of the
 * site the loop can recognise (the composition root supplies the site's own list).
 */
export interface TaskLeaveRoute {
  readonly to: string;
  /** The task's own `floor.titleKey`: the floor the farm happens on. */
  readonly farmFloor: string;
  /** Every floor of the site the loop can recognise, the farm floor included. */
  readonly knownFloors: readonly string[];
}

export type TaskFileProblem =
  | 'not-json' | 'not-an-object' | 'missing-field' | 'unknown-field' | 'unknown-op'
  | 'bad-coordinate' | 'bad-timeout' | 'bad-title-key' | 'unknown-location' | 'exclusive-field';

export type TaskLoad =
  | { readonly ok: true; readonly task: TaskDefinition }
  | { readonly ok: false; readonly reason: TaskFileProblem; readonly detail?: string };

export type TravelFailure =
  | ActionFailure | 'cancelled' | 'capture-unavailable' | 'unknown-location'
  | 'world-map-control-not-found' | 'location-not-found'
  /**
   * The session travel's four typed failures (navigation redesign §11): the target's evidence never
   * confirmed a tap, the game ignored an operation, a tap arrived on a page the target does not
   * predict, or the client rect is not the 1920x1080 the gestures were measured on. Each maps from
   * one NavFailure, one-for-one, and none is retried as a whole travel.
   */
  | 'target-not-confirmed' | 'input-ignored' | 'unexpected-arrival' | 'unsupported-resolution';

export type TravelOutcome =
  | {
    readonly ok: true;
    /** The page the session's tap arrived on (a session travel only). */
    readonly entered?: 'town' | 'dungeon-select';
    /** The party was already past the world-map entry, so no key or tap was sent. */
    readonly alreadyPastEntry?: true;
  }
  | { readonly ok: false; readonly reason: TravelFailure; readonly detail?: string };

export type ScriptFailure =
  | ActionFailure | 'expect-timeout' | 'floor-mismatch' | 'script-timeout' | 'cancelled'
  | 'capture-unavailable' | 'unknown-location' | 'world-map-control-not-found' | 'location-not-found'
  /** A `travel` step hands its travel's Failure straight to the script (steps.ts), so the session's
   *  four names are here too; no other script step produces them. */
  | 'target-not-confirmed' | 'input-ignored' | 'unexpected-arrival' | 'unsupported-resolution'
  /**
   * Not a failure: the game showed a screen the **loop** owns (a battle, a chest, the death scene),
   * so a per-tick stage yielded. The stage keeps its cursor and resumes when the loop hands the tick
   * back to it (operator rule 2026-11-05).
   */
  | 'interrupted';

export type ScriptResult =
  | {
    readonly ok: true;
    readonly steps: number;
    readonly ms: number;
    /**
     * False when a per-tick stage has more steps to run: the result is partial progress, not the end
     * of the script. Absent means complete (a blocking script, and every caller written before the
     * pump).
     */
    readonly complete?: boolean;
  }
  | { readonly ok: false; readonly step: number; readonly reason: ScriptFailure; readonly detail?: string };

/** Everything a script may touch. No step sees a session, a config or a task file. */
export interface ScriptEnv {
  readonly actuator: Actuator;
  readonly capture: () => Promise<Frame>;
  readonly observe: (frame: Frame) => Promise<Observation>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly abort: AbortSignal;
  readonly log: (line: string) => void;
  /** Travel to a catalogued node: the world map's find-and-tap, one typed result. */
  readonly travel: (to: string) => Promise<TravelOutcome>;
}

// §11 Battle openers

/** The four quick slots of the battle command phase, by their position in its 2x2 grid. */
export type BattleSlot = '左上' | '右上' | '左下' | '右下';

/**
 * Which side a cast resolves over. A multi-target skill resolves over its own targets, so the tap only
 * names the side: `party-front` is any party card (one tap, the heal covers the party), `enemy` is an
 * enemy in the group (one tap, the skill hits many).
 */
export type BattleTarget = 'party-front' | 'enemy';

/**
 * One configured opener: a member's pre-assigned skill, cast once when that member is the one whose
 * command phase is up. `name` is the member's name exactly as the ACTIVE card draws it; the list of
 * openers is the operator's config, and a name that is not on it takes the default action.
 *
 * It carries no point for the cast's resolving press: the skill detail panel's **確定** is **located on
 * the frame** (`perception/battle-panel.ts`) and the press goes to the located centre. A fixed point
 * was tried and failed twice (live 2026-11-07): the panel moves between draws — the same panel was at
 * y 975–1035 on 2026-11-05 and y 976–1037 on 2026-11-07 — and a press into the panel's body changes
 * nothing. The operator's rule (2026-11-07): *read the panel and tap the confirmation once you see it.*
 */
export interface BattleOpener {
  readonly name: string;
  readonly slot: BattleSlot;
  readonly target: BattleTarget;
}

/**
 * Reads the ACTIVE member's name off a battle frame, or null when it cannot tell (no battle HUD, no
 * gold card, a frame the reader's geometry was not measured at). The filter treats null exactly like
 * a name that is not on the list — the default action, no slot tap.
 */
export interface BattleMemberReader {
  readActiveMember(frame: Frame): Promise<string | null>;
}

/** What the loop needs from a task, and nothing else. */
export interface SessionTask {
  enter(): Promise<ScriptResult>;
  /**
   * One tick of a script. With the loop's current `observation` the stage runs **one step per tick**
   * and yields — a battle or a chest the game throws in between is the loop's to dispatch, and the
   * stage resumes from its cursor. Without it the script blocks as before (the entry, which runs
   * before the loop).
   */
  runScript(name: ScriptId, observation?: Observation | null): Promise<ScriptResult>;
  /** Stop at the next step boundary; a press already in flight completes. */
  abort(): void;
  /** The orientation a goal task declares. Absent for a scripted task: its entry drives itself. */
  readonly orient?: TaskOrient | undefined;
  /**
   * The rest the cycle ends with (operator rule 2026-11-06): the World taps this control after the
   * exit script and counts the cycle once the party is back on the town's own screen.
   */
  readonly rest?: TaskRest | undefined;
  /**
   * The leave goal the exit is judged by (contracts §10): absent for a scripted exit, which keeps
   * its cursor. A leave goal has no cursor at all — the World asks the frame every tick.
   */
  readonly leave?: TaskLeaveRoute | undefined;
}

// §7 QTE timing

export interface TapPlan {
  readonly atMs: number;
  readonly target: number;
  /**
   * The zone whose centre this plan aims at, as the bar's own frame measured it. The zone's width is
   * **not a constant**: the live bar drew 39-px zones where the corpus drew 194–229 px, and the
   * operator's rule (2026-11-18) is that it varies per encounter — the opener's chest-open state and
   * the chest's hidden difficulty both move it. A plan that does not carry its zone cannot be audited
   * afterwards: a 74-px landing is inside a 224-px zone and outside a 39-px one.
   */
  readonly zone: QteZone;
  /**
   * The ± half-width of the predicted stop's band, when the caller supplied the model's
   * uncertainties. The plan is only returned when the band lies inside the zone to the required
   * share (`overlap`); a plan aimed without uncertainty carries 0.
   */
  readonly bandPx?: number;
  /** The share of the band inside the zone, in [0, 1]; 1 when there is no band. */
  readonly overlap?: number;
}

/**
 * stop_x = markerX + v*dt + v*L + sign(v)*v²/(2a)
 * solve for the zone centre; null when no pass is feasible.
 */
export declare function planTap(input: {
  markerX: number; v: number; zones: readonly QteZone[];
  latencyMs: number; decelPxPerS2: number; horizonMs: number;
}): TapPlan | null;