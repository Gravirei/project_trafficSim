import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import app from '../src/app';
import pool from '../src/config/db';
import { env } from '../src/config/env';
import { simServer } from '../src/engine/simServer';
import { InboxModel } from '../src/models/inbox.model';
import { PhaseTimingModel } from '../src/models/phaseTiming.model';
import {
  clearOverviewFlows,
  timingOverview,
  type TimingOverviewRow,
} from '../src/lib/timing/overview';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * The one call the Timing plans page makes: every junction a reader may see,
 * with the load its plan carries and the flags that bring a card forward.
 */

jest.setTimeout(900_000);

const PREFIX = 'timing-overview';
const ACCOUNTS = ['editor', 'viewer', 'elsewhere', 'suspended'] as const;
type Account = (typeof ACCOUNTS)[number];

let adminToken = '';
let adminId = 0;
let junctionId = '';
let otherJunctionId = '';
let ownZone = '';
const tokens = {} as Record<Account, string>;
const ids = {} as Record<Account, number>;
let planAtStart: Array<{ idx: number; green: number; minGreen: number; maxGreen: number }> = [];

const tokenFor = (id: number, username: string, role: string): string =>
  jwt.sign({ id, username, role, tv: 0 }, env.JWT_SECRET, { expiresIn: '1h' });

const overview = (token: string) =>
  request(app).get('/api/timing/overview').set('Authorization', `Bearer ${token}`);

const rowFor = (rows: TimingOverviewRow[], id: string): TimingOverviewRow => {
  const row = rows.find((entry) => entry.id === id);
  if (!row) throw new Error(`the list has no junction ${id}`);
  return row;
};

/** A week of served vehicles, so the estimate has a flow to work with. */
async function seedServed(junction: string, served: number, rows = 6): Promise<void> {
  const now = Date.now();
  for (let i = 0; i < rows; i += 1) {
    await pool.query(
      `INSERT INTO metrics_snapshots (junction_id, recorded_at, sim_t, phase, interval, queues,
                                      queue_max, queue_avg, wait_avg, wait_max, served, mode,
                                      served_delta, wait_interval)
       VALUES ($1, $2, 0, 0, 'G', '[1,2]'::jsonb, 1, 1, 10, 20, 100, 'fixed', $3, 10)`,
      [junction, new Date(now - (i + 1) * 60_000), served]
    );
  }
}

