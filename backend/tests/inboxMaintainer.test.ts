import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import pool from '../src/config/db';
import app from '../src/app';
import { env } from '../src/config/env';
import { AiModel } from '../src/models/ai.model';
import { AiChatModel } from '../src/models/aiChat.model';
import { InboxModel } from '../src/models/inbox.model';
import { InboxNoticeModel } from '../src/models/inboxNotice.model';
import { callTool } from '../src/lib/ai/tools';
import { controllableJunctionIds } from '../src/lib/access';
import type { ToolContext } from '../src/lib/ai/tools/types';
import type { AgentConfig } from '../src/models/ai.model';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * Closing an incident and sending a work order, for a maintainer in their own
 * zones.
 *
 * The rule is one check, shared by the inbox's buttons and the assistant's
 * card: an administrator anywhere, a maintainer with "Take control and operate"
 * where every junction of the incident is in their zones, and nobody else. What
 * a maintainer does there is told to the administrators as information.
 */

jest.setTimeout(900_000);

const PREFIX = 'inbox-maintainer';
const ACCOUNTS = ['in-zone', 'other-zone', 'no-control'] as const;
type Account = (typeof ACCOUNTS)[number];

let adminToken = '';
let adminId = 0;
let junctionId = '';
let otherJunctionId = '';
let conversationId = '';
let configAtStart: AgentConfig | null = null;
const tokens = {} as Record<Account, string>;
const ids = {} as Record<Account, number>;

const tokenFor = (id: number, username: string, role: string): string =>
  jwt.sign({ id, username, role, tv: 0 }, env.JWT_SECRET, { expiresIn: '1h' });

async function ctxFor(account: Account): Promise<ToolContext> {
  const config = await AiModel.getPublicConfig();
  if (!config) throw new Error('the test database has no AI configuration');
  return {
    userId: ids[account],
    role: 'MAINTAINER',
    junctionIds: await controllableJunctionIds(ids[account], 'MAINTAINER'),
    config,
    conversationId,
    experimentRuns: 0,
  };
}

async function incidentOn(junctions: string[], key: string): Promise<string> {
  const incident = await InboxModel.upsertIncident({
    key,
    kind: 'junction',
    title: 'A detector loop has stopped reporting',
    severity: 'warning',
    rules: ['detector_fault'],
    junctionIds: junctions,
    analysis: 'The north loop has not reported for two days.',
    confidence: 0.6,
  });
  return incident.id;
}

const close = (id: string, token: string, note?: string) =>
  request(app)
    .post(`/api/inbox/incidents/${id}/close`)
    .set('Authorization', `Bearer ${token}`)
    .send(note ? { note } : {});
const workOrder = (id: string, token: string) =>
  request(app)
    .post(`/api/inbox/incidents/${id}/work-order`)
    .set('Authorization', `Bearer ${token}`)
    .send({ assigneeTeam: 'Field team A', text: 'Check the north detector loop.' });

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

  const names = ACCOUNTS.map((account) => `${PREFIX}-${account}`);
  await pool.query('DELETE FROM users WHERE username = ANY($1::text[])', [names]);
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
      [ids[account], account === 'no-control' ? ['mode', 'timing'] : ['control', 'mode', 'timing']]
    );
  }
  conversationId = await AiChatModel.create(ids['in-zone'], 'inbox maintainer tests');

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
});

afterAll(async () => {
  if (configAtStart) {
    await AiModel.updateConfig({
      autonomy: configAtStart.autonomy,
      actionPolicy: configAtStart.actionPolicy,
    });
  }
  await pool.query('DELETE FROM inbox_notice');
  await pool.query('DELETE FROM suggestion');
  await pool.query('DELETE FROM incident');
  await pool.query('DELETE FROM ai_action WHERE user_id = ANY($1::int[])', [
    [adminId, ...ACCOUNTS.map((account) => ids[account])],
  ]);
  await pool.query('DELETE FROM users WHERE username = ANY($1::text[])', [
    ACCOUNTS.map((account) => `${PREFIX}-${account}`),
  ]);
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  await pool.query('DELETE FROM inbox_notice');
  await pool.query('DELETE FROM suggestion');
  await pool.query('DELETE FROM incident');
  await pool.query('DELETE FROM ai_action');
});

