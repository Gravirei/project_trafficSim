import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import app from '../src/app';
import pool from '../src/config/db';
import { env } from '../src/config/env';
import { simServer } from '../src/engine/simServer';
import { InboxModel } from '../src/models/inbox.model';
import { UserModel } from '../src/models/user.model';
import { PhaseTimingModel } from '../src/models/phaseTiming.model';
import { suggestGreens } from '../src/lib/timing/suggest';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * The timing API an operator edits through, and what a maintainer's change
 * tells the administrators.
 */

jest.setTimeout(900_000);

const MAINTAINER = 'timing-api-maintainer';
const MAINTAINER_EMAIL = 'timing-api-maintainer@example.com';

let adminToken = '';
let maintainerToken = '';
let maintainerId = 0;
let junctionId = '';
let junctionCode = '';
let planAtStart: Array<{ idx: number; green: number; minGreen: number; maxGreen: number }> = [];

const tokenFor = (id: number, username: string, role: string): string =>
  jwt.sign({ id, username, role, tv: 0 }, env.JWT_SECRET, { expiresIn: '1h' });

beforeAll(async () => {
  await acquireDbLock();
  await simServer.initialize();

  const admin = await pool.query<{ id: number; username: string }>(
    "SELECT id, username FROM users WHERE role = 'ADMIN' LIMIT 1"
  );
  adminToken = tokenFor(admin.rows[0].id, admin.rows[0].username, 'ADMIN');

  const junction = await pool.query<{ id: string; code: string }>(
    "SELECT id, code FROM junction_def WHERE code = 'T01'"
  );
  junctionId = junction.rows[0].id;
  junctionCode = junction.rows[0].code;

  await pool.query('DELETE FROM users WHERE username = $1', [MAINTAINER]);
  const created = await pool.query<{ id: number }>(
    `INSERT INTO users (username, email, password_hash, role, must_change_password)
     VALUES ($1, $2, $3, 'MAINTAINER', FALSE) RETURNING id`,
    [MAINTAINER, MAINTAINER_EMAIL, await bcrypt.hash('irrelevant', 10)]
  );
  maintainerId = created.rows[0].id;
  await pool.query(
    `INSERT INTO maintainer_subsystem (user_id, subsystem_id)
     SELECT $1, subsystem_id FROM junction_subsystem WHERE junction_id = $2`,
    [maintainerId, junctionId]
  );
  await UserModel.setPermissions(maintainerId, ['control', 'mode', 'manual', 'preempt', 'timing']);
  maintainerToken = tokenFor(maintainerId, MAINTAINER, 'MAINTAINER');
  planAtStart = (await PhaseTimingModel.list(junctionId)).map((row) => ({
    idx: row.phase_idx,
    green: row.green,
    minGreen: row.min_green,
    maxGreen: row.max_green,
  }));
});

afterAll(async () => {
  // The suite shares the test database with the others, so everything it
  // wrote has to be gone before it finishes.
  await pool.query("DELETE FROM incident WHERE kind IN ('timing_changed', 'timing_undone')");
  await pool.query('DELETE FROM ai_applied WHERE junction_id = $1', [junctionId]);
  await pool.query('DELETE FROM ai_decision WHERE junction_id = $1', [junctionId]);
  await pool.query('DELETE FROM suggestion WHERE junction_ids @> ARRAY[$1]::text[]', [junctionId]);
  for (const row of planAtStart) {
    await PhaseTimingModel.update(junctionId, row.idx, {
      green: row.green,
      min_green: row.minGreen,
      max_green: row.maxGreen,
      ai_min_green: null,
      ai_max_green: null,
    });
  }
  await pool.query('DELETE FROM users WHERE username = $1', [MAINTAINER]);
  simServer.stop();
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM incident WHERE kind IN ('timing_changed', 'timing_undone')");
});

describe('reading a plan', () => {
  it('names every phase, what it serves, and who last changed it', async () => {
    const res = await request(app)
      .get(`/api/junctions/${junctionId}/timing`)
      .set('Authorization', `Bearer ${maintainerToken}`);

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.phases.length).toBeGreaterThan(0);
    expect(data.phases[0]).toMatchObject({
      idx: 0,
      name: expect.any(String),
      kind: expect.stringMatching(/thru|left/),
      legs: expect.any(Array),
      green: expect.any(Number),
      minGreen: expect.any(Number),
      maxGreen: expect.any(Number),
    });
    expect(data.limits.thru).toEqual({ min: 7, max: 120 });
    expect(data.limits.range).toEqual({ min: 5, max: 60 });
  });
});

