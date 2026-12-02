# One live revive trial, frame by frame (2026-12-02 21:30:59)

The trial behind `t-mvy6dvsw-wadn9l`'s failure: 238 sampled frames (median 80 ms apart) of the
one death in `.tmp/runs/2026-12-02-soak-100/seg-01`, extracted from the run's own `world.log`
(`revive QTE: frame atMs=… peaks=… rF=…`) by the reporter added on 2026-12-01.

`frames.json` is `[{ atMs, peaks: [{ radius, prominence }] }]`, exactly what the sampler measured;
nothing here is re-derived. What it shows, measured:

- the **gate** is the ring at **68–70 px**: present in 219 of 238 frames (92 %);
- the **V-ring** sweeps **259 → 42 px**, detections in only 97 of 238 frames (41 %);
- tops of the sweep every ~0.57 s *as detected*, but a sawtooth fit over all samples prefers a
  **~280 ms period** (R² 0.66 against 0.03–0.06 for every other candidate), i.e. the ring loops
  ~3.5 times between two of our frames;
- **the bug**: no consecutive pair contains a peak matched within `matchPx = 6` that is *moving*
  (0 of 237 pairs), so `#learnGate`'s motion rule could never fire — `rF=` on all 238 frames,
  zero presses, and the trial died on its budget. This fixture is the reproduction.

Committed as evidence, not as a knock-out test of the pixels: the frames are the log's numbers.
