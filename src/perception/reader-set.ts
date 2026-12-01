/**
 * The one ordered set of screen recognisers, and the only place a caller gets one.
 *
 * Three callers used to each hold their own copy of this list — the app (`main.ts`), the live CLI
 * (`scripts/live.ts`) and the triage script (`scripts/classify-frame.ts`) — and they had drifted:
 * 18 readers in the app, 16 in the CLI, 12 in the triage script, with no site descriptor and no trust
 * factor below the app. That drift is not cosmetic: on 2026-11-08 20:28 a saved frame of the character
 * page classified `character-page 0.97` through the triage copy while the app named the same instant
 * `dungeon 0.80`, so a stall was diagnosed against a reader set production does not run.
 *
 * A reader set is data: the order is an optimisation (a frame's facts leave at most a few screens
 * standing, `composite.ts`), the floors are per screen, and the site descriptor carries the numbers
 * that are per location (`site.ts`). The app adds what only the app has — the site, the OCR tiers and
 * the trust book — through arguments, so every caller composes **the same** chain and a saved frame
 * answers the same question the loop asked.
 *
 * Order notes that must not be re-shuffled without re-measuring (each one was a live stall):
 *
 * - the item-claim screen before the opening: the result banner clears the opening's gates too;
 * - the inn rest scene before the opening: a blurred inn looks like the chest's warm mass;
 * - the character page before the HUD: its full-screen menu leaves the scene under it readable;
 * - the death scene before anything that reads the dungeon HUD;
 * - the world map, the town and the Dungeon Select list last: the HUD refuses them at 0.2, so a
 *   dungeon frame never pays for them;
 * - the revive QTE last: it is the battle's modal ring, and a frame already named must win first.
 */
import type { ScreenId } from '../contracts.ts';
import { UiMenuPerceiver } from '../ui/menu.ts';
import { CharacterPagePerceiver } from './character-page.ts';
import { QuickHealPerceiver } from './quick-heal.ts';
import { ChestPerceiver, type ChestPerceiverOptions } from './chest.ts';
import { ChestOpeningPerceiver } from './chest-opening.ts';
import { CombatPerceiver } from './combat.ts';
import { CompositePerceiver, type Recogniser } from './composite.ts';
import { MainCharacterDeathPerceiver } from './death.ts';
import { DungeonSelectPerceiver } from './dungeon-select.ts';
import { HarkenMenuPerceiver } from './harken.ts';
import { HarkenPagePerceiver } from './harken-page.ts';
import { HudPerceiver } from './hud.ts';
import { InnPerceiver } from './inn.ts';
import { InnRestPerceiver } from './inn-rest.ts';
import { TownPerceiver, WorldMapPerceiver } from './location.ts';
import { LoadingPerceiver } from './loading.ts';
import { LootPerceiver } from './loot.ts';
import { MapPerceiver } from './map.ts';
import { MessagePerceiver } from './message.ts';
import { ChestPromptPerceiver } from './prompt.ts';
import type { OcrReadout } from './readout-ocr.ts';
import { ReviveQtePerceiver } from './revive-qte.ts';
import { PartyWipePerceiver } from './party-wipe.ts';
import type { SiteDescriptor } from './site.ts';

/**
 * The confidence at which a recogniser's answer is trusted (contracts §3). One number for every
 * screen type on purpose: the floors are the *recognisers'* own (each returns a graded confidence and
 * refuses below its own internal gates), and this is the loop's act floor — the same 0.5 the live CLI
 * answers with, so what the CLI prints is what the loop acts on.
 */
export const ACTING_CONFIDENCE_FLOOR = 0.5;

