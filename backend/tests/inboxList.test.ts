import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import app from '../src/app';
import pool from '../src/config/db';
import { env } from '../src/config/env';
import { InboxModel } from '../src/models/inbox.model';
import { InboxListModel } from '../src/models/inboxList.model';
import type { Viewer } from '../src/lib/inbox/canAct';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/** The suites that share the database take a lock, so a hook may wait for another suite. */
jest.setTimeout(900_000);

/**
 * The Agent inbox against a real database: the merged list, the folder counts,
 * scoping, and the read state.
 */

let adminToken = '';
let maintainerToken = '';
let maintainerId = 0;
/** An administrator reads everything; a maintainer reads their own zones. */
const adminViewer: Viewer = { id: 0, role: 'ADMIN', junctionIds: null, permissions: [] };
let scopedViewer: Viewer = {
  id: 0,
  role: 'MAINTAINER',
  junctionIds: [],
  permissions: ['control', 'timing'],
};
let t01 = '';
let t02 = '';
/** A junction in another zone: T01 and T02 are both in West. */
let t03 = '';
const noRead = new Set<string>();

function token(id: number, username: string, role: string): string {
  return jwt.sign({ id, username, role }, env.JWT_SECRET, { expiresIn: '1h' });
}

beforeAll(async () => {
  await acquireDbLock();
  const junctions = await pool.query<{ id: string; code: string }>(
    'SELECT id, code FROM junction_def ORDER BY code'
  );
  t01 = junctions.rows.find((row) => row.code === 'T01')!.id;
  t02 = junctions.rows.find((row) => row.code === 'T02')!.id;
  t03 = junctions.rows.find((row) => row.code === 'T03')!.id;

  const admin = await pool.query<{ id: number; username: string }>(
    "SELECT id, username FROM users WHERE role = 'ADMIN' LIMIT 1"
  );
  adminToken = token(admin.rows[0].id, admin.rows[0].username, 'ADMIN');

  await pool.query('DELETE FROM users WHERE username = $1', ['inbox-test-maintainer']);
  const created = await pool.query<{ id: number; username: string }>(
    `INSERT INTO users (username, email, password_hash, role, must_change_password)
     VALUES ($1, $2, $3, 'MAINTAINER', FALSE) RETURNING id, username`,
    ['inbox-test-maintainer', 'inbox-test@example.com', await bcrypt.hash('irrelevant', 10)]
  );
  maintainerId = created.rows[0].id;
  maintainerToken = token(maintainerId, created.rows[0].username, 'MAINTAINER');
  await pool.query(
    `INSERT INTO maintainer_subsystem (user_id, subsystem_id)
     SELECT $1, subsystem_id FROM junction_subsystem WHERE junction_id = $2`,
    [maintainerId, t01]
  );
  scopedViewer = { ...scopedViewer, id: maintainerId, junctionIds: [t01] };
});

beforeEach(async () => {
  await pool.query('DELETE FROM inbox_read');
  await pool.query('UPDATE alerts SET incident_id = NULL, muted = FALSE');
  await pool.query('DELETE FROM alerts');
  await pool.query('DELETE FROM suggestion');
  await pool.query('DELETE FROM incident');
  await pool.query('DELETE FROM briefing');
  await pool.query('DELETE FROM ai_decision');
  await pool.query('DELETE FROM ai_applied');
});

afterAll(async () => {
  releaseDbLock();
  await pool.query('DELETE FROM maintainer_subsystem WHERE user_id = $1', [maintainerId]);
  await pool.query('DELETE FROM users WHERE id = $1', [maintainerId]);
  await pool.end();
});

