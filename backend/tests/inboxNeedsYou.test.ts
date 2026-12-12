import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import pool from '../src/config/db';
import app from '../src/app';
import { env } from '../src/config/env';
import { InboxModel } from '../src/models/inbox.model';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * What "Needs you" means for each account.
 *
 * An item is waiting for a person only when that person could decide it. A
 * maintainer sees everything in their scope, but only an incident in their
 * zones with "Take control and operate", or a timing suggestion in their zones
 * with "Edit timing plans", is theirs; the rest is information.
 */

jest.setTimeout(900_000);

const PREFIX = 'needs-you';
const ACCOUNTS = ['timing', 'control', 'other-zone', 'nothing'] as const;
type Account = (typeof ACCOUNTS)[number];

let adminToken = '';
let junctionId = '';
const tokens = {} as Record<Account, string>;
const ids = {} as Record<Account, number>;

const tokenFor = (id: number, username: string, role: string): string =>
  jwt.sign({ id, username, role, tv: 0 }, env.JWT_SECRET, { expiresIn: '1h' });

const counts = (token: string) =>
  request(app).get('/api/inbox/counts').set('Authorization', `Bearer ${token}`);
const list = (token: string, folder = 'need') =>
  request(app).get(`/api/inbox?folder=${folder}`).set('Authorization', `Bearer ${token}`);
const item = (token: string, kind: string, id: string) =>
  request(app).get(`/api/inbox/item/${kind}/${id}`).set('Authorization', `Bearer ${token}`);

async function timingSuggestion(): Promise<string> {
  const row = await InboxModel.upsertSuggestion({
    key: 'needs-you:timing',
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
  return row.id;
}

async function modeSuggestion(): Promise<string> {
  const row = await InboxModel.upsertSuggestion({
    key: 'needs-you:mode',
    kind: 'mode',
    junctionIds: [junctionId],
    title: 'Switch back to adaptive',
    why: ['It waits twice its baseline'],
    action: { mode: 'actuated' },
    safety: { ok: true, text: 'mode only' },
    confidence: 0.7,
    risk: 'low',
    source: 'analyser',
  });
  return row.id;
}

async function incident(key: string, junctions: string[]): Promise<string> {
  const row = await InboxModel.upsertIncident({
    key,
    kind: 'junction',
    title: 'A detector loop has stopped reporting',
    severity: 'warning',
    rules: ['detector_fault'],
    junctionIds: junctions,
    analysis: 'The north loop has not reported for two days.',
    confidence: 0.6,
  });
  return row.id;
}

beforeAll(async () => {
  await acquireDbLock();

  const admin = await pool.query<{ id: number; username: string }>(
    "SELECT id, username FROM users WHERE role = 'ADMIN' AND status = 'active' LIMIT 1"
  );
  adminToken = tokenFor(admin.rows[0].id, admin.rows[0].username, 'ADMIN');

  const junctions = await pool.query<{ id: string; code: string }>(
    'SELECT id, code FROM junction_def ORDER BY code'
  );
  junctionId = junctions.rows.find((row) => row.code === 'T14')!.id;
  const other = junctions.rows.find((row) => row.code === 'T01')!.id;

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

  const permissions: Record<Account, string[]> = {
    timing: ['timing'],
    control: ['control'],
    'other-zone': ['control', 'timing'],
    nothing: ['mode'],
  };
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
      [ids[account], permissions[account]]
    );
  }
  void other;
});

afterAll(async () => {
  await pool.query('DELETE FROM suggestion');
  await pool.query('DELETE FROM incident');
  await pool.query('DELETE FROM inbox_notice');
  await pool.query('DELETE FROM users WHERE username = ANY($1::text[])', [
    ACCOUNTS.map((account) => `${PREFIX}-${account}`),
  ]);
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  await pool.query('DELETE FROM inbox_read');
  await pool.query('DELETE FROM suggestion');
  await pool.query('DELETE FROM incident');
  await pool.query('DELETE FROM inbox_notice');
});

