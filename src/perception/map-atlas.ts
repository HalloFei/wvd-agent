/**
 * The floors' **fixed glyphs**, learned the one time a frame carries the party's marker.
 *
 * The dungeon map is static: the walkable tiles, the 楼梯-门, the harkens and the teleport rings sit on
 * the same cells every time the floor is drawn. Only the party moves, and only the canvas scrolls. So
 * a glyph's cell is a fact about the floor, not about the frame — and once it is known, the party's
 * chevron is not needed to index the grid (operator rule 2026-11-15: "we need to decouple cell
 * indexing from party states, cuz party moves, yet the map is static").
 *
 * That is what this atlas is: for each floor (contracts §3 `titleKey`), the cells of the glyphs that
 * never move. It is filled from any read that found both the chevron and a fixed glyph, and consulted
 * by a read that found the glyph but not the chevron. Nothing is guessed: a floor whose fixed glyphs
 * were never seen with an anchor has no entry, and a frame that draws two of the same fixed glyph
 * cannot be anchored on it (the two are not told apart), so it is left to the chevron or to no anchor.
 *
 * In memory for the session: the atlas is evidence a *run* collected, and a floor's entry is
 * re-learned by the next run's first anchored read.
 */
import type { MapIcon, Point } from '../contracts.ts';

/** The glyphs that never move on a floor, in the order the anchor tries them. */
export const STATIC_KINDS = ['stair-door', 'harken', 'teleport'] as const;

export type StaticKind = (typeof STATIC_KINDS)[number];

export interface FloorFeature {
  readonly kind: StaticKind;
  readonly cell: Point;
}

/** The fixed glyphs of the floors read this session, by `titleKey`. */
export class MapAtlas {
  readonly #floors = new Map<string, FloorFeature[]>();

  /**
   * Record a floor's fixed glyphs from a read that was **anchored**: the chevron placed every icon on
   * a cell, so those cells are the floor's, not the frame's. Icons with no cell teach nothing.
   */
  learn(titleKey: string, icons: readonly MapIcon[]): void {
    if (titleKey === '') return;
    const learned: FloorFeature[] = [];
    for (const kind of STATIC_KINDS) {
      for (const icon of icons) {
        if (icon.kind !== kind || icon.at === null) continue;
        if (learned.some((one) => one.kind === kind && one.cell.x === icon.at!.x && one.cell.y === icon.at!.y)) continue;
        learned.push({ kind, cell: { x: icon.at.x, y: icon.at.y } });
      }
    }
    if (learned.length > 0) this.#floors.set(titleKey, learned);
  }

  /** The floor's fixed glyphs, stairs-door first; `[]` for a floor never seen anchored. */
  features(titleKey: string): readonly FloorFeature[] {
    return this.#floors.get(titleKey) ?? [];
  }

  /** How many floors the atlas knows — for a report, and for a test. */
  get floors(): number {
    return this.#floors.size;
  }
}
