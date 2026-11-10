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

/** One counted thing: how many, and how long they took in total. */
export interface StatSpan {
  readonly count: number;
  readonly totalMs: number;
}

/** One cycle's counts. */
export interface CycleStats {
  readonly cycle: number;
  readonly chests: StatSpan;
  readonly battles: StatSpan;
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
    if (battle && this.#battleSinceMs === null) this.#battleSinceMs = now;
    else if (!battle && this.#battleSinceMs !== null) {
      this.#battles = add(this.#battles, now - this.#battleSinceMs);
      this.#battleSinceMs = null;
    }
  }

  /**
   * The World's opener press succeeded: **one successful press is one chest opened** (operator,
   * 2026-11-10). The count is this event, never the span the loop happened to see.
   */
  opened(now: number): void {
    this.#chestSinceMs ??= now;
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
    }
  }

  /** Close the cycle at `now` and start the next one's counters. */
  endCycle(now: number): CycleStats {
    this.finish(now);
    const cycle: CycleStats = { cycle: this.#cycle, chests: this.#chests, battles: this.#battles };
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
