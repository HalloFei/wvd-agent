/**
 * Record a live revive QTE: one measurement per captured frame, plus stills, so the prompt's phase
 * structure is measurable after a single death.
 *
 *   node ../Coopanion/node_modules/tsx/dist/cli.mjs scripts/live-record-revive.ts --seconds=1800
 *
 * Why this exists: the revive card's one open measurement (board t-mvy6dvsw-wadn9l, 2026-11-20) is what
 * the prompt *does* over time — a phase to tap, a rate to mash, or a second prompt the stills never
 * caught. Three stills cannot answer it; one live death recorded across the modal's life can.
 *
 * The frame comes from the engine's own surface read through the shared-memory frame channel
 * (\`Win32Capture\`, the same source the World reads), so the game may sit behind another window and
 * the capture costs a slot copy rather than a decode. Nothing here takes the foreground, presses a key
 * or taps: the operator plays, this only looks. Files in \`.tmp/record/revive-<stamp>/\`:
 *
 * - \`frames.jsonl\` — one line per captured frame: \`{n, atMs, ageMs, ring, ringCx, ringCy, ringPx,
 *   closeX, closeCx, closeCy, screen}\`. \`atMs\` is the frame's own instant (receipt minus the child's
 *   frame age), the same rule \`Frame.atMs\` carries; the fractions and centroids are
 *   \`perception/revive-qte.ts\`'s windows and thresholds, computed per frame;
 * - \`stills/NNNNN.jpg\` — a full-size frame every \`--still\` ms and on every change of the revive
 *   verdict, so the pixels behind each number exist;
 * - \`summary.json\` — frame count, rate, why it stopped.
 *
 * Flags: \`--seconds=<s>\` (default 1800), \`--out=<dir>\`, \`--still=<ms>\` (default 3000),
 * \`--quality=<1..100>\` (default 80).
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import { connectEngine, startEngine } from '../src/engine/child.ts';
import { Win32Capture } from '../src/engine/win32.ts';
import { openMapping } from '../src/engine/vision/channel-mapping.ts';
import { createChannel, layoutChannel } from '../src/engine/vision/frame-channel.ts';
import { REVIVE_CLOSE_X_MIN, REVIVE_RING_MIN } from '../src/perception/revive-qte.ts';

const args: Record<string, string | true> = {};
for (const arg of process.argv.slice(2)) {
  const match = /^--([^=]+)(?:=(.*))?$/.exec(arg);
  if (match) args[match[1]!] = match[2] ?? true;
}
const num = (key: string, fallback: number): number =>
  args[key] === undefined ? fallback : Number(args[key]);

const seconds = num('seconds', 1_800);
const stillMs = num('still', 3_000);
const quality = num('quality', 80);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const out = String(args.out ?? '.tmp/record/revive-' + stamp);
mkdirSync(join(out, 'stills'), { recursive: true });

/** The recogniser's own sampling rule: every 4th pixel, its two windows. */
const STRIDE = 4;
const BRIGHT_LUMA = 140;
const RING_LUMA = 100;

interface Facts {
  readonly ring: number;
  readonly ringCx: number;
  readonly ringCy: number;
  readonly ringPx: number;
  readonly closeX: number;
  readonly closeCx: number;
  readonly closeCy: number;
}

/** \`reviveFacts\`'s two fractions, plus the centroids the press point has to come from. */
function facts(image: { width: number; height: number; data: Uint8Array }): Facts {
  const { data, width, height } = image;
  const bx0 = Math.floor(width * 0.93);
  const by0 = Math.floor(height * 0.93);
  let bright = 0;
  let closeCount = 0;
  let bx = 0;
  let by = 0;
  for (let y = by0; y < height; y += STRIDE) {
    for (let x = bx0; x < width; x += STRIDE) {
      const offset = (y * width + x) * 4;
      if (offset + 2 >= data.length) continue;
      closeCount += 1;
      const luma = (data[offset]! * 299 + data[offset + 1]! * 587 + data[offset + 2]! * 114) / 1000;
      if (luma > BRIGHT_LUMA) { bright += 1; bx += x; by += y; }
    }
  }
  const rx0 = Math.floor(width * 0.25);
  const rx1 = Math.ceil(width * 0.65);
  const ry0 = Math.floor(height * 0.25);
  const ry1 = Math.ceil(height * 0.70);
  let violet = 0;
  let ringCount = 0;
  let vx = 0;
  let vy = 0;
  for (let y = ry0; y < ry1; y += STRIDE) {
    for (let x = rx0; x < rx1; x += STRIDE) {
      const offset = (y * width + x) * 4;
      if (offset + 2 >= data.length) continue;
      ringCount += 1;
      const r = data[offset]!;
      const g = data[offset + 1]!;
      const b = data[offset + 2]!;
      const luma = (r * 299 + g * 587 + b * 114) / 1000;
      if (luma > RING_LUMA && b >= g + 8 && b >= r - 5) { violet += 1; vx += x; vy += y; }
    }
  }
  return {
    ring: ringCount === 0 ? 0 : Number((violet / ringCount).toFixed(5)),
    ringCx: violet === 0 ? 0 : Math.round((vx / violet) * 10) / 10,
    ringCy: violet === 0 ? 0 : Math.round((vy / violet) * 10) / 10,
    ringPx: violet,
    closeX: closeCount === 0 ? 0 : Number((bright / closeCount).toFixed(5)),
    closeCx: bright === 0 ? 0 : Math.round((bx / bright) * 10) / 10,
    closeCy: bright === 0 ? 0 : Math.round((by / bright) * 10) / 10,
  };
}

