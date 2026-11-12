/**
 * travel-adapter: the opt-in session dispatcher in travelTo (spec §11-§12.2; plan Task 5).
 *
 * The transitional ruling for this branch (controller, 2026-11-12) is that the session path is
 * opt-in through `WorldMapEnv.navigation === 'session'`: the task runner and the main travel
 * binding set it, older callers keep the measured legacy path. These tests pin the dispatcher's
 * order and the §11 mapping. `runTravel` is mocked at the module seam — it has its own suite in
 * nav-session.test.ts and a real session here would need the game — so the assertions are about
 * what the dispatcher decided, and about the environment it handed over.
 */
import { readFile } from 'node:fs/promises';
import jpeg from 'jpeg-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ActionResult, Actuator, Frame, Observation, Point, RgbaImage,
} from '../src/contracts.ts';
import type { NavOutcome } from '../src/navigation/worldmap/contract.ts';
import { travelTo, type WorldMapEnv } from '../src/actions/worldmap.ts';
import { runTravel } from '../src/navigation/worldmap/session.ts';

const runTravelMock = vi.hoisted(() => vi.fn());

vi.mock('../src/navigation/worldmap/session.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/navigation/worldmap/session.ts')>();
  return { ...actual, runTravel: runTravelMock };
});

/** The Dungeon Select screen's measured frame: the 第三区 row is drawn on it. */
async function dungeonSelectFrame(): Promise<Frame> {
  const bytes = await readFile(new URL('../testdata/screens/2026-10-24-ffxi/dungeon-select.jpg', import.meta.url));
  const decoded = jpeg.decode(bytes, { useTArray: true });
  const image: RgbaImage = { data: decoded.data, width: decoded.width, height: decoded.height };
  return { atMs: 0, width: decoded.width, height: decoded.height, toRgba: async () => image };
}

const BLANK: RgbaImage = { width: 4, height: 4, data: new Uint8Array(16) };

type FakeScreen = 'worldmap' | 'town' | 'dungeon-select' | 'dungeon' | 'unknown';

/**
 * The fake World: one screen, one frame, and an actuator that records. A tap optionally opens the
 * map (the Dungeon Select row's measured control), so the EntryFlow runs without image matching.
 */
class FakeWorld {
  screen: FakeScreen;
  readonly taps: Point[] = [];
  readonly keys: number[] = [];
  readonly drags: number[] = [];
  readonly logs: string[] = [];
  captures = 0;
  clock = 0;
  tapResult: ActionResult = { ok: true };
  /** The screen the next tap leaves the game on; null keeps the current one. */
  openOnTap: FakeScreen | null = null;
  readonly frame: Frame;

  constructor(options: {
    screen: FakeScreen;
    frame?: Frame;
    navigation?: 'legacy' | 'senses' | 'session';
    purpose?: 'entry' | 'leave' | 'orient';
  }) {
    this.screen = options.screen;
    this.frame = options.frame ?? { atMs: 0, width: 1920, height: 1080, toRgba: async () => BLANK };
    this.navigation = options.navigation;
    this.purpose = options.purpose;
    this.actuator = {
      tap: async (at) => {
        this.taps.push(at);
        if (!this.tapResult.ok) return this.tapResult;
        if (this.openOnTap !== null) this.screen = this.openOnTap;
        return { ok: true };
      },
      doubleTap: async () => ({ ok: true }),
      holdKey: async (scan) => { this.keys.push(scan); return { ok: true }; },
      drag: async () => { this.drags.push(1); return { ok: true }; },
    };
  }

  readonly navigation?: 'legacy' | 'senses' | 'session';
  readonly purpose?: 'entry' | 'leave' | 'orient';
  readonly actuator: Actuator;

  capture = async (): Promise<Frame> => {
    this.captures += 1;
    return { ...this.frame, atMs: this.clock };
  };

  observe = async (frame: Frame): Promise<Observation> => {
    if (this.screen === 'unknown') return { screen: 'unknown', atMs: frame.atMs, confidence: 1 };
    return { screen: this.screen, atMs: frame.atMs, confidence: 1 };
  };

  sleep = async (ms: number): Promise<void> => { this.clock += ms; };
  now = (): number => this.clock;
  log = (line: string): void => { this.logs.push(line); };
}

function asEnv(world: FakeWorld): WorldMapEnv & FakeWorld {
  return world;
}

beforeEach(() => {
  vi.mocked(runTravel).mockReset();
  vi.mocked(runTravel).mockResolvedValue({ ok: true, entered: 'town', ops: 4, ms: 900 });
});