async function seed(): Promise<{ suggestionId: string; incidentId: string }> {
  const suggestion = await InboxModel.upsertSuggestion({
    key: 'test:timing',
    kind: 'timing',
    junctionIds: [t01],
    title: 'More green at T01',
    why: ['Queue 14 on the north approach'],
    action: { thru: 50 },
    safety: { ok: true, text: 'inside the limits' },
    confidence: 0.8,
    risk: 'low',
    source: 'analyser',
    expiresAt: null,
  });

  const incident = await InboxModel.upsertIncident({
    key: 'test:incident',
    kind: 'junction',
    title: 'Several alerts at T01',
    severity: 'warning',
    rules: ['long_wait'],
    junctionIds: [t01],
    analysis: 'Three long-wait alerts in fifteen minutes.',
    confidence: 0.7,
    steps: ['Look at the desk'],
  });

  // Two alerts at T01, one of them muted into the incident, and one at T02.
  await pool.query(
    `INSERT INTO alerts (junction_id, rule, severity, title, detail, state, opened_at, muted, incident_id)
     VALUES ($1,'long_wait','warning','Long wait at T01','d','open', NOW() - INTERVAL '5 minutes', FALSE, NULL),
            ($1,'detector_fault','critical','Detector fault at T01','d','open', NOW() - INTERVAL '4 minutes', TRUE, $2),
            ($3,'long_wait','warning','Long wait at T02','d','open', NOW() - INTERVAL '3 minutes', FALSE, NULL)`,
    [t01, incident.id, t02]
  );

  return { suggestionId: suggestion.id, incidentId: incident.id };
}

describe('the merged inbox list', () => {
  it('puts the waiting suggestion in needs-you and keeps muted alerts out of the other folders', async () => {
    await seed();

    const need = await InboxListModel.list({
      viewer: adminViewer,
      folder: 'need',
      query: '',
      cursor: 0,
      limit: 20,
      read: noRead,
    });
    expect(need.items.map((item) => item.kind).sort()).toEqual(['incident', 'suggestion']);
    expect(need.items.find((item) => item.kind === 'suggestion')?.state).toBe('needs-approval');

    const all = await InboxListModel.list({
      viewer: adminViewer,
      folder: 'all',
      query: '',
      cursor: 0,
      limit: 20,
      read: noRead,
    });
    // The unmuted alert at T01 and the one at T02, the incident and the
    // suggestion — but not the muted one, which is summarised instead.
    expect(all.items.map((item) => item.id)).toHaveLength(4);
    expect(all.items.some((item) => item.muted)).toBe(false);
    expect(all.muted).toMatchObject({ count: 1, incidentTitle: 'Several alerts at T01' });

    const alerts = await InboxListModel.list({
      viewer: adminViewer,
      folder: 'alert',
      query: '',
      cursor: 0,
      limit: 20,
      read: noRead,
    });
    expect(alerts.items).toHaveLength(3);
    expect(alerts.items.filter((item) => item.muted)).toHaveLength(1);
    expect(alerts.muted).toBeNull();
  });

  it('searches across the title, the preview and the junction codes', async () => {
    await seed();
    const found = await InboxListModel.list({
      viewer: adminViewer,
      folder: 'all',
      query: 't02',
      cursor: 0,
      limit: 20,
      read: noRead,
    });
    expect(found.items).toHaveLength(1);
    expect(found.items[0].junctions).toEqual(['T02']);
  });

  it('counts the folders and the unread items', async () => {
    await seed();
    const counts = await InboxListModel.counts(adminViewer);
    // The waiting suggestion and the open incident both need an administrator.
    expect(counts.needsYou).toBe(2);
    expect(counts.total.suggestion).toBe(1);
    expect(counts.total.incident).toBe(1);
    expect(counts.total.alert).toBe(3);
    expect(counts.total.need).toBe(2);
    // The muted alert is not counted in "all", so all = 1 + 1 + 2.
    expect(counts.total.all).toBe(4);
    expect(counts.unread.need).toBe(2);
    expect(counts.next?.title).toBe('More green at T01');
  });

  it('shows a maintainer only their own junctions', async () => {
    await seed();
    const scoped = await InboxListModel.list({
      viewer: scopedViewer,
      folder: 'all',
      query: '',
      cursor: 0,
      limit: 20,
      read: noRead,
    });
    expect(scoped.items.every((item) => item.junctions.every((code) => code === 'T01'))).toBe(true);
    expect(scoped.items.some((item) => item.junctions.includes('T02'))).toBe(false);

    const counts = await InboxListModel.counts(scopedViewer);
    expect(counts.total.alert).toBe(2);
  });

  it('hides an item that touches a junction outside the caller’s scope', async () => {
    const { suggestionId } = await seed();
    // The same suggestion, now also touching T02, which this maintainer does
    // not control.
    await pool.query('UPDATE suggestion SET junction_ids = $2 WHERE id = $1', [
      suggestionId,
      [t01, t02],
    ]);

    const scoped = await InboxListModel.list({
      viewer: scopedViewer,
      folder: 'need',
      query: '',
      cursor: 0,
      limit: 20,
      read: noRead,
    });
    expect(scoped.items.some((item) => item.kind === 'suggestion')).toBe(false);

    // A network-wide item touches no junction at all, so it is not theirs either.
    await pool.query("UPDATE suggestion SET junction_ids = '{}' WHERE id = $1", [suggestionId]);
    const networkWide = await InboxListModel.list({
      viewer: scopedViewer,
      folder: 'need',
      query: '',
      cursor: 0,
      limit: 20,
      read: noRead,
    });
    expect(networkWide.items.some((item) => item.kind === 'suggestion')).toBe(false);
  });

  it('hides a snoozed suggestion until its hour has passed', async () => {
    const { suggestionId } = await seed();
    await InboxModel.snoozeSuggestion(suggestionId, 1, 60);

    const hidden = await InboxListModel.list({
      viewer: adminViewer,
      folder: 'need',
      query: '',
      cursor: 0,
      limit: 20,
      read: noRead,
    });
    expect(hidden.items.some((item) => item.kind === 'suggestion')).toBe(false);

    // Once the hour has passed it is waiting again, with no job to run.
    await pool.query(
      "UPDATE suggestion SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1",
      [suggestionId]
    );
    const back = await InboxListModel.list({
      viewer: adminViewer,
      folder: 'need',
      query: '',
      cursor: 0,
      limit: 20,
      read: noRead,
    });
    const waiting = back.items.find((item) => item.kind === 'suggestion');
    expect(waiting?.state).toBe('needs-approval');
  });

  it('marks a page as read', async () => {
    await seed();
    const marked = await InboxListModel.markManyRead(1, [{ kind: 'suggestion', id: '1' }]);
    expect(marked).toBe(1);
    const read = await InboxModel.readSet(1);
    expect(read.has('suggestion:1')).toBe(true);
  });
});

