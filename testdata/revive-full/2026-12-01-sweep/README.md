# Party-wipe screen (再起之火, full revival), 2026-12-01 22:42

Captured by the agent's engine child (`node scripts/live.mjs shot`) while the harness was stalled on the
same frame reading `unknown` at 0.2 confidence, during run `.tmp/runs/2026-12-01-soak-99/seg-01`
(X:21 Y:1, mode chest, 3 chests left, one escalation that hour). The loop was then stopped with the
stop hotkey so the frame would not be clicked away.

## Frames

| file | what |
| --- | --- |
| `frame-01.jpg` | the whole screen: red field, three lit flames at the top, 再起 outlined and selected, 接受死亡 below, a green flame + circled plus at the bottom right |
| `frame-02.jpg`, `frame-03.jpg` | one and two seconds later; identical, so the screen is static, not an animation |
| `crop-flames.png` | the charge counter at 4x: three lit flames, pitch 84.5 px |
| `crop-options.png` | both options at 2x |
| `crop-corner.png` | the bottom-right item affordance at 4x |

`frames.json` holds every measured box, centre and the detector that found them.

## What it means

A **full party wipe**, not the single-member revive QTE. The three flames at the top are the remaining
`再起之火` charges; **再起** spends one and revives the whole party; **接受死亡** gives up. The counter is
charged to the save, so it is a budget the loop must not spend blindly.

Unknowns are listed in `frames.json` under `unmeasured` — most important: what the **0-charge state**
looks like, because that decision (再起 unavailable) is the one that must be read, not guessed.
