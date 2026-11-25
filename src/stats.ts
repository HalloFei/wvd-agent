/**
 * The run's own log: how many chests were opened, how long each took, how many battles ran and how
 * long they took (operator, 2026-11-07: *a logging module, like the legacy wvd — how many chest
 * opened during cycles, how long each chest open takes from start to finish in average, how many
 * battle took, how long each battle took in averages*).
 *
 * Fed the game's own **mode** once per tick, not the screen: `policy/mode.ts` already holds a modal
 * mode through the frames that do not name it (a battle's resolution, a fade, the loot card after the
 * bar), so a chest and a battle are one interval each, not a dozen fragments.
 *
 * A **chest** is counted at its **open** — the World's opener press — and measured from its first
 * chest screen to the screen it is over on: one successful press is one chest, which is the
 * operator's rule (2026-11-10) after a live run counted 16 chests for 4 presses. The count is not
 * the span the loop saw: a chest the game drew across a battle closed its span at the battle and
 * counted again at the loot, and a prompt the loop walked away from counted once. A **battle** is
 * the battle mode's span: the command phase to the last combat frame. Both are summed per cycle and
 * over the run.
 *
 * Pure: no clock, no I/O, no logging — the World hands it `now` and reads `summary()`.
 */
import type { GameMode } from './contracts.ts';
import type { ScreenId } from './contracts.ts';

/** The chest's own screens: the encounter from the prompt to the loot card. */
const CHEST_SCREENS: ReadonlySet<ScreenId> = new Set<ScreenId>(['chest-prompt', 'chest-open', 'chest-qte', 'chest-opening', 'drop-item-claim']);
/** The screens that mean the chest is over: the loop is back on the map or the 3-D view. */
const CHEST_DONE_SCREENS: ReadonlySet<ScreenId> = new Set<ScreenId>(['dungeon', 'dungeonmap', 'town', 'worldmap', 'dungeon-select', 'combat']);

/**
 * Ticks of continuous **non-battle** the stats must see before a battle interval closes.
 *
 * The World's mode is fed once per tick, and a battle's own screens flicker: the loot card, a heal
 * prompt and the 3-D view alternate with `combat` for a frame or two while the game animates, and the
 * mode's two-frame exit rule lets those frames flip it. Each flip used to close the battle and start a
 * new one — run 2026-11-19-soak-99 reported **34 battles** for the **4** the log's own named screens
 * show, and the per-cycle numbers (2 and 2) were right because those cycles did not flicker. One
 * second of sustained non-battle is far longer than any flicker and far shorter than a battle.
 */
const BATTLE_DWELL_TICKS = 10;

/** One counted thing: how many, and how long they took in total. */
export interface StatSpan {
  readonly count: number;
  readonly totalMs: number;
}

/** One cycle's counts and how long the cycle took (the previous boundary to this one). */
export interface CycleStats {
  readonly cycle: number;
  readonly chests: StatSpan;
  readonly battles: StatSpan;
  /** The cycle's wall time, or null before the session ever marked a start. */
  readonly durationMs: number | null;
}

/** The run so far: every finished cycle, the totals, and the two averages. */
export interface RunStatsSummary {
  readonly cycles: readonly CycleStats[];
  readonly chests: StatSpan;
  readonly battles: StatSpan;
  /** Mean chest time, null until one chest has been seen. */
  readonly chestAvgMs: number | null;
  /** Mean battle time, null until one battle has been seen. */
  readonly battleAvgMs: number | null;
}

/** The mean of one span, or null when nothing was counted. */
export function averageOf(span: StatSpan): number | null {
  return span.count === 0 ? null : span.totalMs / span.count;
}

/** A span as one log fragment: `2 (avg 41.2 s)`, or `0`. */
export function formatSpan(span: StatSpan): string {
  const avg = averageOf(span);
  return avg === null ? '0' : `${span.count} (avg ${(avg / 1000).toFixed(1)} s)`;
}

const EMPTY: StatSpan = { count: 0, totalMs: 0 };

export class RunStats {
  #cycle = 1;
  #cycles: CycleStats[] = [];
  #chests: StatSpan = EMPTY;
  #battles: StatSpan = EMPTY;
  #totalChests: StatSpan = EMPTY;
  #totalBattles: StatSpan = EMPTY;
  #chestSinceMs: number | null = null;
  #battleSinceMs: number | null = null;
  /** Consecutive ticks of non-battle while a battle interval is open (see BATTLE_DWELL_TICKS). */
  #battleOutTicks = 0;
  /** When the current cycle began (the session start, then the last boundary): its duration's start. */
  #startedAtMs: number | null = null;
  /** The current chest interval was opened (the opener press): only then does it count and time. */
  #chestOpened = false;

