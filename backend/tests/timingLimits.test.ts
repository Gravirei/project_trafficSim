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

jest.setTimeout(900_000);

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
  // T01 has through and right-turn phases, so both kinds can be tested.
  const seeded = await pool.query<{ id: string }>("SELECT id FROM junction_def WHERE code = 'T01'");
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
    const before = { greens: [...S.G.greens], yellow: S.G.yellow, allred: S.G.allred };
    const adapter = new SimulatedController('cross', S);
    expect(adapter.setTimings({ thru: 20, yellow: 1 }).ok).toBe(false);
    expect({ greens: S.G.greens, yellow: S.G.yellow, allred: S.G.allred }).toEqual(before);
    // Nothing was staged for the next cycle either.
    expect(S.G.pending).toBeNull();
  });
});

describe('the simulator command path', () => {
  it('refuses a value outside the limits and keeps the plan', async () => {
    const live = simServer.plan(junctionId);
    expect(live).not.toBeNull();

    for (const key of KEYS) {
      const { min, max } = BOUNDS[key];
      for (const value of [min - 1, max + 1]) {
        const refused = await simServer.apply(junctionId, { kind: 'setTiming', [key]: value });
        expect([key, value, refused.ok]).toEqual([key, value, false]);
      }
      const accepted = await simServer.apply(junctionId, { kind: 'setTiming', [key]: min });
      expect(accepted.ok).toBe(true);
    }

    // A refused command changes nothing; an accepted one is staged for the
    // next cycle, so the plan in force is still what it was.
    expect(simServer.plan(junctionId)).toEqual(live);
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
    // The action names phases and carries the outer bound; the limit for the
    // kind of phase is the controller's, which the tests above cover.
    const outer = {
      green: { min: TIMING_LIMITS.range.min, max: TIMING_LIMITS.thru.max },
      minGreen: TIMING_LIMITS.range,
      maxGreen: TIMING_LIMITS.range,
    };
    for (const field of ['green', 'minGreen', 'maxGreen'] as const) {
      const range = outer[field];
      expect(
        action!.schema.safeParse({ code: 'T01', phases: [{ idx: 0, [field]: range.min }] }).success
      ).toBe(true);
      expect(
        action!.schema.safeParse({ code: 'T01', phases: [{ idx: 0, [field]: range.max }] }).success
      ).toBe(true);
      expect(
        action!.schema.safeParse({ code: 'T01', phases: [{ idx: 0, [field]: range.min - 1 }] })
          .success
      ).toBe(false);
      expect(
        action!.schema.safeParse({ code: 'T01', phases: [{ idx: 0, [field]: range.max + 1 }] })
          .success
      ).toBe(false);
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
    const before = await pool.query<{ green: string }>(
      'SELECT green FROM phase_timing WHERE junction_id = $1 ORDER BY phase_idx',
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

    const after = await pool.query<{ green: string }>(
      'SELECT green FROM phase_timing WHERE junction_id = $1 ORDER BY phase_idx',
      [junctionId]
    );
    expect(after.rows).toEqual(before.rows);
  });
});
