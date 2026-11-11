/**
 * The op executor: one verified primitive and its settle (spec §9.8, §12.2; plan Task 4).
 *
 * The executor owns exactly one operation's I/O — the actuator call the envelope names, the settle
 * the game is allowed, and the World's two observers: progress (the stall clock, §12.5) and log
 * (the console event line, §12.4). It takes no decision, captures no frame and reads no clock with
 * its own meaning: the session driver decides from the view and hands the one envelope over.
 *
 * The Actuator is the foreground guard (§12.5): every primitive retries the focus itself and answers
 * a typed ActionResult, so a refusal is a value here and is never retried. An abort that lands
 * between the driver's check and this call sends nothing, which is the "stop within one op" bound.
 */
import type { ActionResult, Actuator } from '../../contracts.ts';
import type { NavExpectation, NavOp, NavOpEnvelope } from './contract.ts';

/** The executor's whole world. No capture, no detection, no clock of its own. */
export interface ExecuteEnv {
  readonly actuator: Actuator;
  readonly sleep: (ms: number) => Promise<void>;
  readonly abort?: AbortSignal;
  readonly log?: (line: string) => void;
  readonly progress?: () => void;
}

export class OpExecutor {
  readonly #env: ExecuteEnv;

  constructor(env: ExecuteEnv) {
    this.#env = env;
  }

  /** Run one envelope: the primitive, its refusal if any, then the settle, progress and log line. */
  async execute(envelope: NavOpEnvelope): Promise<ActionResult> {
    if (this.#env.abort?.aborted === true) {
      return { ok: false, reason: 'rejected', detail: 'cancelled' };
    }
    const result = await this.#run(envelope.op);
    if (!result.ok) {
      const detail = result.detail === undefined ? '' : ': ' + result.detail;
      this.#env.log?.('wvd: nav op refused (' + result.reason + detail + ') — ' + opLine(envelope.op));
      return result;
    }
    if (envelope.settleMs > 0) await this.#env.sleep(envelope.settleMs);
    this.#env.progress?.();
    this.#env.log?.('wvd: nav op ' + opLine(envelope.op)
      + ' settle ' + envelope.settleMs + 'ms expect ' + expectLine(envelope.expect));
    return result;
  }

  #run(op: NavOp): Promise<ActionResult> {
    switch (op.kind) {
      case 'wait':
        return this.#env.sleep(op.ms).then((): ActionResult => ({ ok: true }));
      case 'key':
        return this.#env.actuator.holdKey(op.scan, op.holdMs);
      case 'drag':
        return this.#env.actuator.drag(op.from, op.to, op.durationMs);
      case 'tap':
        return this.#env.actuator.tap(op.at);
    }
  }
}

/** One op as the console event line prints it (§12.4's line field). */
function opLine(op: NavOp): string {
  switch (op.kind) {
    case 'wait':
      return 'wait ' + op.ms + 'ms (' + op.reason + ')';
    case 'key':
      return 'key 0x' + op.scan.toString(16) + ' hold ' + op.holdMs + 'ms (' + op.purpose + ')';
    case 'drag':
      return 'drag (' + Math.round(op.from.x) + ',' + Math.round(op.from.y) + ')->('
        + Math.round(op.to.x) + ',' + Math.round(op.to.y) + ') ' + op.durationMs + 'ms (' + op.purpose + ')';
    case 'tap':
      return 'tap (' + Math.round(op.at.x) + ',' + Math.round(op.at.y) + ')';
  }
}

/** The postcondition the op carries, so an offline reader reproduces what the next view must show. */
function expectLine(expect: NavExpectation): string {
  switch (expect.kind) {
    case 'screen':
      return 'screen ' + expect.oneOf.join('|');
    case 'target-found':
      return 'target-found';
    case 'view-changed':
      return 'view-changed >= ' + expect.minPx + 'px';
    case 'level-changed':
      return 'level-changed ' + expect.level;
    case 'none':
      return 'none';
  }
}