describe('travel-adapter: dispatch order', () => {
  it('keeps the old path when the caller does not opt in', async () => {
    const world = new FakeWorld({ screen: 'dungeon' });
    const result = await travelTo('city-royal', asEnv(world));

    expect(result).toEqual({ ok: true });
    expect(runTravel).not.toHaveBeenCalled();
  });

  it('sends a Dungeon Select row to selectDungeon and never opens the map', async () => {
    const world = new FakeWorld({ screen: 'unknown', frame: await dungeonSelectFrame(), navigation: 'session' });
    const result = await travelTo('ffxi-zone3', asEnv(world));

    expect(result.ok).toBe(true);
    expect(runTravel).not.toHaveBeenCalled();
    expect(world.keys).toEqual([]);
    // One tap: the measured 第三区 row on the select list, never the world-map control.
    expect(world.taps).toHaveLength(1);
    expect(world.taps[0]!.y).toBeGreaterThan(515);
    expect(world.taps[0]!.y).toBeLessThan(555);
  });

  it('opens the world map and then hands the session the catalogue target', async () => {
    const world = new FakeWorld({ screen: 'dungeon-select', navigation: 'session', purpose: 'orient' });
    world.openOnTap = 'worldmap';
    const result = await travelTo('city-royal', asEnv(world));

    expect(result).toEqual({ ok: true, entered: 'town' });
    // The EntryFlow's one measured control: the Dungeon Select row that opens the map.
    expect(world.taps).toEqual([{ x: 1_100, y: 666 }]);
    expect(world.keys).toEqual([]);
    // The map was held stable after opening before the session's first zoom press.
    expect(world.clock).toBeGreaterThanOrEqual(500);
    expect(world.captures).toBeGreaterThan(1);
    expect(runTravel).toHaveBeenCalledTimes(1);
    const [target, env, purpose] = vi.mocked(runTravel).mock.calls[0]!;
    expect(target.id).toBe('city-royal');
    expect(purpose).toBe('orient');
    // One navigation-env builder: the World's own collaborators, by identity, plus the clock.
    expect(env.actuator).toBe(world.actuator);
    expect(env.capture).toBe(world.capture);
    expect(env.observe).toBe(world.observe);
    expect(env.sleep).toBe(world.sleep);
    expect(env.now).toBe(world.now);
    expect(env.log).toBe(world.log);
  });

  it('defaults the purpose to entry', async () => {
    const world = new FakeWorld({ screen: 'worldmap', navigation: 'session' });
    await travelTo('city-royal', asEnv(world));

    const [, , purpose] = vi.mocked(runTravel).mock.calls[0]!;
    expect(purpose).toBe('entry');
  });

  it('observes the screen, then refuses a world-map id the hand-authority catalogue does not know', async () => {
    const world = new FakeWorld({ screen: 'worldmap', navigation: 'session' });
    const result = await travelTo('city-port', asEnv(world));

    expect(result).toEqual({ ok: false, reason: 'unknown-location', detail: 'city-port' });
    expect(world.captures).toBe(1);
    expect(runTravel).not.toHaveBeenCalled();
  });

  it('refuses a control id and an unknown id without observing or travelling', async () => {
    const control = new FakeWorld({ screen: 'worldmap', navigation: 'session' });
    expect(await travelTo('open-world-map', asEnv(control)))
      .toEqual({ ok: false, reason: 'unknown-location', detail: 'open-world-map' });

    const unknown = new FakeWorld({ screen: 'worldmap', navigation: 'session' });
    expect(await travelTo('not-a-place', asEnv(unknown)))
      .toEqual({ ok: false, reason: 'unknown-location', detail: 'not-a-place' });

    expect(control.captures + unknown.captures).toBe(0);
    expect(runTravel).not.toHaveBeenCalled();
  });

  it('accepts an entry-purpose dungeon target that is already past the world-map entry, before the catalogue lookup', async () => {
    // The screen rule answers before the catalogue lookup; ffxi-gcn is now a hand-authority entry.
    const world = new FakeWorld({ screen: 'dungeon', navigation: 'session', purpose: 'entry' });
    const result = await travelTo('ffxi-gcn', asEnv(world));

    expect(result).toEqual({ ok: true, alreadyPastEntry: true });
    expect(runTravel).not.toHaveBeenCalled();
    expect(world.taps).toEqual([]);
  });

  it('fails an entry-purpose town target on a dungeon screen as an unexpected arrival', async () => {
    const world = new FakeWorld({ screen: 'dungeon', navigation: 'session', purpose: 'entry' });
    const result = await travelTo('city-royal', asEnv(world));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('unexpected-arrival');
      expect(result.detail).toContain('dungeon');
    }
    expect(runTravel).not.toHaveBeenCalled();
    expect(world.taps).toEqual([]);
  });

  it('fails a town target on a dungeon screen as an unexpected arrival for a leave or orient purpose', async () => {
    const world = new FakeWorld({ screen: 'dungeon', navigation: 'session', purpose: 'orient' });
    const result = await travelTo('city-royal', asEnv(world));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('unexpected-arrival');
      expect(result.detail).toContain('dungeon');
    }
    expect(runTravel).not.toHaveBeenCalled();
    expect(world.taps).toEqual([]);
  });

  it('maps a failed world-map entry to world-map-control-not-found', async () => {
    // The town opens through its own controls; this frame draws neither, so the EntryFlow refuses
    // before any session exists.
    const world = new FakeWorld({ screen: 'town', navigation: 'session' });
    const result = await travelTo('city-royal', asEnv(world));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('world-map-control-not-found');
    expect(runTravel).not.toHaveBeenCalled();
  });

  it('keeps an actuator failure from the EntryFlow instead of flattening it to a missing control', async () => {
    const world = new FakeWorld({ screen: 'dungeon-select', navigation: 'session' });
    world.tapResult = { ok: false, reason: 'timeout', detail: 'foreground' };
    const result = await travelTo('city-royal', asEnv(world));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('timeout');
      expect(result.detail).toBe('foreground');
    }
    expect(runTravel).not.toHaveBeenCalled();
  });
});

