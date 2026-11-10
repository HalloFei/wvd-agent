# The heal owns the frame it acts on, and the exit yields to the debt (P1)

Status: implemented on `feat/heal-owns-the-frame` (2026-11-10). Supersedes nothing; it is the first
step of the ownership direction the operator picked after run 9 (`docs/status.md`, 2026-11-10).

## The problem the design answers

Run 9 (`.tmp/runs/2026-11-10-9-cycles/`) left the party unhealed and the farm half done, and the two
owners of the 01:28 window were not fighting over a claim — they were each holding half of the tick:

- the **exit** held a `StageRegistry` claim from 01:27:09 (the route said `exit` on a map with no
  reachable chest), and its pump opened the map at 01:28:22 ("leaving: opening the map to read this
  floor");
- the **heal** episode started at 01:28:27 on a `dungeon` frame, and every non-`suspended` wait
  returns from the tick (`#step`), which is how it owns the interface. Its card step needs a settled
  3-D view; the map was open; nothing closes a map for a heal. It waited 90 s and failed on
  `deadline` at 01:29:57 — one second before the exit's own 110 s bound released it.

So the defect is not a claim conflict, it is that **an obligation could not produce the frame it
acts on**, and its deadline measured wall time rather than progress.

## The rule

1. **Obligations and plans.** A heal the party owes is an obligation; the leave, the orientation and
   the route are plans. An obligation outranks a plan on the frames the obligation can be paid from.
2. **Ownership is per tick, and one actor per tick.** The heal branch already returns from the tick
   when it acts; that stays. No new registry stage is added (that is P2).
3. **An obligation may take the frame back.** The map is a frame in front of the episode, not a step:
   whatever its cursor holds, the episode closes the map itself (the loop's own map toggle, one Esc
   as the fallback) and resumes.
4. **The deadline measures progress on the game's time.** Frames the game owns (a battle, a QTE, the
   chest flow) do not count, and every send restarts the bound — the same rule the battle sequence
   keeps with its blank frames.
5. **Nothing owed means nothing withheld.** The exit proceeds exactly as before when there is no heal
   debt on a frame the heal can be paid from. Off the dungeon side (the harken, the stairs, town, the
   world map) the heal cannot be paid, so the exit is not withheld either; the debt is the next floor
   visit's, or `#orientTo` cancels it on the trip.

## Where it lives

| Piece | Where |
| --- | --- |
| the map override, its own waits/retries, the progress clock | `src/policy/heal-session.ts` (`mapOpen`, `HealStepKind 'uncover'`, `#uncover`, `#seen`) |
| the gate's decision | `src/policy/leave.ts` (`leaveWaitsForHeal(screen, healActive, owed)`) |
| the wiring: map start, the uncover command, the gate at the claim and in the pump | `src/world.ts` (`#healFacts.mapOpen`, `#uncoverTries`, `#healBlocksLeave`, `#logLeaveWaitsForHeal`) |

The uncover command is the World's, not the episode's: `uncover` → `openMap()` (the loop's own G),
`escape()` on the retry. The episode names the act; the composition root owns the key.

## Failure model

- A map that will not close: two sends 2.5 s apart, then `failed: the map would not close`. The debt
  re-arms once after the backoff (`HealSchedule.gaveUp`, max 2 attempts) and is then spent, so a wrong
  key cannot hold the farm or the exit forever.
- An exit claimed before the debt armed: its next pump releases the claim and logs
  `the exit waits for the heal (owed)` once; it re-claims when the debt is spent.
- A heal that is progressing is never failed by the bound; a heal with nothing to act on still fails
  at the bound (the stall rule), and the stall clock is the outer backstop.

## Evidence

- `tests/heal-session.test.ts`: the map override at any cursor step, its bounded failure, the
  suspension-excluded clock, the per-send progress clock, and the existing four-step run.
- `tests/leave.test.ts`: the gate's table (dungeon side yes; harken/stairs/town/world map/loading no;
  a running episode always).
- `tests/world.test.ts`: "closes a map that is in front of the heal" (G is the only command on that
  tick, and the episode resumes at its own step) and "issues the exit when nothing is owed" (the E
  check, then F, with no heal start and no gate line).

## Deferred (pinned, not hidden)

- **P2** — the priority ladder of frame-driven phases, which removes claims where they are not needed
  (the direction recorded in `docs/status.md`).
- **P4** — the game as the chest enumerator (E/chest_auto primary), which removes the single-frame
  chest budget.
- `HealSchedule.abandoned()` is still called only by its test: the schedule never learns that a battle
  took the frame. It does not matter for P1 (the episode keeps its step and the new clock does not
  count the suspension), but it is the next seam.
- The uncover key order (G first, Esc second) is **not verified live**: the map's toggle was observed
  as `open-map took effect: the map is open`, and closing it was only observed via a move. The bounded
  failure is the safety net; a live probe should confirm which key closes the dungeon map.
