import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app';
import pool from '../src/config/db';
import { env } from '../src/config/env';
import { InboxModel } from '../src/models/inbox.model';
import { simServer } from '../src/engine/simServer';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/** The suites that share the database take a lock, so a hook may wait for another suite. */
jest.setTimeout(900_000);

/**
 * Approving a mode suggestion, undoing it, and stopping the AI — end to end,
 * because the interesting part is that all three go through the same command
 * path a person uses and leave the same trail.
 */

let adminToken = '';
let junctionId = '';
let originalAutonomy = 'off';

beforeAll(async () => {
  await acquireDbLock();
  const admin = await pool.query<{ id: number; username: string }>(
    "SELECT id, username FROM users WHERE role = 'ADMIN' LIMIT 1"
  );
  adminToken = `Bearer ${jwt.sign(
    { id: admin.rows[0].id, username: admin.rows[0].username },
    env.JWT_SECRET,
    { expiresIn: '1h' }
  )}`;

  const junction = await pool.query<{ id: string }>(
    "SELECT id FROM junction_def WHERE code = 'T01'"
  );
  junctionId = junction.rows[0].id;

  await simServer.initialize();
  originalAutonomy =
    (await (await import('../src/models/ai.model')).AiModel.getPublicConfig())?.autonomy ?? 'off';
});

beforeEach(async () => {
  await pool.query('DELETE FROM ai_applied');
  await pool.query('DELETE FROM suggestion');
  await pool.query('DELETE FROM audit_log');
  await pool.query('UPDATE ai_config SET autonomy = $1', ['suggest']);
  // Every action may be proposed, so these tests are about applying and not policy.
  await pool.query(
    `UPDATE ai_config SET action_policy = '{"timing":"suggest","prefer":"suggest","wo":"suggest",
       "mode":"suggest","wave":"suggest","rule":"suggest"}'::jsonb`
  );
  simServer.apply(junctionId, { kind: 'setMode', mode: 'actuated' });
});

afterAll(async () => {
  await pool.query('UPDATE ai_config SET autonomy = $1', [originalAutonomy]);
  simServer.stop();
  releaseDbLock();
  await pool.end();
});

async function pendingModeSuggestion(): Promise<string> {
  const suggestion = await InboxModel.upsertSuggestion({
    key: 'test:mode',
    kind: 'mode',
    junctionIds: [junctionId],
    title: 'Switch back to adaptive',
    why: ['Wait is above its baseline'],
    action: { mode: 'fixed' },
    safety: { ok: true, text: 'mode change only' },
    confidence: 0.8,
    risk: 'low',
    source: 'analyser',
    expiresAt: null,
  });
  return suggestion.id;
}

const mode = () => simServer.snapshot(junctionId)?.mode;

describe('approving, undoing and stopping', () => {
  it('applies a mode suggestion through the command path and can undo it', async () => {
    const id = await pendingModeSuggestion();
    expect(mode()).toBe('actuated');

    const approve = await request(app)
      .post(`/api/inbox/suggestions/${id}/approve`)
      .set('Authorization', adminToken)
      .send({});
    expect(approve.status).toBe(200);
    expect(mode()).toBe('fixed');

    const applied = await pool.query<{ param: string; before: string; after: string }>(
      'SELECT param, before, after FROM ai_applied WHERE suggestion_id = $1',
      [id]
    );
    expect(applied.rows).toEqual([{ param: 'mode', before: 'actuated', after: 'fixed' }]);

    const audit = await pool.query<{ action: string; after: Record<string, unknown> }>(
      'SELECT action, after FROM audit_log WHERE junction_id = $1 ORDER BY created_at DESC LIMIT 1',
      [junctionId]
    );
    expect(audit.rows[0].action).toBe('command.setMode');
    expect(audit.rows[0].after).toMatchObject({ mode: 'fixed', via: `suggestion:${id}` });

    const undo = await request(app)
      .post(`/api/inbox/suggestions/${id}/undo`)
      .set('Authorization', adminToken)
      .send({});
    expect(undo.status).toBe(200);
    expect(undo.body.reverted).toBe(1);
    expect(mode()).toBe('actuated');

    const undone = await pool.query<{ n: string }>(
      'SELECT COUNT(*)::text AS n FROM ai_applied WHERE suggestion_id = $1 AND undone_at IS NULL',
      [id]
    );
    expect(Number(undone.rows[0].n)).toBe(0);
  });

  it('puts an applied mode back when the AI is stopped', async () => {
    const id = await pendingModeSuggestion();
    await request(app)
      .post(`/api/inbox/suggestions/${id}/approve`)
      .set('Authorization', adminToken)
      .send({});
    expect(mode()).toBe('fixed');

    const stop = await request(app).post('/api/ai/stop').set('Authorization', adminToken).send({});
    expect(stop.status).toBe(200);
    expect(stop.body.data.reverted).toBe(1);
    expect(mode()).toBe('actuated');

    const config = await pool.query<{ autonomy: string }>(
      'SELECT autonomy FROM ai_config WHERE id = 1'
    );
    expect(config.rows[0].autonomy).toBe('off');

    const audit = await pool.query<{ action: string }>(
      "SELECT action FROM audit_log WHERE action = 'ai.stop'"
    );
    expect(audit.rows).toHaveLength(1);
  });

  it('refuses to apply a green wave, and says why', async () => {
    const suggestion = await InboxModel.upsertSuggestion({
      key: 'test:wave',
      kind: 'wave',
      junctionIds: [junctionId],
      title: 'Green wave on a road',
      why: ['Three junctions on one road'],
      action: { wave: { road: 'Greater Road', junctions: [] } },
      safety: { ok: true, text: 'offsets only' },
      confidence: 0.6,
      risk: 'medium',
      source: 'analyser',
      expiresAt: null,
    });

    const approve = await request(app)
      .post(`/api/inbox/suggestions/${suggestion.id}/approve`)
      .set('Authorization', adminToken)
      .send({});
    expect(approve.status).toBe(409);
    expect(approve.body.error).toContain('coordinated control');
    // Nothing was applied, and the suggestion is still waiting.
    expect(mode()).toBe('actuated');
    const still = await InboxModel.getSuggestion(suggestion.id);
    expect(still?.status).toBe('pending');
  });
});