/* ----------------------------------------------------------------- closing */

describe('closing an incident', () => {
  it('lets a maintainer with control close one in their zone, and keeps the note', async () => {
    const id = await incidentOn([junctionId], 'maintainer:close:ok');

    const res = await close(id, tokens['in-zone'], 'Replaced the loop amplifier');
    expect(res.status).toBe(200);

    const detail = await request(app)
      .get(`/api/inbox/item/incident/${id}`)
      .set('Authorization', `Bearer ${tokens['in-zone']}`);
    expect(detail.body.data.data.status).toBe('closed');
    expect(detail.body.data.data.closedNote).toBe('Replaced the loop amplifier');
    expect(detail.body.data.data.closedBy).toBe(`${PREFIX}-in-zone`);

    const audit = await pool.query<{ after: { note?: string } }>(
      "SELECT after FROM audit_log WHERE action = 'inbox.incident.closed' ORDER BY id DESC LIMIT 1"
    );
    expect(audit.rows[0].after.note).toBe('Replaced the loop amplifier');
  });

  it('refuses a maintainer whose zones do not cover it', async () => {
    const id = await incidentOn([junctionId], 'maintainer:close:zone');
    const res = await close(id, tokens['other-zone']);
    expect(res.status).toBe(403);
    expect(res.body.error).toContain('outside your zones');
  });

  it('refuses a maintainer without the control permission', async () => {
    const id = await incidentOn([junctionId], 'maintainer:close:perm');
    const res = await close(id, tokens['no-control']);
    expect(res.status).toBe(403);
    expect(res.body.error).toContain('Take control and operate');
  });

  it('keeps a network-wide incident for an administrator', async () => {
    const id = await incidentOn([], 'maintainer:close:network');

    const refused = await close(id, tokens['in-zone']);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toContain('administrator');

    const allowed = await close(id, adminToken);
    expect(allowed.status).toBe(200);
  });

  it('needs every junction of the incident to be in the maintainer’s zones', async () => {
    const id = await incidentOn([junctionId, otherJunctionId], 'maintainer:close:two');
    const res = await close(id, tokens['in-zone']);
    expect(res.status).toBe(403);
  });
});

/* -------------------------------------------------------------- work orders */

describe('sending a work order', () => {
  it('lets a maintainer with control send one for their zone', async () => {
    const id = await incidentOn([junctionId], 'maintainer:wo:ok');
    const res = await workOrder(id, tokens['in-zone']);

    expect(res.status).toBe(200);
    expect(res.body.data.kind).toBe('wo');
    expect(res.body.data.action.assigneeTeam).toBe('Field team A');
  });

  it('refuses the other zone, no permission, and a network-wide incident', async () => {
    const zone = await incidentOn([junctionId], 'maintainer:wo:zone');
    expect((await workOrder(zone, tokens['other-zone'])).status).toBe(403);

    const perm = await incidentOn([junctionId], 'maintainer:wo:perm');
    expect((await workOrder(perm, tokens['no-control'])).status).toBe(403);

    const network = await incidentOn([], 'maintainer:wo:network');
    expect((await workOrder(network, tokens['in-zone'])).status).toBe(403);
  });
});

/* ---------------------------------------------------------- the chat card */