describe('a timing suggestion', () => {
  it('needs an admin and a maintainer with Edit timing plans, and nobody else', async () => {
    const id = await timingSuggestion();

    const admin = await counts(adminToken);
    expect(admin.body.data.needsYou).toBe(1);
    expect(admin.body.data.next).toMatchObject({ id });

    const withTiming = await counts(tokens.timing);
    expect(withTiming.body.data.needsYou).toBe(1);
    expect(withTiming.body.data.next).toMatchObject({ id });
    expect((await item(tokens.timing, 'suggestion', id)).body.data.act).toEqual({ allowed: true });

    const without = await counts(tokens.nothing);
    expect(without.body.data.needsYou).toBe(0);
    expect(without.body.data.next).toBeNull();
    expect((await item(tokens.nothing, 'suggestion', id)).body.data.act).toEqual({
      allowed: false,
      reason: 'timing',
    });

    // A suggestion outside their zones is not theirs to see at all.
    const elsewhere = await counts(tokens['other-zone']);
    expect(elsewhere.body.data.needsYou).toBe(0);
    expect((await item(tokens['other-zone'], 'suggestion', id)).status).toBe(404);
  });

  it('stays readable for a maintainer who may not decide it', async () => {
    const id = await timingSuggestion();

    const all = await list(tokens.nothing, 'all');
    const row = all.body.data.items.find((entry: { id: string }) => entry.id === `s:${id}`);
    expect(row).toBeDefined();
    expect(row.need).toBe(false);

    const detail = await item(tokens.nothing, 'suggestion', id);
    expect(detail.status).toBe(200);
    expect(detail.body.data.need).toBe(false);
  });

  it('is not "needs you" once it is decided', async () => {
    const id = await timingSuggestion();
    await InboxModel.decideSuggestion(id, 'applied', null, null);

    expect((await counts(adminToken)).body.data.needsYou).toBe(0);
    expect((await item(adminToken, 'suggestion', id)).body.data.act).toEqual({ allowed: false });
  });
});

describe('an incident', () => {
  it('needs an admin and a maintainer with control in the zone, and nobody else', async () => {
    const id = await incident('needs-you:incident', [junctionId]);

    expect((await counts(adminToken)).body.data.needsYou).toBe(1);
    expect((await item(adminToken, 'incident', id)).body.data.act).toEqual({ allowed: true });

    const withControl = await counts(tokens.control);
    expect(withControl.body.data.needsYou).toBe(1);
    expect((await item(tokens.control, 'incident', id)).body.data.act).toEqual({ allowed: true });

    const without = await counts(tokens.timing);
    expect(without.body.data.needsYou).toBe(0);
    expect((await item(tokens.timing, 'incident', id)).body.data.act).toEqual({
      allowed: false,
      reason: 'control',
    });

    // An incident outside their zones is not theirs to see at all.
    const elsewhere = await counts(tokens['other-zone']);
    expect(elsewhere.body.data.needsYou).toBe(0);
    expect((await item(tokens['other-zone'], 'incident', id)).status).toBe(404);
  });

  it('stays an administrator’s when it touches no junction', async () => {
    await incident('needs-you:network', []);

    expect((await counts(adminToken)).body.data.needsYou).toBe(1);
    expect((await counts(tokens.control)).body.data.needsYou).toBe(0);
  });

  it('stops needing anyone once it is closed', async () => {
    const id = await incident('needs-you:closed', [junctionId]);
    await InboxModel.closeIncident(id);

    expect((await counts(adminToken)).body.data.needsYou).toBe(0);
    expect((await item(tokens.control, 'incident', id)).body.data.act).toEqual({
      allowed: false,
    });
  });
});

describe('everything else a maintainer can see', () => {
  it('is information: visible, but not "needs you" and never nudged', async () => {
    const mode = await modeSuggestion();
    const open = await incident('needs-you:mixed', [junctionId]);

    const forMaintainer = await counts(tokens.nothing);
    // The incident is not theirs without control; the mode suggestion never is.
    expect(forMaintainer.body.data.needsYou).toBe(0);
    expect(forMaintainer.body.data.next).toBeNull();

    const all = await list(tokens.nothing, 'all');
    expect(all.body.data.items.map((entry: { id: string }) => entry.id)).toEqual(
      expect.arrayContaining([`s:${mode}`, `i:${open}`])
    );

    const admin = await counts(adminToken);
    expect(admin.body.data.needsYou).toBe(2);
  });

  it('counts only what the person can decide, per folder', async () => {
    await timingSuggestion();
    await modeSuggestion();
    await incident('needs-you:folders', [junctionId]);

    const forMaintainer = await counts(tokens.timing);
    expect(forMaintainer.body.data.total.need).toBe(1);
    expect(forMaintainer.body.data.unread.need).toBe(1);
    const need = await list(tokens.timing);
    expect(need.body.data.items.map((entry: { kind: string }) => entry.kind)).toEqual([
      'suggestion',
    ]);
  });
});