describe('changing a plan', () => {
  it('applies a per-phase change through the command path', async () => {
    const before = simServer.plan(junctionId)!;

    const res = await request(app)
      .put(`/api/junctions/${junctionId}/timing`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ phases: [{ idx: 0, green: 22 }], reason: 'Evening peak on the north approach' });

    expect(res.status).toBe(200);
    // The plan in force waits for the next cycle; the saved one is the new plan.
    const saved = await pool.query<{ green: string }>(
      'SELECT green FROM phase_timing WHERE junction_id = $1 AND phase_idx = 0',
      [junctionId]
    );
    expect(Number(saved.rows[0].green)).toBe(22);
    expect(simServer.plan(junctionId)!.greens[0]).toBe(before.greens[0]);

    // Put it back, so the rest of the suite starts from the same plan.
    await request(app)
      .put(`/api/junctions/${junctionId}/timing`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ phases: [{ idx: 0, green: before.greens[0] }] });
  });

  it('refuses a plan that breaks a limit', async () => {
    const res = await request(app)
      .put(`/api/junctions/${junctionId}/timing`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ phases: [{ idx: 0, green: 6 }] });
    expect(res.status).toBe(400);
    expect(res.body.reason).toContain('green');
  });

  it('can also switch the junction to fixed', async () => {
    const res = await request(app)
      .put(`/api/junctions/${junctionId}/timing`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ alsoSetFixed: true });
    expect(res.status).toBe(200);
    expect(simServer.snapshot(junctionId)?.mode).toBe('fixed');

    await request(app)
      .post(`/api/commands/${junctionId}/set-mode`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ mode: 'actuated' });
  });
});

