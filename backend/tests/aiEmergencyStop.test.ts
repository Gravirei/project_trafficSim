import pool from '../src/config/db';
import { AiModel } from '../src/models/ai.model';
import { emergencyStop } from '../src/lib/ai/emergencyStop';
import { simServer } from '../src/engine/simServer';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/** These suites write to the tables the inbox reads, so they take the lock too. */
jest.setTimeout(900_000);

/**
 * The emergency stop against a real database and a real simulation, because
 * the thing that has to work is the putting back.
 */

const JUNCTION = 'osm367872141';

let junctionId = '';
let originalAutonomy = 'off';

beforeAll(async () => {
  await acquireDbLock();
  const rows = await pool.query<{ id: string }>('SELECT id FROM junction_def WHERE id = $1', [
    JUNCTION,
  ]);
  junctionId = rows.rows[0]?.id ?? '';
  if (!junctionId) throw new Error('junction seed missing; run db:test:prepare');

  await simServer.initialize();
  originalAutonomy = (await AiModel.getPublicConfig())?.autonomy ?? 'off';
});

beforeEach(async () => {
  await pool.query('DELETE FROM ai_applied WHERE junction_id = $1', [junctionId]);
  await pool.query('DELETE FROM ai_decision WHERE junction_id = $1', [junctionId]);
});

afterEach(async () => {
  await pool.query('DELETE FROM ai_applied WHERE junction_id = $1', [junctionId]);
  await pool.query('DELETE FROM ai_decision WHERE junction_id = $1', [junctionId]);
  await AiModel.updateConfig({ autonomy: originalAutonomy as 'off' });
});

afterAll(async () => {
  releaseDbLock();
  simServer.stop();
  await pool.end();
});

describe('emergencyStop', () => {
  it('reverts every open parameter and reports how many', async () => {
    const decisionId = await AiModel.recordDecision({
      junctionId,
      inputState: {},
      proposed: { thru: 40 },
      applied: { thru: 20 },
      accepted: true,
      costUsd: 0,
    });
    await AiModel.recordApplied({
      junctionId,
      param: 'thru',
      before: 14,
      after: 20,
      target: 40,
      decisionId,
    });
    await AiModel.recordApplied({
      junctionId,
      param: 'maxGreen',
      before: 60,
      after: 45,
      target: 45,
      decisionId,
    });

    const result = await emergencyStop({ id: 1, role: 'ADMIN' });

    expect(result.reverted).toBe(2);
    expect(result.junctions).toEqual([junctionId]);
    expect(await AiModel.openApplied()).toEqual([]);
    expect((await AiModel.getPublicConfig())?.autonomy).toBe('off');
  });

  it('clears what the AI layer set and leaves the limits people set alone', async () => {
    await simServer.apply(junctionId, { kind: 'setTiming', thru: 30 });
    await simServer.setControllerParam(junctionId, 'aiMin', 8, 0);
    await simServer.setControllerParam(junctionId, 'aiMax', 40, 0);
    await simServer.setControllerParam(junctionId, 'preferredPhase', 1);

    const withAi = simServer.plan(junctionId);
    expect(withAi?.aiMin[0]).toBe(8);
    expect(withAi?.aiMax[0]).toBe(40);
    expect(simServer.preferredPhase(junctionId)).toBe(1);

    await AiModel.recordApplied({ junctionId, param: 'aiMax:0', before: null, after: 40 });
    const result = await emergencyStop({ id: 1, role: 'ADMIN' });

    expect(result.reverted).toBe(1);
    const after = simServer.plan(junctionId);
    // The AI's ranges and its preference are gone; the limits are untouched.
    expect(after?.aiMin).toEqual(withAi!.aiMin.map(() => null));
    expect(after?.aiMax).toEqual(withAi!.aiMax.map(() => null));
    expect(simServer.preferredPhase(junctionId)).toBeNull();
    expect(after?.minGreens).toEqual(withAi!.minGreens);
    expect(after?.maxGreens).toEqual(withAi!.maxGreens);
  });

  it('leaves a junction it has never touched alone', async () => {
    const result = await emergencyStop({ id: 1, role: 'ADMIN' });
    expect(result.reverted).toBe(0);
    expect(result.junctions).toEqual([]);
  });

  it('does not revert the same parameter twice', async () => {
    await AiModel.recordApplied({ junctionId, param: 'left', before: 7, after: 9 });
    const first = await emergencyStop({ id: 1, role: 'ADMIN' });
    const second = await emergencyStop({ id: 1, role: 'ADMIN' });

    expect(first.reverted).toBe(1);
    expect(second.reverted).toBe(0);
  });

  it('writes an audit entry', async () => {
    await AiModel.recordApplied({ junctionId, param: 'thru', before: 14, after: 20 });
    await emergencyStop({ id: 1, role: 'ADMIN' });

    const audit = await pool.query<{ action: string; after: unknown }>(
      "SELECT action, after FROM audit_log WHERE action = 'ai.stop' ORDER BY id DESC LIMIT 1"
    );
    expect(audit.rows[0]?.action).toBe('ai.stop');
    expect(JSON.stringify(audit.rows[0]?.after)).toContain('reverted');
  });
});
