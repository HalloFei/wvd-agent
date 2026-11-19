import { describe, expect, it } from 'vitest';
import { RunStats, averageOf, formatSpan, reportStats } from '../src/stats.ts';

describe('the flicker that inflated the counts (2026-11-19)', () => {
  it('counts one battle through the loot card and heal prompts that alternate with combat', () => {
    // Run 2026-11-19-soak-99: 34 battles in the summary for the 4 the log's named screens show. The
    // flicker is the game's: a loot card, a heal prompt and the 3-D view alternate with `combat` for a
    // frame while it animates. A battle closes only after a sustained second out of it.
    const stats = new RunStats();
    stats.observe('combat', 'battle', 0);
    for (let tick = 1; tick < 300; tick += 1) {
      // A 10 Hz battle: combat, one frame of something else, combat again — 30 s of it.
      const other = tick % 3 === 0;
      stats.observe(other ? 'chest-opening' : 'combat', other ? 'chest' : 'battle', tick * 100);
    }
    // Still one battle, and the session's end closes it (a run that stops inside a battle reports it).
    stats.finish(30_000);
    expect(stats.summary().battles.count).toBe(1);
  });

  it('ends the battle once the party has really left it', () => {
    const stats = new RunStats();
    stats.observe('combat', 'battle', 0);
    for (let tick = 1; tick <= 20; tick += 1) stats.observe('dungeonmap', 'dungeon', tick * 100);
    const summary = stats.summary();
    expect(summary.battles.count).toBe(1);
    expect(summary.battles.totalMs).toBe(1_000);      // closed at the tenth tick out, 1 s after the start
  });

  it('counts one chest when the panel is pressed twice for the same encounter', () => {
    // A trapped chest can draw its 由谁打开? panel again after the QTE, and the World presses the card
    // a second time (7 presses for 5 prompts in run 2026-11-19-soak-99). Same encounter, one chest.
    const stats = new RunStats();
    stats.observe('chest-prompt', 'chest', 0);
    stats.observe('chest-open', 'chest', 100);
    stats.opened(100);
    stats.observe('chest-qte', 'chest', 200);
    stats.observe('chest-open', 'chest', 300);
    stats.opened(300);                                   // the same chest's panel, pressed again
    stats.observe('drop-item-claim', 'chest', 400);
    stats.observe('dungeon', 'dungeon', 500);
    expect(stats.summary().chests.count).toBe(1);
  });

  it('still counts a new chest after the party left the last one', () => {
    const stats = new RunStats();
    stats.observe('chest-prompt', 'chest', 0);
    stats.opened(0);
    stats.observe('dungeon', 'dungeon', 1_000);
    stats.observe('chest-prompt', 'chest', 2_000);
    stats.opened(2_000);
    stats.observe('dungeon', 'dungeon', 3_000);
    expect(stats.summary().chests.count).toBe(2);
  });
});