describe('suggesting greens from traffic', () => {
  it('follows Webster and stays inside the limits', () => {
    const phases = [
      { idx: 0, name: 'A', kind: 'thru' as const, flow: 600, lanes: 1 },
      { idx: 1, name: 'B', kind: 'left' as const, flow: 200, lanes: 1 },
    ];
    const { greens, cycle } = suggestGreens(phases, { yellow: 3, allred: 2 });

    expect(cycle).toBeGreaterThanOrEqual(40);
    expect(cycle).toBeLessThanOrEqual(120);
    expect(greens[0]).toBeGreaterThan(greens[1]);
    expect(greens[0]).toBeGreaterThanOrEqual(7);
    expect(greens[1]).toBeGreaterThanOrEqual(5);
  });

  it('answers for a junction with the source it used', async () => {
    const res = await request(app)
      .get(`/api/junctions/${junctionId}/timing/suggest`)
      .set('Authorization', `Bearer ${maintainerToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.greens).toHaveLength(res.body.data.phases.length);
    expect(['controller', 'history']).toContain(res.body.data.source);
    expect(res.body.data.days).toBe(7);
  });
});

describe('testing a draft in the simulator', () => {
  it('runs both plans with the same arrivals and saves the comparison', async () => {
    const res = await request(app)
      .post(`/api/junctions/${junctionId}/timing/test`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ phases: [{ idx: 0, green: 40 }] });

    expect(res.status).toBe(200);
    expect(res.body.data.experimentId).toBeGreaterThan(0);
    expect(typeof res.body.data.currentWait).toBe('number');
    expect(typeof res.body.data.draftWait).toBe('number');
  });
});

describe('a maintainer’s change reaches the administrators', () => {
  it('raises a notice with the diff, the reason and the plan it replaced', async () => {
    const before = simServer.plan(junctionId)!;

    await request(app)
      .put(`/api/junctions/${junctionId}/timing`)
      .set('Authorization', `Bearer ${maintainerToken}`)
      .send({ phases: [{ idx: 0, green: 18 }], reason: 'Queue on the north approach' });

    const notices = await pool.query<{
      kind: string;
      title: string;
      analysis: string;
      steps: { actor?: string; reason?: string; previous?: { phases?: Array<{ green?: number }> } };
    }>("SELECT kind, title, analysis, steps FROM incident WHERE kind = 'timing_changed'");

    expect(notices.rows).toHaveLength(1);
    const notice = notices.rows[0];
    expect(notice.title).toContain(junctionCode);
    expect(notice.analysis).toContain('P1 fixed green');
    expect(notice.analysis).toContain('Queue on the north approach');
    expect(notice.steps.actor).toBeTruthy();
    expect(notice.steps.previous?.phases?.[0]?.green).toBe(before.greens[0]);
  });

  it('says nothing for an administrator’s own change', async () => {
    await request(app)
      .put(`/api/junctions/${junctionId}/timing`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ phases: [{ idx: 0, green: 19 }] });

    const notices = await pool.query("SELECT id FROM incident WHERE kind = 'timing_changed'");
    expect(notices.rows).toHaveLength(0);
  });

  it('can be undone, and the maintainer is told', async () => {
    const before = simServer.plan(junctionId)!;
    await request(app)
      .put(`/api/junctions/${junctionId}/timing`)
      .set('Authorization', `Bearer ${maintainerToken}`)
      .send({ phases: [{ idx: 0, green: 25 }] });

    const undo = await request(app)
      .post(`/api/junctions/${junctionId}/timing/undo`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(undo.status).toBe(200);

    const saved = await pool.query<{ green: string }>(
      'SELECT green FROM phase_timing WHERE junction_id = $1 AND phase_idx = 0',
      [junctionId]
    );
    expect(Number(saved.rows[0].green)).toBe(before.greens[0]);

    const audit = await pool.query<{ after: { reason?: string } }>(
      `SELECT after FROM audit_log WHERE junction_id = $1 AND action = 'command.setTiming'
        ORDER BY id DESC LIMIT 1`,
      [junctionId]
    );
    expect(audit.rows[0].after.reason).toContain('Undid');

    const told = await pool.query("SELECT id FROM incident WHERE kind = 'timing_undone'");
    expect(told.rows).toHaveLength(1);
    const open = await pool.query(
      "SELECT id FROM incident WHERE kind = 'timing_changed' AND status = 'open'"
    );
    expect(open.rows).toHaveLength(0);
  });

  it('has nothing to undo when no maintainer has changed the plan', async () => {
    const res = await request(app)
      .post(`/api/junctions/${junctionId}/timing/undo`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(404);
  });
});

describe('approving a timing suggestion', () => {
  async function timingSuggestion(): Promise<string> {
    const suggestion = await InboxModel.upsertSuggestion({
      key: `test:timing:${Date.now()}`,
      kind: 'timing',
      junctionIds: [junctionId],
      title: 'Widen P1',
      why: ['The phase keeps maxing out'],
      action: { phases: [{ idx: 0, maxGreen: 45 }] },
      safety: { ok: true, text: 'inside the limits' },
      confidence: 0.7,
      risk: 'medium',
      source: 'review',
    });
    return suggestion.id;
  }

  it('lets a maintainer with the timing permission approve one', async () => {
    const id = await timingSuggestion();

    const res = await request(app)
      .post(`/api/inbox/suggestions/${id}/approve`)
      .set('Authorization', `Bearer ${maintainerToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('applied');
  });

  it('refuses one to a maintainer without it', async () => {
    const id = await timingSuggestion();
    await UserModel.setPermissions(maintainerId, ['control', 'mode']);

    const res = await request(app)
      .post(`/api/inbox/suggestions/${id}/approve`)
      .set('Authorization', `Bearer ${maintainerToken}`);

    expect(res.status).toBe(403);
    expect(res.body.error).toContain('Edit timing plans');
    await UserModel.setPermissions(maintainerId, [
      'control',
      'mode',
      'manual',
      'preempt',
      'timing',
    ]);
  });

  it('refuses a suggestion that is not only timing', async () => {
    const suggestion = await InboxModel.upsertSuggestion({
      key: `test:mode:${Date.now()}`,
      kind: 'mode',
      junctionIds: [junctionId],
      title: 'Switch to adaptive',
      why: ['Better than fixed'],
      action: { mode: 'actuated' },
      safety: { ok: true, text: 'mode only' },
      confidence: 0.7,
      risk: 'low',
      source: 'analyser',
    });

    const res = await request(app)
      .post(`/api/inbox/suggestions/${suggestion.id}/approve`)
      .set('Authorization', `Bearer ${maintainerToken}`);

    expect(res.status).toBe(403);
    expect(res.body.error).toContain('administrator');
  });

  it('closes for everyone once it is decided', async () => {
    const id = await timingSuggestion();

    const first = await request(app)
      .post(`/api/inbox/suggestions/${id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(first.status).toBe(200);

    const second = await request(app)
      .post(`/api/inbox/suggestions/${id}/approve`)
      .set('Authorization', `Bearer ${maintainerToken}`);
    expect(second.status).toBe(409);
  });

  it('tells an account without the permission that it cannot approve', async () => {
    const id = await timingSuggestion();
    await UserModel.setPermissions(maintainerId, ['control', 'mode']);

    const res = await request(app)
      .get(`/api/inbox/item/suggestion/${id}`)
      .set('Authorization', `Bearer ${maintainerToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.approve).toEqual({ allowed: false, reason: 'timing' });
    await UserModel.setPermissions(maintainerId, [
      'control',
      'mode',
      'manual',
      'preempt',
      'timing',
    ]);
  });
});