describe('the assistant’s work-order card', () => {
  const propose = async (account: Account, incidentId: string) => {
    const ctx = await ctxFor(account);
    return callTool(
      'create_work_order',
      ctx,
      JSON.stringify({
        incidentId: Number(incidentId),
        assigneeTeam: 'Field team A',
        text: 'Check the north detector loop.',
      })
    );
  };

  it('follows the same rule', async () => {
    const own = await incidentOn([junctionId], 'card:own');
    const other = await incidentOn([junctionId], 'card:other');
    const network = await incidentOn([], 'card:network');

    const offered = await propose('in-zone', own);
    expect(offered.ok).toBe(true);
    const card = await request(app)
      .get(`/api/ai/actions/${offered.action?.id}`)
      .set('Authorization', `Bearer ${tokens['in-zone']}`);
    const bad = (
      card.body.data.preview.checks as Array<{ level: string; text: { text?: string } | string }>
    )
      .filter((check) => check.level === 'bad')
      .map((check) => (typeof check.text === 'string' ? check.text : (check.text?.text ?? '')));
    expect(bad).toEqual([]);

    const outside = await propose('other-zone', other);
    const outsideCard = await request(app)
      .get(`/api/ai/actions/${outside.action?.id}`)
      .set('Authorization', `Bearer ${tokens['other-zone']}`);
    const outsideBad = (
      outsideCard.body.data.preview.checks as Array<{
        level: string;
        text: { text?: string } | string;
      }>
    )
      .filter((check) => check.level === 'bad')
      .map((check) => (typeof check.text === 'string' ? check.text : (check.text?.text ?? '')));
    expect(outsideBad.join(' ')).toContain('outside your zones');

    const wide = await propose('in-zone', network);
    const wideCard = await request(app)
      .get(`/api/ai/actions/${wide.action?.id}`)
      .set('Authorization', `Bearer ${tokens['in-zone']}`);
    const wideBad = (
      wideCard.body.data.preview.checks as Array<{
        level: string;
        text: { text?: string } | string;
      }>
    )
      .filter((check) => check.level === 'bad')
      .map((check) => (typeof check.text === 'string' ? check.text : (check.text?.text ?? '')));
    expect(wideBad.join(' ')).toContain('administrator');
  });

  it('is not offered to a maintainer without control', async () => {
    const id = await incidentOn([junctionId], 'card:perm');
    const refused = await propose('no-control', id);
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('not one this account may make');
  });
});

/* ------------------------------------------------------- the administrators */

describe('what the administrators are told', () => {
  it('gets a notice that is information, not a to-do', async () => {
    const id = await incidentOn([junctionId], 'notice:close');
    await close(id, tokens['in-zone'], 'Replaced the loop amplifier');

    const notices = await InboxNoticeModel.list(adminId);
    expect(notices).toHaveLength(1);
    expect(notices[0].kind).toBe('maintainer_closed');
    expect(notices[0].title).toContain(`${PREFIX}-in-zone`);
    expect(notices[0].body).toContain('Replaced the loop amplifier');

    const counts = await request(app)
      .get('/api/inbox/counts')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(counts.body.data.needsYou).toBe(0);
    expect(counts.body.data.unread.all).toBeGreaterThanOrEqual(1);

    const list = await request(app)
      .get('/api/inbox?folder=all')
      .set('Authorization', `Bearer ${adminToken}`);
    const notice = list.body.data.items.find((item: { kind: string }) => item.kind === 'notice');
    expect(notice).toBeDefined();
    expect(notice.need).toBe(false);

    // Reading it marks it read, and nothing else changes.
    await request(app)
      .post('/api/inbox/read')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ kind: 'notice', id: Number(notices[0].id) });
    expect(await InboxNoticeModel.countUnread(adminId)).toBe(0);
  });

  it('tells them about a work order too, and nothing for an administrator’s own', async () => {
    const id = await incidentOn([junctionId], 'notice:wo');
    await workOrder(id, tokens['in-zone']);
    expect((await InboxNoticeModel.list(adminId)).map((row) => row.kind)).toEqual([
      'maintainer_work_order',
    ]);

    await pool.query('DELETE FROM inbox_notice');
    const own = await incidentOn([junctionId], 'notice:admin');
    await close(own, adminToken);
    expect(await InboxNoticeModel.list(adminId)).toHaveLength(0);
  });

  it('does not show a notice to anyone else', async () => {
    const id = await incidentOn([junctionId], 'notice:others');
    await close(id, tokens['in-zone'], 'Done');

    const list = await request(app)
      .get('/api/inbox?folder=all')
      .set('Authorization', `Bearer ${tokens['in-zone']}`);
    expect(list.body.data.items.some((item: { kind: string }) => item.kind === 'notice')).toBe(
      false
    );
  });
});
