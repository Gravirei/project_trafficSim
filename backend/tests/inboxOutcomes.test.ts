import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import pool from '../src/config/db';
import app from '../src/app';
import { env } from '../src/config/env';
import { AiModel } from '../src/models/ai.model';
import { InboxModel } from '../src/models/inbox.model';
import { InboxNoticeModel } from '../src/models/inboxNotice.model';
import { PhaseTimingModel } from '../src/models/phaseTiming.model';
import { writeBriefing } from '../src/lib/ai/analysers/runner';
import { simServer } from '../src/engine/simServer';
import type { AgentConfig } from '../src/models/ai.model';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * What a maintainer is told, and what they are not.
 *
 * A briefing is written for them: their zones' waits, their busiest junction,
 * what is still open there and the shift they are on — never another zone's
 * junction and never what the AI spent. An outcome in their zones reaches them
 * as a notice: a suggestion decided, their own timing change undone, an
 * incident closed by someone else.
 */

jest.setTimeout(900_000);

const PREFIX = 'outcome';
const ACCOUNTS = ['keeper', 'other-zone'] as const;
type Account = (typeof ACCOUNTS)[number];

let adminToken = '';
let adminId = 0;
let junctionId = '';
let otherJunctionId = '';
let configAtStart: AgentConfig | null = null;
let planAtStart: Array<{ idx: number; green: number; minGreen: number; maxGreen: number }> = [];
const tokens = {} as Record<Account, string>;
const ids = {} as Record<Account, number>;

const tokenFor = (id: number, username: string, role: string): string =>
  jwt.sign({ id, username, role, tv: 0 }, env.JWT_SECRET, { expiresIn: '1h' });

const noticesFor = (account: Account) => InboxNoticeModel.list(ids[account]);

async function seedMetrics(junction: string, wait: number, served: number): Promise<void> {
  const now = Date.now();
  for (let i = 0; i < 6; i += 1) {
    await pool.query(
      `INSERT INTO metrics_snapshots (junction_id, recorded_at, sim_t, phase, interval, queues,
                                      queue_max, queue_avg, wait_avg, wait_max, served, mode,
                                      served_delta, wait_interval)
       VALUES ($1, $2, 0, 0, 'G', '[1,2]'::jsonb, $3, 1, $4, $5, 100, 'fixed', $6, $7)`,
      [
        junction,
        new Date(now - (i + 1) * 60_000),
        Math.round(wait / 4),
        wait,
        wait * 2,
        served,
        wait,
      ]
    );
  }
}

async function suggestionOn(junction: string, key: string): Promise<string> {
  const row = await InboxModel.upsertSuggestion({
    key,
    kind: 'timing',
    junctionIds: [junction],
    title: 'Widen P1’s longest-green limit',
    why: ['The phase keeps maxing out'],
    action: { phases: [{ idx: 0, maxGreen: 45 }] },
    safety: { ok: true, text: 'inside the limits' },
    confidence: 0.7,
    risk: 'medium',
    source: 'analyser',
  });
  return row.id;
}