export interface ScreenReadersOptions {
  /** The site's evidence policy (site.ts). The app passes FFXI_GCN; a script may pass none. */
  readonly site?: SiteDescriptor;
  /** The map readout's OCR escalation (readout-ocr.ts). Absent means the local digit reader only. */
  readonly readoutOcr?: OcrReadout;
  /** The opener's own options: the trap reader, the panel's allowance, the tier report. */
  readonly opener?: ChestPerceiverOptions;
  /** The act floor; defaults to {@link ACTING_CONFIDENCE_FLOOR}. */
  readonly floor?: number;
  /** Verification by action (policy/trust.ts): the per-screen floor multiplier. */
  readonly floorFactor?: (screen: ScreenId) => number;
  /**
   * Which evidence indexes the map's grid (contracts §8 `worlds.wvd.mapAnchor`): the party's chevron,
   * or a floor-fixed glyph the reader learned on this floor. Absent is `chevron`, the behaviour of the
   * day; either mode falls back to the other and then to no anchor at all.
   */
  readonly mapAnchor?: 'chevron' | 'static';
}

/** The chain, plus the two instances the loop needs by name (the map aims, the chest reads the panel). */
export interface ScreenReaders {
  readonly composite: CompositePerceiver;
  readonly map: MapPerceiver;
  readonly chest: ChestPerceiver;
  /** The readings behind the chain, in try order. */
  readonly recognisers: readonly Recogniser[];
}

