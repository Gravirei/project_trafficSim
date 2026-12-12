import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app';
import pool from '../src/config/db';
import { env } from '../src/config/env';
import { simServer } from '../src/engine/simServer';
import { SimulatedController } from '../src/engine/simulatedController';
import { TIMING_LIMITS } from '../src/engine/sim/constants';
import { commandSchema } from '../src/lib/simCommand';
import { durationPatchSchema } from '../src/routes/junctions.routes';
import { actionByKind } from '../src/lib/ai/actions/registry';
import { makeState } from './fixtures/junctions';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * The timing limits, on every path that can set a plan.
 *
 * A clearance interval shorter than a driver can react to, or a green long
 * enough to starve the other approaches, must be refused whether it arrives
 * over REST, over the socket, through the desk, or from the AI — and the
 * controller itself is what refuses, so a path that skips a schema is not a
 * way round it.
 */

jest.setTimeout(60_000);

const KEYS = ['thru', 'left', 'yellow', 'allred'] as const;
type Key = (typeof KEYS)[number];

const BOUNDS: Record<Key, { min: number; max: number }> = TIMING_LIMITS;

let adminToken = '';
let junctionId = '';

beforeAll(async () => {
  await acquireDbLock();
  const admin = await pool.query<{ id: number; username: string }>(
    "SELECT id, username FROM users WHERE role = 'ADMIN' LIMIT 1"
  );
  adminToken = jwt.sign(
    { id: admin.rows[0].id, username: admin.rows[0].username, role: 'ADMIN', tv: 0 },
    env.JWT_SECRET,
    { expiresIn: '1h' }
  );
  await simServer.initialize();
  const seeded = await pool.query<{ id: string }>(
    'SELECT id FROM junction_def ORDER BY id LIMIT 1'
  );
  junctionId = seeded.rows[0].id;
});

afterAll(async () => {
  simServer.stop();
  releaseDbLock();
  await pool.end();
});

describe('the limits themselves', () => {
  it('are the ones the brief sets', () => {
    expect(TIMING_LIMITS).toEqual({
      thru: { min: 7, max: 120 },
      left: { min: 5, max: 60 },
      yellow: { min: 3, max: 6 },
      allred: { min: 1, max: 4 },
      range: { min: 5, max: 60 },
    });
  });
});

describe('the controller', () => {
  it('accepts each bound and refuses just outside it', () => {
    for (const key of KEYS) {
      const { min, max } = BOUNDS[key];
      for (const [value, ok] of [
        [min, true],
        [max, true],
        [min - 1, false],
        [max + 1, false],
      ] as const) {
        const adapter = new SimulatedController('cross', makeState('cross'));
        const result = adapter.setTimings({ [key]: value });
        expect([key, value, result.ok]).toEqual([key, value, ok]);
        if (!result.ok) expect(result.reason).toContain(key);
      }
    }
  });

  it('leaves the plan untouched when one value of a patch is out of range', () => {
    const S = makeState('cross');
    const before = { ...S.G };
    const adapter = new SimulatedController('cross', S);
    expect(adapter.setTimings({ thru: 20, yellow: 1 }).ok).toBe(false);
    expect({ thru: S.G.thru, left: S.G.left, yellow: S.G.yellow, allred: S.G.allred }).toEqual({
      thru: before.thru,
      left: before.left,
      yellow: before.yellow,
      allred: before.allred,
    });
  });
});

describe('the simulator command path', () => {
  it('refuses a value outside the limits and keeps the plan', () => {
    const before = simServer.apply(junctionId, { kind: 'setTiming', thru: 20 });
    expect(before.ok).toBe(true);

    for (const key of KEYS) {
      const { min, max } = BOUNDS[key];
      for (const value of [min - 1, max + 1]) {
        const refused = simServer.apply(junctionId, { kind: 'setTiming', [key]: value });
        expect([key, value, refused.ok]).toEqual([key, value, false]);
      }
      const accepted = simServer.apply(junctionId, { kind: 'setTiming', [key]: min });
      expect(accepted.ok).toBe(true);
    }
  });
});

describe('the schemas in front of it', () => {
  it('the socket command schema refuses outside and accepts the bounds', () => {
    for (const key of KEYS) {
      const { min, max } = BOUNDS[key];
      expect(commandSchema.safeParse({ kind: 'setTiming', [key]: min }).success).toBe(true);
      expect(commandSchema.safeParse({ kind: 'setTiming', [key]: max }).success).toBe(true);
      expect(commandSchema.safeParse({ kind: 'setTiming', [key]: min - 1 }).success).toBe(false);
      expect(commandSchema.safeParse({ kind: 'setTiming', [key]: max + 1 }).success).toBe(false);
    }
  });

  it('the REST body schema refuses outside and accepts the bounds', () => {
    for (const key of KEYS) {
      const { min, max } = BOUNDS[key];
      expect(durationPatchSchema.safeParse({ [key]: min }).success).toBe(true);
      expect(durationPatchSchema.safeParse({ [key]: max }).success).toBe(true);
      expect(durationPatchSchema.safeParse({ [key]: min - 1 }).success).toBe(false);
      expect(durationPatchSchema.safeParse({ [key]: max + 1 }).success).toBe(false);
    }
  });

  it('the AI action schema refuses a plan the controller would not take', () => {
    const action = actionByKind('set_timing');
    expect(action).not.toBeNull();
    for (const key of ['thru', 'left'] as const) {
      const { min, max } = BOUNDS[key];
      expect(action!.schema.safeParse({ code: 'T01', [key]: min }).success).toBe(true);
      expect(action!.schema.safeParse({ code: 'T01', [key]: max }).success).toBe(true);
      expect(action!.schema.safeParse({ code: 'T01', [key]: min - 1 }).success).toBe(false);
      expect(action!.schema.safeParse({ code: 'T01', [key]: max + 1 }).success).toBe(false);
    }
  });
});

describe('PUT /api/junctions/:id/durations', () => {
  it('accepts each bound', async () => {
    for (const key of KEYS) {
      const { min, max } = BOUNDS[key];
      for (const value of [min, max]) {
        const res = await request(app)
          .put(`/api/junctions/${junctionId}/durations`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ [key]: value });
        expect([key, value, res.status]).toEqual([key, value, 200]);
      }
    }
  });

  it('refuses just below and just above, and stores nothing', async () => {
    const before = await pool.query<{ thru: number; left_phase: number }>(
      'SELECT thru, left_phase FROM phase_durations WHERE junction_id = $1',
      [junctionId]
    );

    for (const key of KEYS) {
      const { min, max } = BOUNDS[key];
      for (const value of [min - 1, max + 1]) {
        const res = await request(app)
          .put(`/api/junctions/${junctionId}/durations`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ [key]: value });
        expect([key, value, res.status]).toEqual([key, value, 400]);
      }
    }

    const after = await pool.query<{ thru: number; left_phase: number }>(
      'SELECT thru, left_phase FROM phase_durations WHERE junction_id = $1',
      [junctionId]
    );
    expect(after.rows[0]).toEqual(before.rows[0]);
  });
});
