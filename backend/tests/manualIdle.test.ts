import pool from '../src/config/db';
import { simServer } from '../src/engine/simServer';
import { manualIdleWatch } from '../src/engine/manualIdleWatch';
import { SimulatedController } from '../src/engine/simulatedController';
import { step } from '../src/engine/sim/step';
import { alertEngine, type RuleInput } from '../src/engine/alertEngine';
import { MANUAL_IDLE_REVERT_MIN, MANUAL_IDLE_WARN_MIN } from '../src/config/manualIdle';
import { makeState } from './fixtures/junctions';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * A junction left in manual mode.
 *
 * Manual mode turns the starvation watchdog off — the operator holds the
 * phase — so nothing else stops a junction serving one approach for as long as
 * it is forgotten. The server tracks how long it has been idle, warns once,
 * and hands the junction back to adaptive control through the same command
 * path an operator would use.
 */

jest.setTimeout(900_000);

const T0 = new Date('2026-12-12T10:00:00Z').getTime();
const MIN = 60_000;

let junctionId = '';

/** Only the clock is faked: the simulator and the pool keep their own timers. */
const FAKE = {
  doNotFake: [
    'setTimeout',
    'clearTimeout',
    'setInterval',
    'clearInterval',
    'setImmediate',
    'clearImmediate',
    'nextTick',
    'queueMicrotask',
    'performance',
    'hrtime',
  ],
} as const;

const incidents = () =>
  pool.query<{ id: string; status: string; junction_ids: string[] }>(
    "SELECT id, status, junction_ids FROM incident WHERE kind = 'manual_idle'"
  );

const mode = () => simServer.snapshot(junctionId)?.mode ?? null;

beforeAll(async () => {
  await acquireDbLock();
  await simServer.initialize();
  const seeded = await pool.query<{ id: string }>(
    'SELECT id FROM junction_def ORDER BY id LIMIT 1'
  );
  junctionId = seeded.rows[0].id;
});