  /** One tick's screen, mode and time. A `null` mode is a frame that named nothing; it holds an open
   *  battle. A chest is read from the **screen set**, not the mode: the chest mode leaves and re-enters
   *  between the loot card's frames (live 2026-11-07 01:05: one chest counted six times), while the
   *  chest's screens only stop being drawn when the loop is back on the map or the 3-D view. */
  observe(screen: ScreenId, mode: GameMode | null, now: number): void {
    const chest = CHEST_SCREENS.has(screen);
    if (chest && this.#chestSinceMs === null) this.#chestSinceMs = now;
    else if (!chest && this.#chestSinceMs !== null && CHEST_DONE_SCREENS.has(screen)) {
      // The count is the press's (`opened`); the span only adds the time, and only for a chest that
      // was actually opened — a prompt the loop walked away from is not a chest.
      if (this.#chestOpened) this.#chests = addTime(this.#chests, now - this.#chestSinceMs);
      this.#chestSinceMs = null;
      this.#chestOpened = false;
    }
    const battle = mode === 'battle';
    if (battle) {
      if (this.#battleSinceMs === null) this.#battleSinceMs = now;
      this.#battleOutTicks = 0;
    } else if (this.#battleSinceMs !== null) {
      // A battle ends only after the party has been out of it for a sustained second: a battle's own
      // loot card, heal prompt or fade alternates with `combat` for a frame, and counting those flips
      // is what turned four battles into thirty-four (run 2026-11-19-soak-99).
      this.#battleOutTicks += 1;
      if (this.#battleOutTicks >= BATTLE_DWELL_TICKS) {
        this.#battles = add(this.#battles, now - this.#battleSinceMs);
        this.#battleSinceMs = null;
        this.#battleOutTicks = 0;
      }
    }
  }

  /**
   * The World's opener click was **answered**: one answered click is one chest opened (operator,
   * 2026-11-10). The count is this event, never the span the loop happened to see — and never the
   * press itself: a panel that ignores the click sends presses and opens nothing, and run
   * 2026-11-24-soak-99b reported 57 chests for the 24 its finished cycles hold (2026-11-25).
   */
  opened(now: number): void {
    this.#chestSinceMs ??= now;
    // One encounter is one chest, however many presses it takes: a trapped chest can draw its panel
    // again after the QTE and the World presses the card a second time (run 2026-11-19-soak-99: 7
    // presses for 5 chest prompts). The interval is already open for this chest, so this is the same
    // chest being reopened, not a new one.
    if (this.#chestOpened) return;
    this.#chestOpened = true;
    this.#chests = { count: this.#chests.count + 1, totalMs: this.#chests.totalMs };
  }

  /**
   * Close whatever is still open at the end of the session, so a run that stopped inside a battle
   * reports it (live 2026-11-07: the loop stalled in a battle and the summary said `battles 0`).
   */
  finish(now: number): void {
    if (this.#chestSinceMs !== null) {
      if (this.#chestOpened) this.#chests = addTime(this.#chests, now - this.#chestSinceMs);
      this.#chestSinceMs = null;
      this.#chestOpened = false;
    }
    if (this.#battleSinceMs !== null) {
      this.#battles = add(this.#battles, now - this.#battleSinceMs);
      this.#battleSinceMs = null;
      this.#battleOutTicks = 0;
    }
  }

  /** The session started at `now`: the first cycle's duration starts here. A boundary re-stamps it. */
  markStart(now: number): void {
    this.#startedAtMs = now;
  }

  /** Close the cycle at `now` and start the next one's counters. */
  endCycle(now: number): CycleStats {
    this.finish(now);
    const durationMs = this.#startedAtMs === null ? null : now - this.#startedAtMs;
    const cycle: CycleStats = {
      cycle: this.#cycle, chests: this.#chests, battles: this.#battles, durationMs,
    };
    this.#startedAtMs = now;
    this.#cycles = [...this.#cycles, cycle];
    this.#totalChests = combine(this.#totalChests, this.#chests);
    this.#totalBattles = combine(this.#totalBattles, this.#battles);
    this.#chests = EMPTY;
    this.#battles = EMPTY;
    this.#cycle += 1;
    return cycle;
  }

  /**
   * Completed intervals only: a battle or chest still open is not counted yet. The heal's schedule
   * watches these deltas (2026-11-09) — one event per completed battle or chest, never per tick.
   */
  get completed(): { readonly battles: number; readonly chests: number } {
    return {
      battles: this.#totalBattles.count + this.#battles.count,
      chests: this.#totalChests.count + this.#chests.count,
    };
  }

  /** The run so far. A cycle still in progress is not in `cycles`; its counts are in the totals. */
  summary(): RunStatsSummary {
    const chests = combine(this.#totalChests, this.#chests);
    const battles = combine(this.#totalBattles, this.#battles);
    return {
      cycles: this.#cycles,
      chests,
      battles,
      chestAvgMs: averageOf(chests),
      battleAvgMs: averageOf(battles),
    };
  }

  /** The cycle in progress, for a log line that must not wait for the boundary. */
  get cycle(): number {
    return this.#cycle;
  }
}

/** One span in a run's report: the count, the time it took, and the mean of one. */
export interface ReportSpan {
  readonly count: number;
  readonly totalMs: number;
  readonly avgMs: number | null;
}

/** One finished cycle in a run's report: what it held, how long it took, and the cycle's cost per item. */
export interface ReportCycle {
  readonly cycle: number;
  /** The cycle's wall time: the previous boundary (or the session start) to this one. */
  readonly durationMs: number | null;
  readonly chests: ReportSpan;
  readonly battles: ReportSpan;
  /** The whole cycle divided by its count — the operator's number (2026-11-14), not the span average. */
  readonly perChestMs: number | null;
  readonly perBattleMs: number | null;
}

/**
 * The run's numbers as a run report carries them (operator, 2026-11-14: *each run has its report*).
 * `cycles`/`totals` are the **finished** cycles; `running` is the session's whole count, a cycle the
 * session stopped inside included (its intervals were closed by `finish`).
 */
export interface ReportStats {
  readonly cycles: readonly ReportCycle[];
  readonly totals: {
    readonly cycles: number;
    readonly durationMs: number;
    readonly chests: ReportSpan;
    readonly battles: ReportSpan;
    readonly perChestMs: number | null;
    readonly perBattleMs: number | null;
  };
  readonly running: {
    readonly chests: ReportSpan;
    readonly battles: ReportSpan;
  };
}

const reportSpan = (span: StatSpan): ReportSpan =>
  ({ count: span.count, totalMs: span.totalMs, avgMs: averageOf(span) });

/** The summary as the report's stats block: per-cycle and total, with the duration-derived averages. */
export function reportStats(summary: RunStatsSummary): ReportStats {
  const cycles = summary.cycles.map((cycle): ReportCycle => ({
    cycle: cycle.cycle,
    durationMs: cycle.durationMs,
    chests: reportSpan(cycle.chests),
    battles: reportSpan(cycle.battles),
    perChestMs: cycle.durationMs !== null && cycle.chests.count > 0
      ? cycle.durationMs / cycle.chests.count : null,
    perBattleMs: cycle.durationMs !== null && cycle.battles.count > 0
      ? cycle.durationMs / cycle.battles.count : null,
  }));
  const durationMs = summary.cycles.reduce((sum, cycle) => sum + (cycle.durationMs ?? 0), 0);
  const chests = summary.cycles.reduce((span, cycle) => combine(span, cycle.chests), EMPTY);
  const battles = summary.cycles.reduce((span, cycle) => combine(span, cycle.battles), EMPTY);
  return {
    cycles,
    totals: {
      cycles: cycles.length,
      durationMs,
      chests: reportSpan(chests),
      battles: reportSpan(battles),
      perChestMs: chests.count === 0 ? null : durationMs / chests.count,
      perBattleMs: battles.count === 0 ? null : durationMs / battles.count,
    },
    running: { chests: reportSpan(summary.chests), battles: reportSpan(summary.battles) },
  };
}

function add(span: StatSpan, ms: number): StatSpan {
  return { count: span.count + 1, totalMs: span.totalMs + Math.max(0, ms) };
}

/** A span's time only: the count was already the press's. */
function addTime(span: StatSpan, ms: number): StatSpan {
  return { count: span.count, totalMs: span.totalMs + Math.max(0, ms) };
}

function combine(a: StatSpan, b: StatSpan): StatSpan {
  return { count: a.count + b.count, totalMs: a.totalMs + b.totalMs };
}