const now = (): number => performance.now();
const t0 = now();
const rel = (atMs: number): number => Math.round((atMs - t0) * 10) / 10;
const append = (name: string, line: string): void => appendFileSync(join(out, name), line + '\n');

writeFileSync(join(out, 'meta.json'), JSON.stringify({
  script: 'scripts/live-record-revive.ts',
  startedAt: new Date().toISOString(),
  window: 'WizardryVariantsDaphne',
  stillMs, quality, seconds,
  note: 'operator drives; this process only reads the window surface',
}, null, 2) + '\n');

const layout = layoutChannel({ width: 1920, height: 1080, slots: 2 });
const channelName = 'wvd-revive-' + process.pid + '-' + Date.now();
const mapping = openMapping(channelName, layout.bytes);
const channel = createChannel(mapping.memory, layout);
const child = startEngine({ title: 'WizardryVariantsDaphne', channel: { name: channelName, bytes: layout.bytes } });
const client = connectEngine(child, { timeoutMs: 15_000 });
const source = new Win32Capture(client, channel);

let frames = 0;
let stills = 0;
let lastStillAt = -Infinity;
let lastStatusAt = 0;
let stillBroken = '';
let revive = false;
let stopReason = 'seconds';
let stale = 0;
const startedAt = new Date().toISOString();

try {
  while (rel(now()) < seconds * 1000) {
    let frame;
    try {
      frame = await source.capture();
    } catch (error) {
      // a stale frame is the loop's own refusal, not a reason to stop: the operator may be mid-screen
      stale += 1;
      if (stale > 40) {
        stopReason = 'capture-error: ' + (error instanceof Error ? error.message : String(error));
        break;
      }
      continue;
    }
    stale = 0;
    const image = await frame.toRgba();
    const read = facts(image);
    frames += 1;
    const isRevive = read.ring >= REVIVE_RING_MIN && read.closeX >= REVIVE_CLOSE_X_MIN;
    const flip = isRevive !== revive;
    revive = isRevive;
    append('frames.jsonl', JSON.stringify({
      n: frames, atMs: rel(frame.atMs), ageMs: Math.round(now() - frame.atMs), ...read,
      screen: isRevive ? 'revive-qte' : 'other',
    }));
    if (!stillBroken && (flip || rel(now()) - lastStillAt >= stillMs)) {
      lastStillAt = rel(now());
      try {
        const encoded = jpeg.encode({ data: image.data, width: image.width, height: image.height }, quality);
        stills += 1;
        writeFileSync(join(out, 'stills', String(stills).padStart(5, '0') + '.jpg'), Buffer.from(encoded.data));
        append('stills.jsonl', JSON.stringify({ still: stills, n: frames, atMs: rel(frame.atMs), flip, ...read }));
      } catch (error) {
        stillBroken = error instanceof Error ? error.message : String(error);
        console.error('wvd record: stills disabled:', stillBroken);
      }
    }
    if (rel(now()) - lastStatusAt >= 5_000) {
      lastStatusAt = rel(now());
      const elapsed = rel(now()) / 1000;
      console.log(JSON.stringify({
        atMs: rel(frame.atMs), frames, fps: Number((frames / Math.max(elapsed, 0.001)).toFixed(1)),
        stills, ring: read.ring, closeX: read.closeX, revive, stillsOn: stillBroken ? 'off' : 'on',
      }));
    }
  }
} finally {
  client.close();
}

const elapsed = rel(now()) / 1000;
const summary = {
  dir: out, frames, stills, seconds: Number(elapsed.toFixed(1)),
  fps: Number((frames / Math.max(elapsed, 0.001)).toFixed(1)),
  stopReason, startedAt, endedAt: new Date().toISOString(),
};
writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary));
