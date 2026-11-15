import { describe, expect, it } from 'vitest';
import type { MapAnchor, MapIcon, Observation, Point, RouteState } from '../src/contracts.ts';
import { nextIntent, routePolicy } from '../src/policy/route.ts';

const AT = 1_000;
const CONFIDENCE = 0.9;

function routeState(observation: Observation, willpower: number[], chestsRemaining: number, unreachable: Point[] = []): RouteState {
  return { observation, mode: 'unknown', willpower, chestsRemaining, unreachable };
}

/** A screen with no payload, at any confidence. */
function screen(
  kind: 'town' | 'worldmap' | 'dungeon' | 'drop-item-claim' | 'loading' | 'unknown',
  confidence = CONFIDENCE,
): Observation {
  return { screen: kind, atMs: AT, confidence };
}

function map(
  player: Point,
  icons: MapIcon[],
  confidence = CONFIDENCE,
  // The chevron's own pixel is the point the route measures a chest from; its cell is the party's,
  // which is not a target (operator rule 2026-11-15). `null` is a frame that offered no anchor.
  anchor: MapAnchor | null = { at: { x: 960, y: 540 }, cell: player, kind: 'chevron' },
): Observation {
  return {
    screen: 'dungeonmap',
    atMs: AT,
    confidence,
    map: {
      floorTitle: '第四区-城内2F深处-',
      titleKey: '000000007f3ffe007f7efe00220ba600',
      player,
      anchor,
      icons,
    },
  };
}

const combat: Observation = { screen: 'combat', atMs: AT, confidence: CONFIDENCE };
const chestOpen: Observation = {
  screen: 'chest-open',
  atMs: AT,
  confidence: CONFIDENCE,
  opener: { members: [] },
};
const chestQte: Observation = {
  screen: 'chest-qte',
  atMs: AT,
  confidence: CONFIDENCE,
  qte: { zones: [], markerX: 0, button: { x: 0, y: 0 }, attempts: null },
};
/** One chest, by its glyph's pixel alone: its cell is null on purpose (operator rule 2026-11-15). */
const chest: MapIcon = { kind: 'chest', at: null, screen: { x: 1_032, y: 540 } };
const WAIT_SLOW = { kind: 'wait', ms: 250 };
const WAIT_SETTLE = { kind: 'wait', ms: 100 };