afterAll(async () => {
  await pool.query("DELETE FROM incident WHERE kind = 'manual_idle'");
  await pool.query("DELETE FROM alerts WHERE rule = 'manual_idle'");
  await pool.query("DELETE FROM audit_log WHERE after->>'via' = 'system: manual timeout'");
  simServer.stop();
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM incident WHERE kind = 'manual_idle'");
  await pool.query("DELETE FROM alerts WHERE rule = 'manual_idle'");
  await pool.query("DELETE FROM audit_log WHERE after->>'via' = 'system: manual timeout'");
  jest.useFakeTimers({ doNotFake: [...FAKE.doNotFake] });
  jest.setSystemTime(T0);
  await simServer.apply(junctionId, { kind: 'setMode', mode: 'actuated' });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('a junction left in manual mode', () => {
  it('says nothing before the warning time', async () => {
    await simServer.apply(junctionId, { kind: 'setMode', mode: 'manual' });
    jest.setSystemTime(T0 + (MANUAL_IDLE_WARN_MIN - 1) * MIN);

    await manualIdleWatch.check();

    expect((await incidents()).rows).toHaveLength(0);
    expect(mode()).toBe('manual');
  });

  it('puts one item in the inbox after the warning time, and leaves the junction alone', async () => {
    await simServer.apply(junctionId, { kind: 'setMode', mode: 'manual' });
    jest.setSystemTime(T0 + (MANUAL_IDLE_WARN_MIN + 1) * MIN);

    await manualIdleWatch.check();

    const open = await incidents();
    expect(open.rows).toHaveLength(1);
    expect(open.rows[0].status).toBe('open');
    expect(open.rows[0].junction_ids).toEqual([junctionId]);
    // A warning is not a change: the operator still holds the junction.
    expect(mode()).toBe('manual');
  });

  it('hands it back to adaptive control after the revert time, and says so in the audit log', async () => {
    await simServer.apply(junctionId, { kind: 'setMode', mode: 'manual' });
    jest.setSystemTime(T0 + (MANUAL_IDLE_WARN_MIN + 1) * MIN);
    await manualIdleWatch.check();
    expect((await incidents()).rows).toHaveLength(1);

    jest.setSystemTime(T0 + (MANUAL_IDLE_REVERT_MIN + 1) * MIN);
    await manualIdleWatch.check();

    expect(mode()).toBe('actuated');
    const audit = await pool.query<{ action: string; after: { via?: string } }>(
      "SELECT action, after FROM audit_log WHERE junction_id = $1 AND after->>'via' = 'system: manual timeout'",
      [junctionId]
    );
    expect(audit.rows.length).toBeGreaterThan(0);
    expect(audit.rows[0].action).toBe('command.setMode');

    // Nothing is left open for a person to trip over.
    const left = await incidents();
    expect(left.rows).toHaveLength(1);
    expect(left.rows[0].status).toBe('closed');
    const alerts = await pool.query<{ state: string }>(
      "SELECT state FROM alerts WHERE junction_id = $1 AND rule = 'manual_idle'",
      [junctionId]
    );
    expect(alerts.rows.every((row) => row.state === 'resolved')).toBe(true);
  });

  it('starts the clock again when an operator commands the junction', async () => {
    await simServer.apply(junctionId, { kind: 'setMode', mode: 'manual' });
    jest.setSystemTime(T0 + (MANUAL_IDLE_WARN_MIN - 1) * MIN);
    await simServer.apply(junctionId, { kind: 'advancePhase' });

    // Four minutes after the command, and well past the manual start.
    jest.setSystemTime(T0 + (MANUAL_IDLE_WARN_MIN + 3) * MIN);
    await manualIdleWatch.check();
    expect((await incidents()).rows).toHaveLength(0);

    // Five minutes after the command: the warning is due again.
    jest.setSystemTime(T0 + (MANUAL_IDLE_WARN_MIN + 4) * MIN);
    await manualIdleWatch.check();
    expect((await incidents()).rows).toHaveLength(1);
  });

  it('stops tracking a junction that leaves manual mode', async () => {
    await simServer.apply(junctionId, { kind: 'setMode', mode: 'manual' });
    jest.setSystemTime(T0 + 2 * MIN);
    await simServer.apply(junctionId, { kind: 'setMode', mode: 'actuated' });
    jest.setSystemTime(T0 + (MANUAL_IDLE_REVERT_MIN + 5) * MIN);

    await manualIdleWatch.check();

    expect(mode()).toBe('actuated');
    expect((await incidents()).rows).toHaveLength(0);
  });
});

describe('the alert the idle time raises', () => {
  const input = (manualIdleMinutes: number | null): RuleInput => ({
    junctionId,
    code: 'T01',
    device: null,
    queues: [0, 0, 0, 0],
    currentMaxWait: 0,
    waitMax: 0,
    served: 0,
    phase: 0,
    interval: 'G',
    mode: 'manual',
    phaseAge: 0,
    aiFallbackAge: null,
    heartbeatAge: 0,
    manualIdleMinutes,
  });

  it('fires at the warning time and not before', async () => {
    expect(await alertEngine.evaluate(input(MANUAL_IDLE_WARN_MIN - 1))).not.toContain(
      'manual_idle'
    );
    expect(await alertEngine.evaluate(input(MANUAL_IDLE_WARN_MIN))).toContain('manual_idle');

    const rows = await pool.query<{ severity: string; state: string }>(
      "SELECT severity, state FROM alerts WHERE junction_id = $1 AND rule = 'manual_idle'",
      [junctionId]
    );
    expect(rows.rows[0]).toMatchObject({ severity: 'warning', state: 'open' });
  });

  it('resolves by itself once the junction is attended again', async () => {
    await alertEngine.evaluate(input(MANUAL_IDLE_WARN_MIN + 1));
    await alertEngine.evaluate(input(1));

    const rows = await pool.query<{ state: string }>(
      "SELECT state FROM alerts WHERE junction_id = $1 AND rule = 'manual_idle'",
      [junctionId]
    );
    expect(rows.rows.every((row) => row.state === 'resolved')).toBe(true);
  });
});

describe('handing a junction back to adaptive control', () => {
  it('clears the green through yellow and all-red before the next phase', () => {
    const S = makeState('cross');
    const adapter = new SimulatedController('cross', S);
    adapter.setMode('manual');

    // The operator holds one phase for twenty seconds.
    for (let t = 0; t < 20; t += 1 / 30) step(S, 1 / 30);
    expect(adapter.getState().interval).toBe('G');
    const held = adapter.getState().phase;

    adapter.setMode('actuated');
    const seen: string[] = [];
    for (let t = 0; t < 180; t += 1 / 30) {
      step(S, 1 / 30);
      const state = adapter.getState();
      if (seen[seen.length - 1] !== state.interval) seen.push(state.interval);
      if (state.interval === 'G' && state.phase !== held) break;
    }

    expect(seen).toContain('Y');
    expect(seen).toContain('R');
    expect(adapter.getState().phase).not.toBe(held);
  });
});
