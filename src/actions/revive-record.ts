/**
 * The revive QTE recorder's file sink (operator, 2026-12-01): the chest QTE records its own bar, so
 * the revive trial records its own rings — the run that meets a death keeps the data that death needs.
 *
 * One directory per trial, written while the trial plays:
 *
 * - frames.jsonl — one line per sampled frame: the frame's clock, the measured peaks, and the
 *   tracker's whole snapshot (gate, ring, speed, min/max, sweeps). This is the timing evidence, at
 *   the sampler's own rate, and it costs one append.
 * - frames/NNNNN.rgba — the frame's pixels at HALF scale (960x540, RGBA, top-down), one file per
 *   frame, capped by MAX_FRAMES. Half scale keeps every frame of a ~15 s trial inside a few hundred
 *   megabytes while a ring radius stays measurable to ~2 native px; the full-precision numbers are
 *   in frames.jsonl. A whole 1080p RGBA frame is 8.3 MB and a JPEG encode is ~150 ms, which would
 *   halve the sampling rate of the very loop being measured.
 * - events.jsonl — the engage tap, every decision, every press, every miss, and the end.
 * - summary.json — the result: reason, presses, misses, sweeps, the engage-to-press clock.
 *
 * Turning the frames into a video (they are variable-rate; the sampler's rate is the run's):
 *
 *   ffmpeg -f rawvideo -pix_fmt rgba -s 960x540 -framerate 13 -i frames/%05d.rgba \
 *     -c:v libx264 -pix_fmt yuv420p revive.mp4
 *
 * A failed write is swallowed and the sink disables itself: the recording must never cost the trial
 * (the same rule as qte-record.ts).
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RgbaImage } from '../contracts.ts';
import type { ReviveRecordEvent, ReviveRecordSink } from './revive.ts';

/** Frames kept per trial: 600 is ~44 s at the engine's 13.6 fps, well past any one trial. */
const MAX_FRAMES = 600;

/** A box filter to half size, one byte per channel: 2x2 average, top-down RGBA in and out. */
function halfRgba(image: RgbaImage): Uint8Array {
  const width = Math.floor(image.width / 2);
  const height = Math.floor(image.height / 2);
  const out = new Uint8Array(width * height * 4);
  const { data } = image;
  const stride = image.width * 4;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const target = (y * width + x) * 4;
      const top = y * 2 * stride + x * 2 * 4;
      for (let channel = 0; channel < 4; channel += 1) {
        out[target + channel] = (
          data[top + channel]! + data[top + 4 + channel]!
          + data[top + stride + channel]! + data[top + stride + 4 + channel]!
        ) >> 2;
      }
    }
  }
  return out;
}

/**
 * A sink writing <dir>/frames.jsonl, <dir>/frames/*.rgba, <dir>/events.jsonl and <dir>/summary.json;
 * the directory tree is created when the recorder starts.
 */
export function createReviveFileRecorder(dir: string): ReviveRecordSink {
  mkdirSync(join(dir, 'frames'), { recursive: true });
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({
    script: 'src/actions/revive-record.ts',
    startedAt: new Date().toISOString(),
    frameScale: 0.5,
    maxFrames: MAX_FRAMES,
  }, null, 2) + '\n');

  let frames = 0;
  let broken = false;
  return (event: ReviveRecordEvent): void => {
    if (broken) return;
    try {
      if (event.kind === 'frame') {
        frames += 1;
        const { image, ...rest } = event;
        appendFileSync(join(dir, 'frames.jsonl'), JSON.stringify({
          n: frames, ...rest, hasImage: image !== undefined,
        }) + '\n');
        if (image !== undefined && frames <= MAX_FRAMES) {
          writeFileSync(
            join(dir, 'frames', String(frames).padStart(5, '0') + '.rgba'),
            halfRgba(image),
          );
        }
        return;
      }
      if (event.kind === 'end') {
        writeFileSync(join(dir, 'summary.json'), JSON.stringify({
          ...event.result, frames, endedAt: new Date().toISOString(),
        }, null, 2) + '\n');
      }
      appendFileSync(join(dir, 'events.jsonl'), JSON.stringify(event) + '\n');
    } catch {
      // The recording is scratch: a full disk or a closed handle must not cost the trial.
      broken = true;
    }
  };
}
