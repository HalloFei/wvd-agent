/**
 * The revive QTE's rings, measured rather than templated: a frame in, the ring radii about the frame
 * centre out.
 *
 * The trial draws two concentric rings about the **frame's own centre** — the live 2026-11-30 frame
 * fits R = 214 px at (960, 539) on a 1920x1080 frame, one pixel off dead centre — so the profile's
 * origin is the frame's centre and a centre search would buy that pixel for forty times the cost.
 * What is *not* assumed is which ring is which: the F-ring (the fixed gate) and the V-ring (the one
 * that scales) are told apart by **motion** in `policy/revive-qte.ts`, never by radius here.
 *
 * The measurement is a circle fit: for each radius, the mean luma **on** the circle minus the mean
 * luma of the annulus at ±6 px around it. A drawn ring is a local maximum of that difference; the
 * stone floor, the fallen member and the hand-glow behind them are not. On the live frame the
 * judgment ring scores 113 and the command screen has no peak anywhere in the band — the separation
 * the `REVIVE_RING_PROMINENCE_MIN` floor sits in.
 *
 * The rings are white-violet, not saturated violet, so this reads luma and not the perceiver's
 * `b >= g + 8` rule: the swirl that opens the prompt is the pale-violet one, and it must not be
 * mistaken for a ring (it is a spiral; its profile has no single maximum).
 *
 * Cost is 120 k samples a frame — the trig is a table and the three circles of one radius share it —
 * which keeps a 1080p frame at a few milliseconds and leaves a 30 Hz sampling loop its budget.
 */
import type { Point, RgbaImage } from '../contracts.ts';

/** A ring candidate: its radius and how far it stands above the surrounding annulus, in luma. */
export interface RingPeak {
  readonly radius: number;
  readonly prominence: number;
}

/** One frame's answer: where the profile was taken, and every radius that stands out. */
export interface ReviveRingFacts {
  readonly centre: Point;
  readonly peaks: readonly RingPeak[];
}

/** The radii a revive trial can draw in: below this is the fallen member, above is the HUD. */
export const REVIVE_RADIUS_MIN = 40;
export const REVIVE_RADIUS_MAX = 320;
/** Angles per circle: 2° steps resolve a 1 px radius change at 260 px (4.5 px of arc). */
const ANGLES = 180;
/** The annulus offset the background is read at — the width of the ring's own stroke, near enough. */
const ANNULUS = 6;
/** A peak must stand this far above its own annulus to be a ring and not texture. */
export const REVIVE_RING_PROMINENCE_MIN = 25;
/** Two peaks closer than this are one ring seen twice. */
const PEAK_SEPARATION = 6;

const LUMA_R = 299;
const LUMA_G = 587;
const LUMA_B = 114;

/** The unit circle, once: a profile at 221 radii is 119 k samples, and trig per sample is the cost. */
const COS = new Float64Array(ANGLES);
const SIN = new Float64Array(ANGLES);
for (let a = 0; a < ANGLES; a += 1) {
  COS[a] = Math.cos((a / ANGLES) * Math.PI * 2);
  SIN[a] = Math.sin((a / ANGLES) * Math.PI * 2);
}

/** Luma at a pixel, or `null` outside the frame. */
function lumaAt(data: Uint8Array, width: number, height: number, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= width || y >= height) return NaN;
  const offset = (y * width + x) * 4;
  if (offset + 2 >= data.length) return NaN;
  return (data[offset]! * LUMA_R + data[offset + 1]! * LUMA_G + data[offset + 2]! * LUMA_B) / 1000;
}

/**
 * The prominence profile: mean luma on each radius minus the mean of its two annuli. Positive where a
 * bright ring is drawn, near zero on flat texture, negative in a dark well. A radius whose circle
 * leaves the frame is `-Infinity`: a circle that is half outside is not a measurement.
 */
function ringProfile(image: RgbaImage, cx: number, cy: number): number[] {
  const { data, width, height } = image;
  const profile: number[] = [];
  for (let r = REVIVE_RADIUS_MIN; r <= REVIVE_RADIUS_MAX; r += 1) {
    let sum = 0;
    let count = 0;
    let inside = 0;
    let outside = 0;
    for (let a = 0; a < ANGLES; a += 1) {
      const c = COS[a]!;
      const s = SIN[a]!;
      const on = lumaAt(data, width, height, Math.round(cx + c * r), Math.round(cy + s * r));
      if (Number.isNaN(on)) { count = -1; break; }
      const inward = lumaAt(data, width, height, Math.round(cx + c * (r - ANNULUS)), Math.round(cy + s * (r - ANNULUS)));
      const outward = lumaAt(data, width, height, Math.round(cx + c * (r + ANNULUS)), Math.round(cy + s * (r + ANNULUS)));
      if (Number.isNaN(inward) || Number.isNaN(outward)) { count = -1; break; }
      sum += on;
      inside += inward;
      outside += outward;
      count += 1;
    }
    if (count <= ANGLES / 2) {
      profile.push(-Infinity);
      continue;
    }
    profile.push(sum / count - (inside / count + outside / count) / 2);
  }
  return profile;
}

/** Local maxima of the profile, strongest first, at least `PEAK_SEPARATION` apart. */
function peaksOf(profile: readonly number[]): RingPeak[] {
  const maxima: RingPeak[] = [];
  for (let i = 1; i < profile.length - 1; i += 1) {
    const value = profile[i]!;
    if (!(value >= REVIVE_RING_PROMINENCE_MIN)) continue;
    if (!(value >= profile[i - 1]! && value > profile[i + 1]!)) continue;
    maxima.push({ radius: REVIVE_RADIUS_MIN + i, prominence: Math.round(value) });
  }
  maxima.sort((a, b) => b.prominence - a.prominence);
  const kept: RingPeak[] = [];
  for (const peak of maxima) {
    if (kept.some((k) => Math.abs(k.radius - peak.radius) < PEAK_SEPARATION)) continue;
    kept.push(peak);
  }
  return kept;
}

/**
 * Every ring the frame draws about its own centre. `peaks` may be empty (no ring: the prompt has not
 * reached the trial yet, or the trial is over) or from one to a few (both rings, plus a soft glow
 * that happens to be circular — the glow is the reason the tracker reads prominence as well as radius).
 */
export function reviveRingFacts(image: RgbaImage): ReviveRingFacts {
  const centre: Point = { x: Math.floor(image.width / 2), y: Math.floor(image.height / 2) };
  return { centre, peaks: peaksOf(ringProfile(image, centre.x, centre.y)) };
}