describe('travel-adapter: the §11 mapping', () => {
  const cases: ReadonlyArray<{
    name: string;
    outcome: NavOutcome;
    reason: string;
    detail?: string | RegExp;
  }> = [
    { name: 'world-map-not-open', outcome: { ok: false, reason: 'world-map-not-open', state: 'ensure-map', ops: 1, ms: 10 }, reason: 'world-map-control-not-found' },
    { name: 'not-found', outcome: { ok: false, reason: 'not-found', state: 'seek', ops: 3, ms: 20 }, reason: 'location-not-found' },
    { name: 'target-not-confirmed', outcome: { ok: false, reason: 'target-not-confirmed', state: 'confirm', ops: 2, ms: 30 }, reason: 'target-not-confirmed' },
    { name: 'input-ignored', outcome: { ok: false, reason: 'input-ignored', state: 'set-level', ops: 2, ms: 40 }, reason: 'input-ignored' },
    { name: 'unexpected-arrival', outcome: { ok: false, reason: 'unexpected-arrival', state: 'left', ops: 3, ms: 50 }, reason: 'unexpected-arrival' },
    { name: 'unsupported-resolution', outcome: { ok: false, reason: 'unsupported-resolution', state: 'ensure-map', ops: 0, ms: 0 }, reason: 'unsupported-resolution' },
    { name: 'cancelled', outcome: { ok: false, reason: 'cancelled', state: 'pan', ops: 1, ms: 60 }, reason: 'cancelled' },
    { name: 'the actuator ActionFailure', outcome: { ok: false, reason: 'input-refused', state: 'tap', ops: 2, ms: 70, detail: 'timeout' }, reason: 'timeout' },
    { name: 'the actuator failure with its text', outcome: { ok: false, reason: 'input-refused', state: 'tap', ops: 2, ms: 70, detail: 'rejected: not-foreground' }, reason: 'rejected', detail: 'not-foreground' },
  ];

  for (const item of cases) {
    it('maps ' + item.name, async () => {
      vi.mocked(runTravel).mockResolvedValue(item.outcome);
      const world = new FakeWorld({ screen: 'worldmap', navigation: 'session' });
      const result = await travelTo('city-royal', asEnv(world));

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.reason).toBe(item.reason);
      if (typeof item.detail === 'string') expect(result.detail).toBe(item.detail);
      if (item.detail instanceof RegExp) expect(result.detail).toMatch(item.detail);
    });
  }

  it('maps a budget failure to location-not-found carrying the phase', async () => {
    vi.mocked(runTravel).mockResolvedValue({
      ok: false, reason: 'budget', state: 'set-level', ops: 4, ms: 90_500, detail: 'global budget 90000 ms exceeded',
    });
    const world = new FakeWorld({ screen: 'worldmap', navigation: 'session' });
    const result = await travelTo('city-royal', asEnv(world));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('location-not-found');
      expect(result.detail).toContain('set-level');
      expect(result.detail).toContain('global budget');
    }
  });
});
