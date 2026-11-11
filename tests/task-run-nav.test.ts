/**
 * task-run-nav: the task travel's navigator switch (navigation redesign §12.1; final-fix C3).
 *
 * The final review found the escape missing: the runner hard-coded `navigation: 'session'`, so
 * `WVD_NAV=legacy` reached the World's orientation travel but not a task's world-map travel. The
 * test drives the runner's real binding — a task script whose one step is a travel — with
 * `travelTo` mocked at the module seam, and reads the environment the runner built. The default is
 * pinned too: without WVD_NAV the session is still what a task travels with.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ActionResult, Actuator, Frame, Observation, Perceiver, TaskDefinition, TaskScript,
} from '../src/contracts.ts';

const travelToMock = vi.hoisted(() => vi.fn());

vi.mock('../src/actions/worldmap.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/actions/worldmap.ts')>();
  return { ...actual, travelTo: travelToMock };
});

import { createTaskRunner } from '../src/tasks/runner.ts';

const script = (steps: TaskScript['steps']): TaskScript => ({ timeoutMs: 5_000, steps });

const TASK: TaskDefinition = {
  id: 'nav-escape',
  label: 'nav-escape',
  floor: { titleKey: 'k'.repeat(32) },
  entry: script([{ op: 'travel', to: 'city-royal' }]),
};

const FRAME: Frame = {
  atMs: 0,
  width: 1,
  height: 1,
  toRgba: async () => ({ data: new Uint8Array(4), width: 1, height: 1 }),
};

const ACTUATOR: Actuator = {
  tap: async (): Promise<ActionResult> => ({ ok: true }),
  doubleTap: async (): Promise<ActionResult> => ({ ok: true }),
  holdKey: async (): Promise<ActionResult> => ({ ok: true }),
  drag: async (): Promise<ActionResult> => ({ ok: true }),
};

const PERCEIVER: Perceiver = {
  observe: async (frame: Frame): Promise<Observation> => ({ screen: 'dungeon', atMs: frame.atMs, confidence: 1 }),
};

async function travelNavigation(): Promise<string | undefined> {
  travelToMock.mockResolvedValue({ ok: true });
  const runner = createTaskRunner({
    task: TASK,
    source: { capture: async () => FRAME },
    perceiver: PERCEIVER,
    actuator: ACTUATOR,
    log: () => {},
  });
  const result = await runner.enter();
  expect(result).toMatchObject({ ok: true });
  expect(travelToMock).toHaveBeenCalledTimes(1);
  const [to, env] = travelToMock.mock.calls[0] as [string, { navigation?: string }];
  expect(to).toBe('city-royal');
  return env.navigation;
}

beforeEach(() => {
  travelToMock.mockReset();
  delete process.env.WVD_NAV;
});

afterEach(() => {
  delete process.env.WVD_NAV;
});

describe('task-run-nav: WVD_NAV reaches a task travel', () => {
  it('travels with the session by default', async () => {
    expect(await travelNavigation()).toBe('session');
  });

  it('travels the measured legacy path when WVD_NAV=legacy', async () => {
    process.env.WVD_NAV = 'legacy';
    expect(await travelNavigation()).toBe('legacy');
  });

  it('travels the senses path when WVD_NAV=senses, as the World binding does', async () => {
    process.env.WVD_NAV = 'senses';
    expect(await travelNavigation()).toBe('senses');
  });
});