describe('the run stats', () => {
  it('counts a chest at its open, and measures it from its first screen to the screen it is over on', () => {
    const stats = new RunStats();
    stats.observe('chest-prompt', 'chest', 1_000);
    stats.observe('chest-open', 'chest', 2_000);
    stats.opened(2_000);                                   // the opener press: one chest opened
    stats.observe('chest-opening', 'chest', 2_500);
    stats.observe('drop-item-claim', 'chest', 3_000);
    stats.observe('dungeon', 'dungeon', 4_000);
    const summary = stats.summary();
    expect(summary.chests).toEqual({ count: 1, totalMs: 3_000 });
    expect(summary.chestAvgMs).toBe(3_000);
    expect(summary.battles).toEqual({ count: 0, totalMs: 0 });
    expect(summary.battleAvgMs).toBeNull();
  });

  it('does not count a chest the loop only saw a prompt for', () => {
    // A prompt the loop walks away from is not an open (operator, 2026-11-10: one successful press
    // is one chest). The span still closes, but it neither counts nor times.
    const stats = new RunStats();
    stats.observe('chest-prompt', 'chest', 1_000);
    stats.observe('dungeon', 'dungeon', 3_000);
    expect(stats.summary().chests).toEqual({ count: 0, totalMs: 0 });
    expect(stats.summary().chestAvgMs).toBeNull();
  });

  it('counts one chest once even when a battle interrupts it', () => {
    // The 2026-11-10 live run reported 16 chests for 4 opener presses: a chest the game drew across a
    // battle closed its span at the battle and counted again at the loot. The count is the press.
    const stats = new RunStats();
    stats.observe('chest-prompt', 'chest', 0);
    stats.opened(0);
    stats.observe('combat', 'battle', 1_000);              // the battle closes the chest's span
    stats.observe('chest-opening', 'chest', 5_000);        // the chest resumes: no second open
    stats.observe('dungeon', 'dungeon', 6_000);
    expect(stats.summary().chests.count).toBe(1);
  });

  it('does not let a screen between the chest frames split the interval', () => {
    // Live 2026-11-07 01:05: the chest mode left and re-entered between the loot card's frames and one
    // chest was counted six times. The chest's screens only end when the loop is back on the map/view.
    const stats = new RunStats();
    stats.observe('chest-prompt', 'chest', 0);
    stats.observe('unknown', 'chest', 1_000);
    stats.opened(1_000);
    stats.observe('drop-item-claim', 'chest', 2_000);
    stats.observe('message', 'chest', 2_500);
    stats.observe('dungeon', 'dungeon', 6_000);
    expect(stats.summary().chests).toEqual({ count: 1, totalMs: 6_000 });
  });

  it('holds a battle through the frames that name nothing, because the mode does', () => {
    const stats = new RunStats();
    stats.observe('combat', 'battle', 1_000);
    stats.observe('unknown', 'battle', 1_500);
    stats.observe('combat', 'battle', 9_000);
    // A battle ends after a sustained second out of it (BATTLE_DWELL_TICKS, 2026-11-19), so the map
    // frames that follow the victory are part of the wait for its end, not a close on the first one.
    for (let tick = 1; tick <= 10; tick += 1) stats.observe('dungeon', 'dungeon', 12_000 + tick * 100);
    expect(stats.summary().battles).toEqual({ count: 1, totalMs: 12_000 });
  });

  it('counts separate intervals separately and averages them', () => {
    const stats = new RunStats();
    stats.observe('chest-prompt', 'chest', 0);
    stats.opened(0);
    stats.observe('dungeon', 'dungeon', 2_000);
    stats.observe('chest-prompt', 'chest', 10_000);
    stats.opened(10_000);
    stats.observe('dungeon', 'dungeon', 16_000);
    const summary = stats.summary();
    expect(summary.chests).toEqual({ count: 2, totalMs: 8_000 });
    expect(summary.chestAvgMs).toBe(4_000);
    expect(formatSpan(summary.chests)).toBe('2 (avg 4.0 s)');
  });

  it('closes the cycle at its boundary and keeps the totals across cycles', () => {
    const stats = new RunStats();
    stats.observe('chest-prompt', 'chest', 0);
    stats.opened(0);
    stats.observe('dungeon', 'dungeon', 3_000);
    const first = stats.endCycle(3_000);
    expect(first.cycle).toBe(1);
    expect(first.chests).toEqual({ count: 1, totalMs: 3_000 });
    stats.observe('combat', 'battle', 20_000);
    stats.observe('dungeon', 'dungeon', 25_000);
    const second = stats.endCycle(25_000);
    expect(second.cycle).toBe(2);
    expect(second.chests).toEqual({ count: 0, totalMs: 0 });
    expect(second.battles).toEqual({ count: 1, totalMs: 5_000 });
    const summary = stats.summary();
    expect(summary.cycles).toHaveLength(2);
    expect(summary.chests).toEqual({ count: 1, totalMs: 3_000 });
    expect(summary.battles).toEqual({ count: 1, totalMs: 5_000 });
    expect(summary.chestAvgMs).toBe(3_000);
    expect(summary.battleAvgMs).toBe(5_000);
  });

  it('counts the battle a stalled run died inside, instead of losing it', () => {
    // Live 2026-11-07 01:06: the loop stalled in a battle and the summary said `battles 0`.
    const stats = new RunStats();
    stats.observe('combat', 'battle', 1_000);
    stats.observe('unknown', 'battle', 9_000);
    stats.finish(10_000);
    expect(stats.summary().battles).toEqual({ count: 1, totalMs: 9_000 });
  });


  it('times each cycle from the session start, and the report divides the cycle by its counts', () => {
    // Operator, 2026-11-14: the report's per-item figure is the **whole cycle** divided by the count
    // — the entry travel, the exit and the rest included — not the span average of one encounter.
    const stats = new RunStats();
    stats.markStart(1_000);
    stats.observe('chest-prompt', 'chest', 2_000);
    stats.opened(2_000);
    stats.observe('drop-item-claim', 'chest', 3_000);
    stats.observe('dungeon', 'dungeon', 4_000);         // chest 1: span 2 s
    stats.observe('combat', 'battle', 10_000);
    stats.observe('dungeon', 'dungeon', 40_000);        // battle 1: span 30 s
    const first = stats.endCycle(61_000);               // 60 s from the session start
    expect(first.durationMs).toBe(60_000);
    stats.observe('chest-prompt', 'chest', 62_000);
    stats.opened(62_000);
    stats.observe('dungeon', 'dungeon', 63_000);
    stats.endCycle(121_000);                            // 60 s from the first boundary
    const report = reportStats(stats.summary());
    expect(report.cycles).toHaveLength(2);
    expect(report.cycles[0]).toMatchObject({
      cycle: 1, durationMs: 60_000,
      perChestMs: 60_000, perBattleMs: 60_000,
    });
    expect(report.cycles[0]!.chests.avgMs).toBe(2_000);   // the span average is kept too
    expect(report.cycles[1]!.perBattleMs).toBeNull();     // a cycle with no battle has no figure
    expect(report.totals).toMatchObject({
      cycles: 2, durationMs: 120_000,
      perChestMs: 60_000, perBattleMs: 120_000,
    });
    // The running counts are everything the session saw, exactly as the World logs them.
    expect(report.running.chests.count).toBe(2);
    expect(report.running.battles.count).toBe(1);
  });

  it('reports no per-item figure for a cycle that counted none', () => {
    const stats = new RunStats();
    stats.markStart(0);
    stats.endCycle(10_000);
    const report = reportStats(stats.summary());
    expect(report.cycles[0]).toMatchObject({ durationMs: 10_000, perChestMs: null, perBattleMs: null });
    expect(report.totals.perChestMs).toBeNull();
  });

  it('averages nothing as null, and formats an empty span as zero', () => {
    expect(averageOf({ count: 0, totalMs: 0 })).toBeNull();
    expect(formatSpan({ count: 0, totalMs: 0 })).toBe('0');
  });
});
