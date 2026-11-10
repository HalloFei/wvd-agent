/**
 * The harken's two pages, read by their **words** (operator rule 2026-11-11: *the words are the solo
 * decider; luma and layout are only supporting evidence*).
 *
 * A harken greets the party with two views of the same dialogue:
 *
 * - the **floor list** — the reconstructed floors, then 归还, then 获得加护 and 什么也不做;
 * - the **blessing choice** — 魔力加护 / 玛纳加护 / 土攻加护 (the choices are random and change daily),
 *   then 什么也不做, and never 归还.
 *
 * The measured strip reader cannot see either live view: the labels are drawn dim over dark bars on
 * one view and over the obelisk's glow on the other, and the same label's strip does not carry across
 * (归还 scores 0.73 on the live page and 什么也不做 0.11 — 2026-11-11). The words do: the OCR reads
 * "魔力加护, 玛纳加护, 土攻加护, 什么也不做" on the blessing page and the floor list reads its floors +
 * 归还 + 什么也不做, both with their boxes. So this reader asks the OCR for the page's lines and lets
 * the WORDS decide:
 *
 * - 什么也不做 + 归还  -> `harken-menu` (rows carry the words, so the climb and the leave find 归还);
 * - 什么也不做 + a 加护 choice (and no 归还) -> `blessing-choice`; the World always takes its **first**
 *   row, because the choice itself is random and must not be parsed.
 *
 * Two things are supporting, never decisive: the cheap centred-list guard (it only decides whether a
 * frame is worth an OCR call at all) and the layout. The OCR is a process, so the page is cached for
 * `PAGE_CACHE_MS`: the dialogue does not move, and one read serves the frames the loop spends on it.
 */
import type { Frame, Observation, Perceiver, Point, RgbaImage } from '../contracts.ts';
import { readFacts } from './facts.ts';
import { ocrRunnerFromEnv, readLinesViaOcr, type OcrLine, type OcrRunner } from './ocr-process.ts';
import { screenStandings } from './screens.ts';

/** The band both views draw their rows in, as frame fractions (measured on both live views). */
const PAGE_BAND = { x0: 0.24, y0: 0.39, x1: 0.76, y1: 0.92 } as const;

/** How long one OCR answer serves the frames after it. The dialogue is static; a read is a process. */
export const PAGE_CACHE_MS = 2_500;

/** Which harken page the words name, or null. **The words are the whole decision.** */
export type HarkenPageKind = 'harken-menu' | 'blessing-choice';

/** The words, stripped of spaces: OCR sometimes puts a space between glyphs. */
function words(texts: readonly string[]): string[] {
  return texts.map((text) => text.replace(/\s+/g, ''));
}

/**
 * The page the words name: 什么也不做 is on both views and on neither battle nor map; 归还 separates the
 * floor list from the blessing choice, whose choices all end with 加护 (and change daily).
 */
export function classifyHarkenWords(texts: readonly string[]): HarkenPageKind | null {
  const all = words(texts);
  const nothing = all.some((word) => word.includes('什么也不做'));
  if (!nothing) return null;
  if (all.some((word) => word === '归还' || word.endsWith('归还'))) return 'harken-menu';
  if (all.some((word) => word.endsWith('加护'))) return 'blessing-choice';
  return null;
}

/** One row of the page: where the word sits (its centre, the tap point), and the word. */
export interface PageRow {
  readonly at: Point;
  readonly label: string;
}

/** The page the words name, with one row per word and each row's centre as its point. */
export interface HarkenPage {
  readonly kind: HarkenPageKind;
  readonly rows: readonly PageRow[];
}

export function rowsOfLines(lines: readonly OcrLine[]): PageRow[] {
  return lines.map((line) => ({
    at: { x: Math.round(line.at.x + line.width / 2), y: Math.round(line.at.y + line.height / 2) },
    label: line.text.replace(/\s+/g, ''),
  }));
}

/**
 * Read the page's lines in the band and let the words name it. `read` is injectable so the rule is
 * testable without the OCR process; the default is the OCR tier.
 */