beforeAll(async () => {
  await acquireDbLock();

  const admin = await pool.query<{ id: number; username: string }>(
    "SELECT id, username FROM users WHERE role = 'ADMIN' AND status = 'active' LIMIT 1"
  );
  adminId = admin.rows[0].id;
  adminToken = tokenFor(adminId, admin.rows[0].username, 'ADMIN');

  const junctions = await pool.query<{ id: string; code: string }>(
    'SELECT id, code FROM junction_def ORDER BY code'
  );
  junctionId = junctions.rows.find((row) => row.code === 'T14')!.id;
  otherJunctionId = junctions.rows.find((row) => row.code === 'T01')!.id;

  const own = await pool.query<{ subsystem_id: number }>(
    'SELECT subsystem_id FROM junction_subsystem WHERE junction_id = $1 LIMIT 1',
    [junctionId]
  );
  const elsewhere = await pool.query<{ id: number }>(
    `SELECT id FROM subsystems
      WHERE id NOT IN (SELECT subsystem_id FROM junction_subsystem WHERE junction_id = $1)
      ORDER BY id LIMIT 1`,
    [junctionId]
  );

  await pool.query('DELETE FROM users WHERE username = ANY($1::text[])', [
    ACCOUNTS.map((account) => `${PREFIX}-${account}`),
  ]);
  for (const account of ACCOUNTS) {
    const created = await pool.query<{ id: number }>(
      `INSERT INTO users (username, email, password_hash, role, must_change_password)
       VALUES ($1, $2, $3, 'MAINTAINER', FALSE) RETURNING id`,
      [
        `${PREFIX}-${account}`,
        `${PREFIX}-${account}@example.com`,
        await bcrypt.hash('irrelevant', 10),
      ]
    );
    ids[account] = created.rows[0].id;
    tokens[account] = tokenFor(ids[account], `${PREFIX}-${account}`, 'MAINTAINER');
    await pool.query(
      `INSERT INTO maintainer_subsystem (user_id, subsystem_id, role)
       VALUES ($1, $2, 'primary') ON CONFLICT DO NOTHING`,
      [ids[account], account === 'other-zone' ? elsewhere.rows[0].id : own.rows[0].subsystem_id]
    );
    await pool.query(
      `INSERT INTO maintainer_permission (user_id, perm)
       SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
      [ids[account], ['control', 'timing']]
    );
  }

  configAtStart = await AiModel.getPublicConfig();
  await AiModel.updateConfig({
    autonomy: 'suggest',
    actionPolicy: {
      timing: 'suggest',
      prefer: 'suggest',
      wo: 'suggest',
      mode: 'suggest',
      wave: 'suggest',
      rule: 'suggest',
    },
  });
  planAtStart = (await PhaseTimingModel.list(junctionId)).map((row) => ({
    idx: row.phase_idx,
    green: row.green,
    minGreen: row.min_green,
    maxGreen: row.max_green,
  }));
  await simServer.initialize();
});

afterAll(async () => {
  if (configAtStart) {
    await AiModel.updateConfig({
      autonomy: configAtStart.autonomy,
      actionPolicy: configAtStart.actionPolicy,
    });
  }
  // The suite approves a timing suggestion, so the plan it changed goes back.
  for (const row of planAtStart) {
    await PhaseTimingModel.update(junctionId, row.idx, {
      green: row.green,
      min_green: row.minGreen,
      max_green: row.maxGreen,
      ai_min_green: null,
      ai_max_green: null,
    });
  }
  await pool.query('DELETE FROM inbox_notice');
  await pool.query('DELETE FROM briefing');
  await pool.query('DELETE FROM suggestion');
  await pool.query('DELETE FROM incident');
  // Approving a suggestion applies it, and what the AI applied outlives the suggestion.
  await pool.query('DELETE FROM ai_applied WHERE junction_id = ANY($1::text[])', [
    [junctionId, otherJunctionId],
  ]);
  await pool.query('DELETE FROM ai_decision WHERE junction_id = ANY($1::text[])', [
    [junctionId, otherJunctionId],
  ]);
  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = ANY($1::text[])', [
    [junctionId, otherJunctionId],
  ]);
  await pool.query('DELETE FROM shift WHERE user_id = ANY($1::int[])', [
    ACCOUNTS.map((account) => ids[account]),
  ]);
  await pool.query('DELETE FROM users WHERE username = ANY($1::text[])', [
    ACCOUNTS.map((account) => `${PREFIX}-${account}`),
  ]);
  simServer.stop();
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  // The suite approves a timing suggestion, so the plan it changed goes back.
  for (const row of planAtStart) {
    await PhaseTimingModel.update(junctionId, row.idx, {
      green: row.green,
      min_green: row.minGreen,
      max_green: row.maxGreen,
      ai_min_green: null,
      ai_max_green: null,
    });
  }
  await pool.query('DELETE FROM inbox_notice');
  await pool.query('DELETE FROM briefing');
  await pool.query('DELETE FROM suggestion');
  await pool.query('DELETE FROM incident');
  // Approving a suggestion applies it, and what the AI applied outlives the suggestion.
  await pool.query('DELETE FROM ai_applied WHERE junction_id = ANY($1::text[])', [
    [junctionId, otherJunctionId],
  ]);
  await pool.query('DELETE FROM ai_decision WHERE junction_id = ANY($1::text[])', [
    [junctionId, otherJunctionId],
  ]);
  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = ANY($1::text[])', [
    [junctionId, otherJunctionId],
  ]);
  await pool.query('DELETE FROM shift WHERE user_id = ANY($1::int[])', [
    ACCOUNTS.map((account) => ids[account]),
  ]);
});

/* --------------------------------------------------------------- briefings */

describe('the briefing', () => {
  it('is written for a maintainer’s own zones, with their shift and no spend', async () => {
    await seedMetrics(junctionId, 40, 5);
    await seedMetrics(otherJunctionId, 90, 5);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
    await pool.query('INSERT INTO shift (user_id, day, kind) VALUES ($1, $2, $3)', [
      ids.keeper,
      today,
      'E',
    ]);

    expect(await writeBriefing(new Date())).toBe(true);

    const mine = await pool.query<{ body: string }>(
      'SELECT body FROM briefing WHERE recipient_id = $1',
      [ids.keeper]
    );
    expect(mine.rows).toHaveLength(1);
    const body = mine.rows[0].body;
    expect(body).toContain('your zones');
    expect(body).toContain('T14');
    expect(body).toContain('40 s');
    expect(body).toContain('Your shift today is the evening');
    expect(body).toContain('Network at a glance');
    // Nothing about another zone's junction, and nothing about what the AI spent.
    expect(body).not.toContain('T01');
    expect(body).not.toContain('The AI spent');
    expect(body).not.toContain('$');
  });

  it('keeps the network briefing, with the spend, for administrators', async () => {
    await seedMetrics(junctionId, 40, 5);
    await writeBriefing(new Date());

    const network = await pool.query<{ body: string }>(
      'SELECT body FROM briefing WHERE recipient_id IS NULL'
    );
    expect(network.rows).toHaveLength(1);
    expect(network.rows[0].body).toContain('across the network');
    expect(network.rows[0].body).toContain('The AI spent');
  });

  it('shows each person their own in the inbox, and nobody else’s', async () => {
    await seedMetrics(junctionId, 40, 5);
    await writeBriefing(new Date());

    const mine = await request(app)
      .get('/api/inbox?folder=briefing')
      .set('Authorization', `Bearer ${tokens.keeper}`);
    expect(mine.body.data.items).toHaveLength(1);
    const mineId = mine.body.data.items[0].id;

    const admin = await request(app)
      .get('/api/inbox?folder=briefing')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(admin.body.data.items).toHaveLength(1);
    expect(admin.body.data.items[0].id).not.toBe(mineId);

    // The network briefing is not a maintainer's to read.
    const networkId = admin.body.data.items[0].id.split(':')[1];
    const refused = await request(app)
      .get(`/api/inbox/item/briefing/${networkId}`)
      .set('Authorization', `Bearer ${tokens.keeper}`);
    expect(refused.status).toBe(404);

    // Nor is another maintainer's.
    const theirs = await request(app)
      .get(`/api/inbox/item/briefing/${mineId.split(':')[1]}`)
      .set('Authorization', `Bearer ${tokens['other-zone']}`);
    expect(theirs.status).toBe(404);
  });
});

/* ---------------------------------------------------------------- outcomes */

describe('what happened to a suggestion in their zones', () => {
  it('tells the maintainers when it is approved, and not the one who approved it', async () => {
    const id = await suggestionOn(junctionId, 'outcome:approved');
    const res = await request(app)
      .post(`/api/inbox/suggestions/${id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);

    const mine = await noticesFor('keeper');
    expect(mine.map((row) => row.kind)).toEqual(['suggestion_approved']);
    expect(mine[0].title).toContain('approved a suggestion');
    expect(mine[0].body).toContain('T14');
    // The other zone's maintainer is not told about a junction outside it.
    expect(await noticesFor('other-zone')).toHaveLength(0);
  });

  it('tells them when it is declined, with the reason', async () => {
    const id = await suggestionOn(junctionId, 'outcome:rejected');
    await request(app)
      .post(`/api/inbox/suggestions/${id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'The queue is not there yet' });

    const mine = await noticesFor('keeper');
    expect(mine[0].kind).toBe('suggestion_rejected');
    expect(mine[0].body).toContain('The queue is not there yet');
  });

  it('tells them when it is undone', async () => {
    const id = await suggestionOn(junctionId, 'outcome:undone');
    await request(app)
      .post(`/api/inbox/suggestions/${id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);
    await pool.query('DELETE FROM inbox_notice');

    const undone = await request(app)
      .post(`/api/inbox/suggestions/${id}/undo`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(undone.status).toBe(200);

    const mine = await noticesFor('keeper');
    expect(mine.map((row) => row.kind)).toEqual(['suggestion_undone']);
  });

  it('does not tell a maintainer about their own decision', async () => {
    const id = await suggestionOn(junctionId, 'outcome:own');
    await request(app)
      .post(`/api/inbox/suggestions/${id}/approve`)
      .set('Authorization', `Bearer ${tokens.keeper}`);
    expect(await noticesFor('keeper')).toHaveLength(0);
  });
});

describe('their own timing change', () => {
  it('is told to them when an administrator undoes it, by name', async () => {
    const res = await request(app)
      .put(`/api/junctions/${junctionId}/timing`)
      .set('Authorization', `Bearer ${tokens.keeper}`)
      .send({ phases: [{ idx: 0, green: 33 }], reason: 'Evening peak' });
    expect(res.status).toBe(200);

    const undo = await request(app)
      .post(`/api/junctions/${junctionId}/timing/undo`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(undo.status).toBe(200);

    const mine = await noticesFor('keeper');
    expect(mine.map((row) => row.kind)).toEqual(['timing_undone']);
    expect(mine[0].title).toContain('undid your timing change');
    expect(mine[0].body).toContain('T14');
  });
});

describe('an incident in their zone', () => {
  it('is told to them when someone else closes it', async () => {
    const incident = await InboxModel.upsertIncident({
      key: 'outcome:incident',
      kind: 'junction',
      title: 'A detector loop has stopped reporting',
      severity: 'warning',
      rules: ['detector_fault'],
      junctionIds: [junctionId],
      analysis: 'The north loop has not reported for two days.',
      confidence: 0.6,
    });

    const res = await request(app)
      .post(`/api/inbox/incidents/${incident.id}/close`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ note: 'Replaced the loop amplifier' });
    expect(res.status).toBe(200);

    const mine = await noticesFor('keeper');
    expect(mine.map((row) => row.kind)).toEqual(['incident_closed']);
    expect(mine[0].body).toContain('Replaced the loop amplifier');
    expect(mine[0].body).toContain('T14');
  });

  it('is not told to the maintainer who closed it', async () => {
    const incident = await InboxModel.upsertIncident({
      key: 'outcome:own-close',
      kind: 'junction',
      title: 'A detector loop has stopped reporting',
      severity: 'warning',
      rules: ['detector_fault'],
      junctionIds: [junctionId],
      analysis: 'The north loop has not reported for two days.',
      confidence: 0.6,
    });

    await request(app)
      .post(`/api/inbox/incidents/${incident.id}/close`)
      .set('Authorization', `Bearer ${tokens.keeper}`)
      .send({ note: 'Replaced the loop amplifier' });

    expect(await noticesFor('keeper')).toHaveLength(0);
  });
});

describe('notices never need a decision', () => {
  it('stay out of "Needs you"', async () => {
    const id = await suggestionOn(junctionId, 'outcome:counts');
    await request(app)
      .post(`/api/inbox/suggestions/${id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);

    const counts = await request(app)
      .get('/api/inbox/counts')
      .set('Authorization', `Bearer ${tokens.keeper}`);
    expect(counts.status).toBe(200);
    expect(counts.body.data.needsYou).toBe(0);
    expect(counts.body.data.unread.all).toBeGreaterThanOrEqual(1);
  });
});