describe('the FFXI 4F route state machine', () => {
  it('is the contracts §9 FarmPolicy binding, and still exports nextIntent', () => {
    expect(routePolicy.next).toBe(nextIntent);
    expect(routePolicy.next(routeState(combat, [80], 3))).toEqual({ kind: 'fight' });
  });

  it('opens the map from the 3D dungeon view while chests remain', () => {
    expect(nextIntent(routeState(screen('dungeon'), [80], 1))).toEqual({ kind: 'open-map' });
  });

  it('leaves by the exit from the 3D dungeon view when the chest budget is spent', () => {
    expect(nextIntent(routeState(screen('dungeon'), [80], 0))).toEqual({ kind: 'exit' });
  });

  // the pair with the test above and the one below is the point: a screen that shows a HUD acts,
  // a frame that could not be identified waits
  it('waits on an unknown screen instead of opening the map', () => {
    expect(nextIntent(routeState(screen('unknown'), [80], 1))).toEqual(WAIT_SLOW);
  });

  it('waits on any screen below the confidence floor', () => {
    expect(nextIntent(routeState(map({ x: 10, y: 10 }, [chest], 0.49), [80], 1))).toEqual(WAIT_SLOW);
  });

  it('trusts a screen at the confidence floor', () => {
    expect(nextIntent(routeState(map({ x: 10, y: 10 }, [chest], 0.5), [80], 1)))
      .toEqual({ kind: 'move', target: chest.screen });
  });

  it('moves to the chest glyph the open map draws', () => {
    // The target is the glyph's pixel on this frame, not the cell under it.
    expect(nextIntent(routeState(map({ x: 10, y: 10 }, [chest]), [80], 1)))
      .toEqual({ kind: 'move', target: { x: 1_032, y: 540 } });
    expect(chest.screen).not.toEqual({ x: 10, y: 10 });
  });

  it('picks by pixel distance to the chevron, never by the party cell', () => {
    // By cells the first is nearer (one step); by pixels the second is nearer (36 px against 108).
    const cellNear = { kind: 'chest', at: { x: 11, y: 10 }, screen: { x: 852, y: 540 } } as const;
    const pixelNear = { kind: 'chest', at: { x: 10, y: 30 }, screen: { x: 978, y: 522 } } as const;
    expect(nextIntent(routeState(map({ x: 10, y: 10 }, [cellNear, pixelNear]), [80], 2)))
      .toEqual({ kind: 'move', target: pixelNear.screen });
  });

  it('breaks a pixel-distance tie by the lowest x, then the lowest y', () => {
    // Both chests are 72 px of Manhattan distance from the chevron at (960,540); the lower x wins.
    const equalDistance = [
      { kind: 'chest', at: null, screen: { x: 1_032, y: 540 } } as const,
      { kind: 'chest', at: null, screen: { x: 960, y: 612 } } as const,
    ];
    expect(nextIntent(routeState(map({ x: 10, y: 10 }, equalDistance), [80], 2)))
      .toEqual({ kind: 'move', target: { x: 960, y: 612 } });
    // Both 144 px away and at the same x; the lower y wins.
    const equalX = [
      { kind: 'chest', at: null, screen: { x: 888, y: 612 } } as const,
      { kind: 'chest', at: null, screen: { x: 888, y: 468 } } as const,
    ];
    expect(nextIntent(routeState(map({ x: 10, y: 10 }, equalX), [80], 2)))
      .toEqual({ kind: 'move', target: { x: 888, y: 468 } });
  });

  it('acts without an anchor: no cell is published and the chests are still pixels', () => {
    // The stall frame's shape (2026-11-15): anchor null, every icon's cell null. There is no near,
    // so the first in the stable order — lowest y, then x — is the target.
    const icons: MapIcon[] = [
      { kind: 'chest', at: null, screen: { x: 888, y: 612 } },
      { kind: 'chest', at: null, screen: { x: 780, y: 468 } },
    ];
    expect(nextIntent(routeState(map({ x: 10, y: 10 }, icons, CONFIDENCE, null), [80], 2)))
      .toEqual({ kind: 'move', target: { x: 780, y: 468 } });
  });

  it('leaves by the exit when the chest budget is spent, even if icons remain', () => {
    expect(nextIntent(routeState(map({ x: 10, y: 10 }, [chest]), [80], 0)))
      .toEqual({ kind: 'exit' });
  });

  it('leaves by the exit when the map shows no chest although one is budgeted', () => {
    expect(nextIntent(routeState(map({ x: 10, y: 10 }, []), [80], 1)))
      .toEqual({ kind: 'exit' });
  });

  // --- a chest the party cannot walk to (operator rule, 2026-11-02) -----------------------

  it('never aims at a chest the farm found unreachable', () => {
    const near = { kind: 'chest', at: null, screen: { x: 996, y: 504 } } as const;
    const far = { kind: 'chest', at: null, screen: { x: 840, y: 612 } } as const;
    // The nearer one is on the skip list, so the walk is aimed at the other, by its pixel.
    expect(nextIntent(routeState(map({ x: 10, y: 10 }, [far, near]), [80], 2, [near.screen])))
      .toEqual({ kind: 'move', target: far.screen });
  });

  it('leaves by the exit once every chest the map shows is unreachable', () => {
    const a = { kind: 'chest', at: null, screen: { x: 996, y: 504 } } as const;
    const b = { kind: 'chest', at: null, screen: { x: 840, y: 612 } } as const;
    expect(nextIntent(routeState(map({ x: 10, y: 10 }, [a, b]), [80], 2, [a.screen, b.screen])))
      .toEqual({ kind: 'exit' });
  });

  it('skips a chest whose glyph is within 24 px of a skipped pixel', () => {
    // A re-read of the same chest after the canvas moved: 17 px away is that chest, not a new one.
    const failed = { kind: 'chest', at: null, screen: { x: 996, y: 504 } } as const;
    const reRead = { kind: 'chest', at: null, screen: { x: 1_008, y: 516 } } as const;
    const other = { kind: 'chest', at: null, screen: { x: 780, y: 648 } } as const;
    expect(nextIntent(routeState(map({ x: 10, y: 10 }, [reRead, other]), [80], 2, [failed.screen])))
      .toEqual({ kind: 'move', target: other.screen });
  });

  it('keeps the skip list to pixels: one blocked chest does not hide another 36 px away', () => {
    const a = { kind: 'chest', at: null, screen: { x: 996, y: 504 } } as const;
    const b = { kind: 'chest', at: null, screen: { x: 996, y: 540 } } as const;
    expect(nextIntent(routeState(map({ x: 10, y: 10 }, [a, b]), [80], 2, [a.screen])))
      .toEqual({ kind: 'move', target: b.screen });
  });

  it('fights on a combat screen', () => {
    expect(nextIntent(routeState(combat, [80], 3))).toEqual({ kind: 'fight' });
  });

  it('stops when every member has run out of willpower', () => {
    expect(nextIntent(routeState(combat, [0, 0, 0], 3)))
      .toEqual({ kind: 'stop', reason: 'willpower-exhausted' });
  });

  it('does not stop while one member can still open a chest', () => {
    expect(nextIntent(routeState(combat, [0, 42], 3))).toEqual({ kind: 'fight' });
  });

  it('treats an empty willpower list as unknown, not exhausted', () => {
    // deliberate: no members observed is not the same fact as every member at zero
    expect(nextIntent(routeState(combat, [], 3))).toEqual({ kind: 'fight' });
  });

  it('leaves town: this is a dungeon route', () => {
    expect(nextIntent(routeState(screen('town'), [80], 3))).toEqual({ kind: 'exit' });
  });

  it('taps the loot card, which the chest module owns', () => {
    expect(nextIntent(routeState(screen('drop-item-claim'), [80], 3))).toEqual({ kind: 'loot' });
  });

  it('waits on the world map, which the loop owns', () => {
    expect(nextIntent(routeState(screen('worldmap'), [80], 3))).toEqual(WAIT_SLOW);
  });

  it('asks for the opener choice once the panel is readable', () => {
    // The panel is parsed now (Task 12), so this is not a blind click: the World reads the members,
    // chooses one, and clicks that card. With no qualifying member it escalates instead of clicking.
    expect(nextIntent(routeState(chestOpen, [80], 3))).toEqual({ kind: 'open-chest' });
  });

  it('still waits on a panel it did not identify well enough to act on', () => {
    expect(nextIntent(routeState({ ...chestOpen, confidence: 0.4 }, [80], 3))).toEqual(WAIT_SLOW);
  });

  it('waits while a QTE is being timed by the loop', () => {
    expect(nextIntent(routeState(chestQte, [80], 3))).toEqual(WAIT_SETTLE);
  });

  it('waits while the screen is loading', () => {
    expect(nextIntent(routeState(screen('loading'), [80], 3))).toEqual(WAIT_SETTLE);
  });
});
