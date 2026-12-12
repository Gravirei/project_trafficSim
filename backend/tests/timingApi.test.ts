import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import app from '../src/app';
import pool from '../src/config/db';
import { env } from '../src/config/env';
import { simServer } from '../src/engine/simServer';
import { InboxModel } from '../src/models/inbox.model';
import { AiModel } from '../src/models/ai.model';
import { UserModel } from '../src/models/user.model';
import { PhaseTimingModel } from '../src/models/phaseTiming.model';
import { suggestGreens } from '../src/lib/timing/suggest';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';
import type { ActionPolicy } from '../src/lib/ai/agentConfig';
import type { AgentConfig } from '../src/models/ai.model';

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
let configAtStart: AgentConfig | null = null;

/** Approving a suggestion applies an AI action, so those have to be allowed. */
const ALL_SUGGEST: ActionPolicy = {
  timing: 'suggest',
  prefer: 'suggest',
  wo: 'suggest',
  mode: 'suggest',
  wave: 'suggest',
  rule: 'suggest',
};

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
  configAtStart = await AiModel.getPublicConfig();
  await AiModel.updateConfig({ autonomy: 'suggest', actionPolicy: ALL_SUGGEST });

  planAtStart = (await PhaseTimingModel.list(junctionId)).map((row) => ({
    idx: row.phase_idx,
    green: row.green,
    minGreen: row.min_green,
    maxGreen: row.max_green,
  }));
});