/** Build the ordered recognisers. Exported so a caller can inspect or re-floor the same chain. */
export function screenRecognisers(readers: {
  readonly map: MapPerceiver;
  readonly chest: ChestPerceiver;
}, floor: number = ACTING_CONFIDENCE_FLOOR): Recogniser[] {
  const { map, chest } = readers;
  return [
    // The blank frame first: the game's own load/fade, which nothing named until 2026-11-08 (a fade
    // answered `unknown` at 0.20 and the loop escalated it, pressing Esc into a page that was open).
    // It is also the cheapest gate — a drawn frame leaves it after a few dozen samples.
    { perceiver: new LoadingPerceiver(), floor },
    // The battle's skill detail panel is **held out of the chain** too (2026-11-08 22:08): its 取消/確定
    // pair matched a **world-map** frame — the map draws bright label plates in a row, which is the same
    // shape — and the loop then stalled on "skill-panel" while travelling. Its own page is real and its
    // fixture is filed, so the reader stays (perception/skill-panel.ts) until its anchors are measured
    // against the map's plates: the pair must be *inset in a dialog*, not merely present. The 4 s
    // confirm bound (policy/battle-sequence.ts) is what protects the battle in the meantime.
    // The item filter is **not** in the chain yet, and this is deliberate (2026-11-08 22:01): its blur
    // anchor named the *world map* at 0.87 and the loop pressed three points on it. Measured — the
    // filter page is 2.3 luma / 0.25 detail, the map's frame is 10.6 / 1.42 — so the margin exists but
    // is thin, and a wrong tap on the world map travels somewhere. A page that escalates costs 20 s; a
    // page named wrongly costs a journey. The reader and its fixture stay (perception/filter-dialog.ts)
    // until a second live drawing anchors it with content evidence, not just the background.
    { perceiver: chest, floor },
    { perceiver: map, floor },
    { perceiver: new ChestPromptPerceiver(), floor },
    // The item-claim screen comes before the opening: the result banner also clears the opening's
    // gates — live 2026-11-01 it was named `chest-opening` 0.60 and the loop waited on it — while the
    // loot recogniser's caption + AUTO test separates the two.
    { perceiver: new LootPerceiver(), floor },
    // The inn's rest scene (2026-11-07): a defocused inn with the rest caption and the yellow continue
    // mark. It must be named before the chest-opening perceiver, whose gates it used to pass (blurred
    // inn = no HUD text, warm interior = the chest's warm mass), stalling the cycle's rest.
    { perceiver: new InnRestPerceiver(), floor },
    // The inn's **dialogs** — the service menu, the room list, the confirmation — named for the same
    // measured reason as the rest scene above (2026-11-14 18:17: with the inn page flipping between
    // `inn` and `chest-opening` 0.60, the pacer never saw two stable frames, the inn branch never
    // tapped, and the cycle's rest froze for 6.5 min). A bright dialog page passes the opening's gates
    // (no HUD text, warm interior); the row library at 0.75 does not match the lid. Order is the
    // priority mechanism this chain already uses for exactly this class of conflict.
    { perceiver: new InnPerceiver(), floor },
    // The opening is named after the prompt: both draw no HUD, and only the prompt's own recogniser
    // can tell the 打开 menu from the lid lifting.
    { perceiver: new ChestOpeningPerceiver(), floor },
    // The main character's death is the game's greyscale scene (2026-11-05): named before anything
    // that keys on the dungeon's own HUD, so a death is never an unnamed frame again.
    { perceiver: new MainCharacterDeathPerceiver(), floor },
    // The 一键恢复 dialog is drawn **over** the character page, and the page's X 关闭 tile stays
    // visible below the panel: the dialog must be asked first, or every dialog frame is named the page
    // (measured 2026-11-09 — the dialog read `unknown 0.20` while the page reader matched the tile
    // beneath it).
    { perceiver: new QuickHealPerceiver(), floor },
    // The character page is a full-screen menu: its X 关闭 tile is the evidence, and it must be named
    // before the HUD can mistake the scene under it for the 3-D view (2026-11-03).
    { perceiver: new CharacterPagePerceiver(), floor },
    // The game's one-off message box and story narration (2026-11-06, 2026-11-14): named before the
    // HarkenPagePerceiver, whose OCR is a process per frame. A message frame matches nothing above
    // this line, so the OCR used to spend ~9.5 s on every one of them (live 2026-11-14 02:04: a story
    // scene advanced one line per 9.5 s). The harken's own pages carry a bright caption band but no
    // continue mark (0.0000 on both recorded frames), so the message rule cannot claim them.
    { perceiver: new MessagePerceiver(), floor },
    // The harken's pages by their **words** (operator rule 2026-11-11): the two views' strips do not
    // read live, and the OCR does. Asked before the strip reader so the words win; it only spends a
    // process on a frame no cheap screen already stands on.
    { perceiver: new HarkenPagePerceiver(), floor },
    { perceiver: new HarkenMenuPerceiver(), floor },
    // (The inn dialog now sits before the chest-opening reader, beside the rest scene.)
    // The knowledge base's other pages (2026-11-06): a page whose title the reader knows, named before
    // the HUD so the loop closes it instead of steering the scene behind it. Its own perceiver answers
    // with the catalog's exit, so the World's branch for it is one tap.
    { perceiver: new UiMenuPerceiver(), floor },
    { perceiver: new CombatPerceiver(), floor },
    { perceiver: new HudPerceiver(), floor },
    // The HUD refuses both of these at 0.2; they run last so a dungeon frame never pays for them.
    { perceiver: new WorldMapPerceiver(), floor },
    { perceiver: new TownPerceiver(), floor },
    // The DLL-style list between the world map and the dungeon; named last because only its own
    // row recogniser speaks and a normal frame must not pay for it.
    { perceiver: new DungeonSelectPerceiver(), floor },
    // Last, because the screens it could be confused with are named by recognisers above it: the
    // party member's revive QTE is the battle's modal ring (2026-11-05), and a frame a chest, the
    // list or the dungeon already named must win before this one is asked.
    { perceiver: new ReviveQtePerceiver(), floor },
    // The party wipe (再起之火, 2026-12-01) last of all: a full-screen red field with two label rows,
    // and every screen above it must have had its turn before this one is asked.
    { perceiver: new PartyWipePerceiver(), floor },
  ];
}

/**
 * Compose the app's chain: the same order for the app, the CLI and the triage script, differing only
 * in what the caller can supply (a site, an OCR tier, a trust book).
 */
export function createScreenReaders(options: ScreenReadersOptions = {}): ScreenReaders {
  const map = new MapPerceiver(options.readoutOcr, options.site, options.mapAnchor ?? 'chevron');
  const chest = new ChestPerceiver(options.opener);
  const floor = options.floor ?? ACTING_CONFIDENCE_FLOOR;
  const recognisers = screenRecognisers({ map, chest }, floor);
  const composite = new CompositePerceiver([...recognisers], {
    floorFactor: options.floorFactor ?? (() => 1),
  });
  return { composite, map, chest, recognisers };
}