export async function readHarkenPage(
  image: RgbaImage,
  runner: OcrRunner | null,
  read: typeof readLinesViaOcr = readLinesViaOcr,
): Promise<HarkenPage | null> {
  const region = {
    x: Math.round(image.width * PAGE_BAND.x0),
    y: Math.round(image.height * PAGE_BAND.y0),
    width: Math.round(image.width * (PAGE_BAND.x1 - PAGE_BAND.x0)),
    height: Math.round(image.height * (PAGE_BAND.y1 - PAGE_BAND.y0)),
  };
  const lines = await read(image, region, runner);
  if (lines === null || lines.length === 0) return null;
  const kind = classifyHarkenWords(lines.map((line) => line.text));
  if (kind === null) return null;
  return { kind, rows: rowsOfLines(lines) };
}

/**
 * The cheap guard: a frame with a stack of dark rows in the centre band is worth an OCR call. It is
 * **not** evidence of the page — a battle's command row and a map's canvas pass it too — and the words
 * are what decide. Sampled at a stride because it runs every frame.
 */
export function hasCentredRows(image: RgbaImage): boolean {
  if (image.width < 320 || image.height < 240) return false;
  const x0 = Math.round(image.width * 0.32), x1 = Math.round(image.width * 0.68);
  const top = Math.round(image.height * 0.52), bottom = Math.round(image.height * 0.96);
  let dark = 0, runs = 0;
  for (let y = top; y < bottom; y += 2) {
    let sum = 0, count = 0;
    for (let x = x0; x < x1; x += 4) {
      const offset = (y * image.width + x) * 4;
      sum += ((image.data[offset]! * 299 + image.data[offset + 1]! * 587 + image.data[offset + 2]! * 114) / 1000) | 0;
      count += 1;
    }
    if (count > 0 && sum / count < 115) { dark += 1; if (dark === 13) { runs += 1; if (runs >= 2) return true; } }
    else dark = 0;
  }
  return false;
}

/**
 * The harken page perceiver: the cheap guard, then the OCR, then the words. A battle's two toggles
 * being up is not asked about — the words of a battle are its commands, and the page is only read when
 * the frame is not already a battle. The bright page that used to be claimed as a battle for ~10 s
 * (live 2026-11-11 00:21:11) is fixed at the battle's own anchor: the turn-order column in
 * `combat.ts`/`facts.ts`, so no claim reaches this reader's gate. The answer is cached for
 * `PAGE_CACHE_MS` because the dialogue does not move and a read is a process.
 */
export class HarkenPagePerceiver implements Perceiver {
  readonly #runner: OcrRunner | null;
  readonly #read: typeof readLinesViaOcr;
  #cached: { readonly atMs: number; readonly page: HarkenPage } | null = null;

  constructor(options: { readonly runner?: OcrRunner | null; readonly read?: typeof readLinesViaOcr } = {}) {
    this.#runner = options.runner === undefined ? ocrRunnerFromEnv() : options.runner;
    this.#read = options.read ?? readLinesViaOcr;
  }

  async observe(frame: Frame): Promise<Observation> {
    const unknown: Observation = { screen: 'unknown', atMs: frame.atMs, confidence: 0 };
    if (this.#runner === null) return unknown;
    let image: RgbaImage;
    try {
      image = await frame.toRgba();
    } catch {
      return unknown;
    }
    const cached = this.#cached;
    if (cached !== null && frame.atMs - cached.atMs < PAGE_CACHE_MS) return answer(frame.atMs, cached.page);
    // The page is an **escalation for an unnamed frame**: a frame another screen already stands on
    // (a battle's toggles, a map's title, the town) is that screen's, and a page must never pay a
    // process for it. This is supporting evidence only - the words below are the decision.
    try {
      const standings = screenStandings(readFacts(image));
      if (standings.some((standing) => standing.support >= 0.5)) return unknown;
    } catch {
      return unknown;
    }
    if (!hasCentredRows(image)) return unknown;
    const page = await readHarkenPage(image, this.#runner, this.#read);
    if (page === null) return unknown;
    this.#cached = { atMs: frame.atMs, page };
    return answer(frame.atMs, page);
  }
}

function answer(atMs: number, page: HarkenPage): Observation {
  return { screen: page.kind, atMs, confidence: 0.95, rows: page.rows.map((row) => ({ at: row.at, label: row.label })) };
}