afterAll(async () => {
  if (configAtStart) {
    await AiModel.updateConfig({
      autonomy: configAtStart.autonomy,
      actionPolicy: configAtStart.actionPolicy,
    });
  }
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
      { idx: 0, name: 'A', kind: 'thru' as const, flow: 600, lanes: 1, moves: [] },
      { idx: 1, name: 'B', kind: 'left' as const, flow: 200, lanes: 1, moves: [] },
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

describe('what the desk shows', () => {
  // Built when each test runs: the junction id is only known after beforeAll.
  const TIMING = () => `/api/junctions/${junctionId}/timing`;

  it('tells an administrator about a maintainer’s change, and nobody else', async () => {
    const before = simServer.plan(junctionId)!;
    await request(app)
      .put(TIMING())
      .set('Authorization', `Bearer ${maintainerToken}`)
      .send({ phases: [{ idx: 0, green: 21 }], reason: 'Queue on the north approach' });

    const admin = await request(app).get(TIMING()).set('Authorization', `Bearer ${adminToken}`);
    expect(admin.body.data.canEdit).toBe(true);
    expect(admin.body.data.notice).toMatchObject({
      actor: MAINTAINER,
      reason: 'Queue on the north approach',
    });
    expect(admin.body.data.notice.previous.phases[0]).toMatchObject({
      idx: 0,
      green: before.greens[0],
    });
    expect(admin.body.data.notice.id).toBeTruthy();

    const maintainer = await request(app)
      .get(TIMING())
      .set('Authorization', `Bearer ${maintainerToken}`);
    expect(maintainer.body.data.notice).toBeNull();
    expect(maintainer.body.data.canEdit).toBe(true);
  });

  it('says the plan is read only for an account without the permission', async () => {
    await UserModel.setPermissions(maintainerId, ['control', 'mode']);
    const res = await request(app).get(TIMING()).set('Authorization', `Bearer ${maintainerToken}`);

    expect(res.body.data.canEdit).toBe(false);
    expect(res.body.data.widenRequest).toBeNull();
    await UserModel.setPermissions(maintainerId, [
      'control',
      'mode',
      'manual',
      'preempt',
      'timing',
    ]);
  });

  it('shows the AI’s request to widen a limit to whoever may edit', async () => {
    const suggestion = await InboxModel.upsertSuggestion({
      key: `widen:${junctionId}:0`,
      kind: 'timing',
      junctionIds: [junctionId],
      title: 'Widen P1’s longest-green limit 35 → 45 s',
      why: ['The phase keeps maxing out'],
      action: { phases: [{ idx: 0, maxGreen: 45 }] },
      safety: { ok: true, text: 'inside the limits' },
      confidence: 0.7,
      risk: 'medium',
      source: 'review',
    });

    const admin = await request(app).get(TIMING()).set('Authorization', `Bearer ${adminToken}`);
    expect(admin.body.data.widenRequest).toMatchObject({ id: suggestion.id, idx: 0, to: 45 });
    expect(admin.body.data.widenRequest.why).toEqual(['The phase keeps maxing out']);

    const maintainer = await request(app)
      .get(TIMING())
      .set('Authorization', `Bearer ${maintainerToken}`);
    expect(maintainer.body.data.widenRequest.id).toBe(suggestion.id);

    await InboxModel.decideSuggestion(suggestion.id, 'rejected', maintainerId, 'test cleanup');
  });

  it('lets a maintainer with the permission widen the limit, and tells the administrators', async () => {
    await request(app)
      .put(TIMING())
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ phases: [{ idx: 1, maxGreen: 35 }] });
    const suggestion = await InboxModel.upsertSuggestion({
      key: `widen:${junctionId}:1`,
      kind: 'timing',
      junctionIds: [junctionId],
      title: 'Widen P2’s longest-green limit 35 → 45 s',
      why: ['The phase keeps maxing out'],
      action: { phases: [{ idx: 1, maxGreen: 45 }] },
      safety: { ok: true, text: 'inside the limits' },
      confidence: 0.7,
      risk: 'medium',
      source: 'review',
    });

    const approve = await request(app)
      .post(`/api/inbox/suggestions/${suggestion.id}/approve`)
      .set('Authorization', `Bearer ${maintainerToken}`);
    expect(approve.status).toBe(200);

    const saved = await pool.query<{ max_green: string }>(
      'SELECT max_green FROM phase_timing WHERE junction_id = $1 AND phase_idx = 1',
      [junctionId]
    );
    expect(Number(saved.rows[0].max_green)).toBe(45);

    // The notice says which request it approved, and the request is off the desk.
    const notice = await pool.query<{ steps: { via?: string; actor?: string } }>(
      "SELECT steps FROM incident WHERE kind = 'timing_changed' ORDER BY opened_at DESC LIMIT 1"
    );
    expect(notice.rows[0].steps.actor).toBe(MAINTAINER);
    expect(notice.rows[0].steps.via).toBe(`suggestion:${suggestion.id}`);

    const after = await request(app).get(TIMING()).set('Authorization', `Bearer ${adminToken}`);
    expect(after.body.data.widenRequest).toBeNull();
  });

  it('lets the same maintainer keep the limit, and closes the request for everyone', async () => {
    const suggestion = await InboxModel.upsertSuggestion({
      key: `widen:${junctionId}:2`,
      kind: 'timing',
      junctionIds: [junctionId],
      title: 'Widen P3’s longest-green limit 35 → 45 s',
      why: ['The phase keeps maxing out'],
      action: { phases: [{ idx: 2, maxGreen: 45 }] },
      safety: { ok: true, text: 'inside the limits' },
      confidence: 0.7,
      risk: 'medium',
      source: 'review',
    });

    const keep = await request(app)
      .post(`/api/inbox/suggestions/${suggestion.id}/reject`)
      .set('Authorization', `Bearer ${maintainerToken}`)
      .send({ reason: 'Kept the limit where it is' });
    expect(keep.status).toBe(200);
    expect(keep.body.data.status).toBe('rejected');

    const late = await request(app)
      .post(`/api/inbox/suggestions/${suggestion.id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(late.status).toBe(409);
  });

  it('refuses a decline to a maintainer without the permission', async () => {
    const suggestion = await InboxModel.upsertSuggestion({
      key: `widen:${junctionId}:3`,
      kind: 'timing',
      junctionIds: [junctionId],
      title: 'Widen P4’s longest-green limit 35 → 45 s',
      why: ['The phase keeps maxing out'],
      action: { phases: [{ idx: 3, maxGreen: 45 }] },
      safety: { ok: true, text: 'inside the limits' },
      confidence: 0.7,
      risk: 'medium',
      source: 'review',
    });
    await UserModel.setPermissions(maintainerId, ['control', 'mode']);

    const res = await request(app)
      .post(`/api/inbox/suggestions/${suggestion.id}/reject`)
      .set('Authorization', `Bearer ${maintainerToken}`)
      .send({ reason: 'Kept the limit where it is' });

    expect(res.status).toBe(403);
    expect(res.body.error).toContain('Edit timing plans');
    await UserModel.setPermissions(maintainerId, [
      'control',
      'mode',
      'manual',
      'preempt',
      'timing',
    ]);
    await InboxModel.decideSuggestion(suggestion.id, 'rejected', maintainerId, 'test cleanup');
  });
});

describe('the history of the plan', () => {
  const HISTORY = () => `/api/junctions/${junctionId}/timing/history`;

  it('shows who changed what, why, and the plan it replaced', async () => {
    const before = simServer.plan(junctionId)!;
    await request(app)
      .put(`/api/junctions/${junctionId}/timing`)
      .set('Authorization', `Bearer ${maintainerToken}`)
      .send({ phases: [{ idx: 0, green: 23 }], reason: 'Evening peak' });

    const res = await request(app).get(HISTORY()).set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    const row = res.body.data[0];
    expect(row).toMatchObject({ kind: 'plan', actor: MAINTAINER, reason: 'Evening peak' });
    expect(row.plan.before.phases[0]).toMatchObject({ idx: 0, green: before.greens[0] });
    expect(row.plan.after.phases[0]).toMatchObject({ idx: 0, green: 23 });
  });

  it('records a mode change beside the plan changes', async () => {
    await request(app)
      .post(`/api/commands/${junctionId}/set-mode`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ mode: 'fixed' });

    const res = await request(app).get(HISTORY()).set('Authorization', `Bearer ${adminToken}`);
    expect(res.body.data[0]).toMatchObject({ kind: 'mode', mode: { after: 'fixed' } });

    await request(app)
      .post(`/api/commands/${junctionId}/set-mode`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ mode: 'actuated' });
  });

  it('stays hidden from a maintainer outside the zone', async () => {
    const OUTSIDER = 'timing-api-outsider';
    await pool.query('DELETE FROM users WHERE username = $1', [OUTSIDER]);
    const other = await pool.query<{ id: number }>(
      `INSERT INTO users (username, email, password_hash, role, must_change_password)
       VALUES ($1, 'timing-api-outsider@example.com', $2, 'MAINTAINER', FALSE)
       RETURNING id`,
      [OUTSIDER, await bcrypt.hash('irrelevant', 10)]
    );
    const token = tokenFor(other.rows[0].id, OUTSIDER, 'MAINTAINER');

    const res = await request(app).get(HISTORY()).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);

    await pool.query('DELETE FROM users WHERE id = $1', [other.rows[0].id]);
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