describe('the inbox routes', () => {
  it('answers the merged list and the counts for an administrator', async () => {
    await seed();
    const list = await request(app)
      .get('/api/inbox?folder=need')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(list.status).toBe(200);
    // The waiting suggestion and the open incident are both an administrator's.
    expect(list.body.data.items).toHaveLength(2);

    const counts = await request(app)
      .get('/api/inbox/counts')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(counts.status).toBe(200);
    expect(counts.body.data.needsYou).toBe(2);
  });

  it('refuses an item outside the caller’s scope', async () => {
    await seed();
    // The maintainer holds T01's zone, which also holds T02; T03 is in another
    // zone entirely, so it is out of their scope.
    const rows = await pool.query<{ id: string }>(
      `INSERT INTO alerts (junction_id, rule, severity, title, detail, state)
       VALUES ($1, 'long_wait', 'warning', 'Long wait at T03', 'detail', 'open')
       RETURNING id`,
      [t03]
    );
    const res = await request(app)
      .get(`/api/inbox/item/alert/${rows.rows[0].id}`)
      .set('Authorization', `Bearer ${maintainerToken}`);
    expect(res.status).toBe(404);
  });

  it('only lets an administrator decide', async () => {
    const { suggestionId } = await seed();
    const res = await request(app)
      .post(`/api/inbox/suggestions/${suggestionId}/snooze`)
      .set('Authorization', `Bearer ${maintainerToken}`);
    expect(res.status).toBe(403);
  });
});