beforeAll(async () => {
  await acquireDbLock();
  await simServer.initialize();

  const admin = await pool.query<{ id: number; username: string }>(
    "SELECT id, username FROM users WHERE role = 'ADMIN' LIMIT 1"
  );
  adminId = admin.rows[0].id;
  adminToken = tokenFor(adminId, admin.rows[0].username, 'ADMIN');

  const junctions = await pool.query<{ id: string; code: string }>(
    'SELECT id, code FROM junction_def ORDER BY code'
  );
  junctionId = junctions.rows.find((row) => row.code === 'T14')!.id;
  otherJunctionId = junctions.rows.find((row) => row.code === 'T01')!.id;

  const own = await pool.query<{ subsystem_id: number; name: string }>(
    `SELECT js.subsystem_id, s.name FROM junction_subsystem js
       JOIN subsystems s ON s.id = js.subsystem_id WHERE js.junction_id = $1`,
    [junctionId]
  );
  ownZone = own.rows[0].name;
  const elsewhere = await pool.query<{ id: number }>(
    `SELECT id FROM subsystems
      WHERE id NOT IN (SELECT subsystem_id FROM junction_subsystem WHERE junction_id = $1)
      ORDER BY id LIMIT 1`,
    [junctionId]
  );

  const permissions: Record<Account, string[]> = {
    editor: ['timing'],
    viewer: ['control'],
    elsewhere: ['timing'],
    suspended: ['timing'],
  };
  await pool.query('DELETE FROM users WHERE username = ANY($1::text[])', [
    ACCOUNTS.map((account) => `${PREFIX}-${account}`),
  ]);
  for (const account of ACCOUNTS) {
    const created = await pool.query<{ id: number }>(
      `INSERT INTO users (username, email, password_hash, role, must_change_password, full_name, status)
       VALUES ($1, $2, $3, 'MAINTAINER', FALSE, $4, $5) RETURNING id`,
      [
        `${PREFIX}-${account}`,
        `${PREFIX}-${account}@example.com`,
        await bcrypt.hash('irrelevant', 10),
        account === 'editor' ? 'Salma Senior' : null,
        account === 'suspended' ? 'suspended' : 'active',
      ]
    );
    ids[account] = created.rows[0].id;
    tokens[account] = tokenFor(ids[account], `${PREFIX}-${account}`, 'MAINTAINER');
    await pool.query(
      `INSERT INTO maintainer_subsystem (user_id, subsystem_id, role)
       VALUES ($1, $2, 'primary') ON CONFLICT DO NOTHING`,
      [ids[account], account === 'elsewhere' ? elsewhere.rows[0].id : own.rows[0].subsystem_id]
    );
    await pool.query(
      `INSERT INTO maintainer_permission (user_id, perm)
       SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
      [ids[account], permissions[account]]
    );
  }

  planAtStart = (await PhaseTimingModel.list(junctionId)).map((row) => ({
    idx: row.phase_idx,
    green: row.green,
    minGreen: row.min_green,
    maxGreen: row.max_green,
  }));
});

afterAll(async () => {
  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = ANY($1::text[])', [
    [junctionId, otherJunctionId],
  ]);
  await pool.query('DELETE FROM suggestion');
  await pool.query("DELETE FROM incident WHERE kind = 'timing_changed'");
  await pool.query('DELETE FROM inbox_read');
  await pool.query(
    "DELETE FROM audit_log WHERE junction_id = ANY($1::text[]) AND action = 'command.setTiming'",
    [[junctionId, otherJunctionId]]
  );
  for (const row of planAtStart) {
    await PhaseTimingModel.update(junctionId, row.idx, {
      green: row.green,
      min_green: row.minGreen,
      max_green: row.maxGreen,
      ai_min_green: null,
      ai_max_green: null,
    });
  }
  await pool.query('DELETE FROM users WHERE username = ANY($1::text[])', [
    ACCOUNTS.map((account) => `${PREFIX}-${account}`),
  ]);
  simServer.stop();
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  clearOverviewFlows();
  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = ANY($1::text[])', [
    [junctionId, otherJunctionId],
  ]);
  await pool.query('DELETE FROM suggestion');
  await pool.query("DELETE FROM incident WHERE kind = 'timing_changed'");
  await pool.query('DELETE FROM inbox_read');
  // The two junctions under test start with no timing history of their own.
  await pool.query(
    "DELETE FROM audit_log WHERE junction_id = ANY($1::text[]) AND action = 'command.setTiming'",
    [[junctionId, otherJunctionId]]
  );
  for (const row of planAtStart) {
    await PhaseTimingModel.update(junctionId, row.idx, {
      green: row.green,
      min_green: row.minGreen,
      max_green: row.maxGreen,
      ai_min_green: null,
      ai_max_green: null,
    });
  }
});

/* ------------------------------------------------------------- who it holds */

describe('the junctions the list holds', () => {
  it('is every junction for an administrator', async () => {
    const res = await overview(adminToken);
    expect(res.status).toBe(200);
    const rows = res.body.data as TimingOverviewRow[];
    const all = await pool.query<{ count: string }>('SELECT count(*) FROM junction_def');
    expect(rows).toHaveLength(Number(all.rows[0].count));
    expect(rows.map((row) => row.code)).toEqual([...rows.map((row) => row.code)].sort());
    for (const row of rows) {
      expect(row.zone).not.toBe('');
      expect(row.phases.length).toBeGreaterThan(0);
      expect(['actuated', 'fixed', 'ai', 'manual']).toContain(row.mode);
    }
  });

  it('is only their own zone for a maintainer', async () => {
    const res = await overview(tokens.editor);
    expect(res.status).toBe(200);
    const rows = res.body.data as TimingOverviewRow[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.zone === ownZone)).toBe(true);
    expect(rows.some((row) => row.id === junctionId)).toBe(true);
    expect(rows.some((row) => row.id === otherJunctionId)).toBe(false);
  });

  it('is nothing for a suspended account', async () => {
    expect(await timingOverview({ id: ids.suspended, role: 'MAINTAINER' })).toEqual([]);
    const res = await overview(tokens.suspended);
    expect(res.status).toBe(401);
  });
});

/* ------------------------------------------------------------ who may edit */

describe('who may edit a plan', () => {
  it('is every junction for an administrator', async () => {
    const rows = (await overview(adminToken)).body.data as TimingOverviewRow[];
    expect(rows.every((row) => row.canEdit)).toBe(true);
  });

  it('needs Edit timing plans, whatever zone the maintainer holds', async () => {
    const editor = (await overview(tokens.editor)).body.data as TimingOverviewRow[];
    expect(editor.every((row) => row.canEdit)).toBe(true);

    const viewer = (await overview(tokens.viewer)).body.data as TimingOverviewRow[];
    expect(viewer.length).toBeGreaterThan(0);
    expect(viewer.every((row) => row.canEdit === false)).toBe(true);

    const elsewhere = (await overview(tokens.elsewhere)).body.data as TimingOverviewRow[];
    expect(elsewhere.length).toBeGreaterThan(0);
    expect(elsewhere.every((row) => row.canEdit)).toBe(true);
    expect(elsewhere.some((row) => row.id === junctionId)).toBe(false);
  });
});

/* ---------------------------------------------------------------- the flags */

describe('the flags that bring a card forward', () => {
  it('says a junction is near capacity once its busiest phase reaches 90%', async () => {
    // Six rows of half a million vehicles each: far more than any green serves.
    await seedServed(otherJunctionId, 500_000);

    const rows = (await overview(adminToken)).body.data as TimingOverviewRow[];
    const busy = rowFor(rows, otherJunctionId);
    expect(busy.busiest.load).toBeGreaterThanOrEqual(0.9);
    expect(busy.flags.nearCapacity).toBe(true);
    // Past capacity Webster has no answer, so there is no wait to show.
    expect(busy.estWait).toBeNull();

    const quiet = rowFor(rows, junctionId);
    expect(quiet.busiest.load).toBe(0);
    expect(quiet.flags.nearCapacity).toBe(false);
    expect(quiet.estWait).toBe(0);
  });

  it('says the AI is asking to widen a limit here', async () => {
    await InboxModel.upsertSuggestion({
      key: `widen:${junctionId}:0`,
      kind: 'timing',
      junctionIds: [junctionId],
      title: 'Widen P1’s longest-green limit',
      why: ['The phase keeps maxing out'],
      action: { phases: [{ idx: 0, maxGreen: 45 }] },
      safety: { ok: true, text: 'inside the limits' },
      confidence: 0.7,
      risk: 'medium',
      source: 'analyser',
    });

    const rows = (await overview(adminToken)).body.data as TimingOverviewRow[];
    expect(rowFor(rows, junctionId).flags.aiRequest).toBe(true);
    expect(rowFor(rows, otherJunctionId).flags.aiRequest).toBe(false);
  });

  it('carries the last change, and who made it while an administrator has not seen it', async () => {
    const applied = await request(app)
      .put(`/api/junctions/${junctionId}/timing`)
      .set('Authorization', `Bearer ${tokens.editor}`)
      .send({ phases: [{ idx: 0, green: 33 }], reason: 'Evening peak' });
    expect(applied.status).toBe(200);

    const admin = (await overview(adminToken)).body.data as TimingOverviewRow[];
    const row = rowFor(admin, junctionId);
    expect(row.flags.changedAt).not.toBeNull();
    expect(row.flags.changedBy).toEqual({ name: 'Salma Senior' });
    expect(rowFor(admin, otherJunctionId).flags.changedAt).toBeNull();

    // A maintainer is never told who changed what; the notice is an administrator's.
    const editor = (await overview(tokens.editor)).body.data as TimingOverviewRow[];
    expect(rowFor(editor, junctionId).flags.changedBy).toBeNull();

    const incident = await pool.query<{ id: string }>(
      `SELECT id FROM incident
        WHERE kind = 'timing_changed' AND status = 'open' AND junction_ids @> ARRAY[$1]::text[]`,
      [junctionId]
    );
    await InboxModel.markRead(adminId, 'incident', incident.rows[0].id);

    const seen = (await overview(adminToken)).body.data as TimingOverviewRow[];
    expect(rowFor(seen, junctionId).flags.changedBy).toBeNull();
    // Reading the notice does not forget that the plan changed.
    expect(rowFor(seen, junctionId).flags.changedAt).toBe(row.flags.changedAt);
  });
});

/* -------------------------------------------------------------- the numbers */

describe('what a row says about a junction', () => {
  it('matches the plan the desk reads', async () => {
    const rows = (await overview(adminToken)).body.data as TimingOverviewRow[];
    const row = rowFor(rows, junctionId);
    const view = await request(app)
      .get(`/api/junctions/${junctionId}/timing`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(row.yellow).toBe(view.body.data.yellow);
    expect(row.allred).toBe(view.body.data.allred);
    expect(
      row.phases.map((phase) => ({
        idx: phase.idx,
        name: phase.name,
        kind: phase.kind,
        legs: phase.legs,
        green: phase.green,
      }))
    ).toEqual(
      view.body.data.phases.map((phase: Record<string, unknown>) => ({
        idx: phase.idx,
        name: phase.name,
        kind: phase.kind,
        legs: phase.legs,
        green: phase.green,
      }))
    );
  });

  it('holds the junction’s legs, zone and mode', async () => {
    const rows = (await overview(adminToken)).body.data as TimingOverviewRow[];
    const row = rowFor(rows, junctionId);
    const def = await pool.query<{ leg_names: string[]; leg_angles: number[] }>(
      'SELECT leg_names, leg_angles FROM junction_def WHERE id = $1',
      [junctionId]
    );
    expect(row.legs).toEqual(
      def.rows[0].leg_names.map((name, idx) => ({ name, angle: def.rows[0].leg_angles[idx] }))
    );
    expect(row.zone).toBe(ownZone);
    expect(row.mode).toBe(simServer.mode(junctionId));
    expect(row.lanes === 1 || row.lanes === 2).toBe(true);
  });

  it('adds the cycle up from the greens and the clearance', async () => {
    const rows = (await overview(adminToken)).body.data as TimingOverviewRow[];
    for (const row of rows) {
      const cycle = row.phases.reduce(
        (total, phase) => total + phase.green + row.yellow + row.allred,
        0
      );
      expect(row.cycle).toBe(cycle);
      const busiest = row.phases.reduce((a, b) => (b.load > a.load ? b : a));
      expect(row.busiest).toEqual({ idx: busiest.idx, load: busiest.load });
      expect(row.flags.nearCapacity).toBe(row.busiest.load >= 0.9);
    }
  });
});
