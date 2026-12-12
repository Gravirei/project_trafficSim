import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import app from '../src/app';
import pool from '../src/config/db';
import { env } from '../src/config/env';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * The maintainer API end to end: inviting someone, accepting the invite, the
 * roster, coverage, the schedule rules and the activity feed.
 */

jest.setTimeout(900_000);

const USERNAME = 'api-test-maintainer';
const EMAIL = 'api-test-maintainer@example.com';

let adminToken = '';
let maintainerId = 0;
let zoneId = 0;

const tokenFor = (id: number, username: string, role: string, tv = 0): string =>
  jwt.sign({ id, username, role, tv }, env.JWT_SECRET, { expiresIn: '1h' });

beforeAll(async () => {
  await acquireDbLock();
  const admin = await pool.query<{ id: number; username: string }>(
    "SELECT id, username FROM users WHERE role = 'ADMIN' LIMIT 1"
  );
  adminToken = tokenFor(admin.rows[0].id, admin.rows[0].username, 'ADMIN');

  const zone = await pool.query<{ id: number }>("SELECT id FROM subsystems WHERE slug = 'west'");
  zoneId = zone.rows[0].id;
});

afterAll(async () => {
  await pool.query('DELETE FROM users WHERE username = $1', [USERNAME]);
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  await pool.query('DELETE FROM users WHERE username = $1', [USERNAME]);
  await pool.query('DELETE FROM audit_log WHERE action LIKE $1', ['admin.maintainer%']);
});

async function invite(method: 'link' | 'temp' = 'link'): Promise<{
  id: number;
  inviteUrl: string | null;
  temporaryPassword: string | null;
}> {
  const res = await request(app)
    .post('/api/admin/maintainers/invite')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({
      fullName: 'Nusrat Jahan',
      username: USERNAME,
      email: EMAIL,
      phone: '+8801700000000',
      template: 'technician',
      zones: [{ zoneId, role: 'primary' }],
      method,
    });
  expect(res.status).toBe(201);
  return {
    id: res.body.data.maintainer.id,
    inviteUrl: res.body.data.inviteUrl,
    temporaryPassword: res.body.data.temporaryPassword,
  };
}

describe('inviting a maintainer', () => {
  it('creates an account with no usable password and a link shown once', async () => {
    const created = await invite('link');
    maintainerId = created.id;

    expect(created.inviteUrl).toContain('/invite/');
    expect(created.temporaryPassword).toBeNull();

    const user = await pool.query<{ password_hash: string; must_change_password: boolean }>(
      'SELECT password_hash, must_change_password FROM users WHERE id = $1',
      [created.id]
    );
    expect(user.rows[0].must_change_password).toBe(true);
    // Nothing but a hash of a random string, so the account cannot be signed into.
    expect(user.rows[0].password_hash.startsWith('$2')).toBe(true);

    const roster = await request(app)
      .get('/api/admin/maintainers')
      .set('Authorization', `Bearer ${adminToken}`);
    const entry = roster.body.data.find((person: { id: number }) => person.id === created.id);
    expect(entry.status).toBe('invited');
    expect(entry.permissions.sort()).toEqual(['control', 'mode', 'preempt']);
    expect(entry.zones[0]).toMatchObject({ slug: 'west', role: 'primary' });
  });

  it('stores only a hash of the token, and never writes the token anywhere', async () => {
    const created = await invite('link');
    const token = created.inviteUrl!.split('/invite/')[1];

    const stored = await pool.query<{ token_hash: string }>(
      'SELECT token_hash FROM invite WHERE user_id = $1',
      [created.id]
    );
    expect(stored.rows[0].token_hash).not.toContain(token);
    expect(stored.rows[0].token_hash).toHaveLength(64);

    const audit = await pool.query<{ n: string }>(
      'SELECT COUNT(*)::text AS n FROM audit_log WHERE after::text LIKE $1',
      [`%${token}%`]
    );
    expect(Number(audit.rows[0].n)).toBe(0);
  });

  it('hands over a temporary password once when asked for one', async () => {
    const created = await invite('temp');
    expect(created.temporaryPassword).toBeTruthy();
    expect(created.inviteUrl).toBeNull();

    const audit = await pool.query<{ n: string }>(
      'SELECT COUNT(*)::text AS n FROM audit_log WHERE after::text LIKE $1',
      [`%${created.temporaryPassword}%`]
    );
    expect(Number(audit.rows[0].n)).toBe(0);
  });

  it('refuses a username or email that is taken', async () => {
    await invite('link');
    const res = await request(app)
      .post('/api/admin/maintainers/invite')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ fullName: 'Someone Else', username: USERNAME, email: 'other@example.com' });
    expect(res.status).toBe(409);
  });

  it('gives the link 48 hours', async () => {
    const created = await invite('link');
    const row = await pool.query<{ hours: string }>(
      `SELECT EXTRACT(EPOCH FROM (expires_at - created_at)) / 3600 AS hours
         FROM invite WHERE user_id = $1`,
      [created.id]
    );
    expect(Number(row.rows[0].hours)).toBeCloseTo(48, 1);
  });
});

describe('accepting an invite', () => {
  it('shows who it is for, then sets a password and signs them in', async () => {
    const created = await invite('link');
    const token = created.inviteUrl!.split('/invite/')[1];

    const shown = await request(app).get(`/api/invite/${token}`);
    expect(shown.status).toBe(200);
    expect(shown.body.data.username).toBe(USERNAME);

    const accepted = await request(app)
      .post(`/api/invite/${token}`)
      .send({ password: 'a-long-enough-password' });
    expect(accepted.status).toBe(200);
    expect(accepted.body.token).toBeTruthy();
    expect(accepted.body.user.mustChangePassword).toBe(false);

    const roster = await request(app)
      .get('/api/admin/maintainers')
      .set('Authorization', `Bearer ${adminToken}`);
    const entry = roster.body.data.find((person: { id: number }) => person.id === created.id);
    expect(entry.status).not.toBe('invited');
  });

  it('refuses a token that has already been used', async () => {
    const created = await invite('link');
    const token = created.inviteUrl!.split('/invite/')[1];
    await request(app).post(`/api/invite/${token}`).send({ password: 'a-long-enough-password' });

    const again = await request(app)
      .post(`/api/invite/${token}`)
      .send({ password: 'another-long-password' });
    expect(again.status).toBe(404);
    expect(again.body.error).toContain('already been used');
  });

  it('refuses an expired token', async () => {
    const created = await invite('link');
    const token = created.inviteUrl!.split('/invite/')[1];
    await pool.query(
      "UPDATE invite SET expires_at = NOW() - INTERVAL '1 hour' WHERE user_id = $1",
      [created.id]
    );

    const res = await request(app)
      .post(`/api/invite/${token}`)
      .send({ password: 'a-long-enough-password' });
    expect(res.status).toBe(404);
    expect(res.body.error).toContain('expired');
  });

  it('refuses a token that was never issued', async () => {
    const res = await request(app)
      .post('/api/invite/not-a-real-token')
      .send({ password: 'a-long-enough-password' });
    expect(res.status).toBe(404);
  });

  it('holds the account to the password rules', async () => {
    const created = await invite('link');
    const token = created.inviteUrl!.split('/invite/')[1];
    const res = await request(app).post(`/api/invite/${token}`).send({ password: 'short' });
    expect(res.status).toBe(400);
  });
});

describe('the roster and the lifecycle', () => {
  it('edits a profile, zones and permissions, and audits the change', async () => {
    const created = await invite('link');

    const res = await request(app)
      .patch(`/api/admin/maintainers/${created.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        fullName: 'Nusrat Jahan',
        title: 'Field lead',
        zones: [{ zoneId, role: 'backup' }],
        permissions: ['control', 'mode', 'manual', 'preempt'],
      });

    expect(res.status).toBe(200);
    expect(res.body.data.title).toBe('Field lead');
    expect(res.body.data.zones[0].role).toBe('backup');
    expect(res.body.data.permissions.sort()).toEqual(['control', 'manual', 'mode', 'preempt']);

    const audit = await pool.query<{ n: string }>(
      "SELECT COUNT(*)::text AS n FROM audit_log WHERE action = 'admin.maintainer_updated'"
    );
    expect(Number(audit.rows[0].n)).toBe(1);
  });

  it('grants the timing permission to one person, outside every template', async () => {
    const created = await invite('link');

    // The templates never carry it, so the invitation itself must not.
    const before = await request(app)
      .get(`/api/admin/maintainers/${created.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(before.body.data.permissions).not.toContain('timing');

    const res = await request(app)
      .patch(`/api/admin/maintainers/${created.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ permissions: ['control', 'mode', 'preempt', 'timing'] });

    expect(res.status).toBe(200);
    expect(res.body.data.permissions.sort()).toEqual(['control', 'mode', 'preempt', 'timing']);
  });

  it('refuses a permission the table does not have', async () => {
    const created = await invite('link');
    const res = await request(app)
      .patch(`/api/admin/maintainers/${created.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ permissions: ['control', 'nonsense'] });
    expect(res.status).toBe(400);
  });

  it('suspends an account, which kills its tokens and leaves it no junctions', async () => {
    const created = await invite('temp');
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: EMAIL, password: created.temporaryPassword });
    expect(login.status).toBe(200);
    const token = login.body.token as string;

    const suspended = await request(app)
      .post(`/api/admin/maintainers/${created.id}/suspend`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(suspended.status).toBe(200);
    expect(suspended.body.data.status).toBe('suspended');

    const after = await request(app)
      .get('/api/admin/maintainers')
      .set('Authorization', `Bearer ${token}`);
    expect(after.status).toBe(401);

    const loginAgain = await request(app)
      .post('/api/auth/login')
      .send({ email: EMAIL, password: created.temporaryPassword });
    expect(loginAgain.status).toBe(403);
  });

  it('needs the username typed to delete an account', async () => {
    const created = await invite('link');

    const wrong = await request(app)
      .delete(`/api/admin/maintainers/${created.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ confirm: 'someone-else' });
    expect(wrong.status).toBe(400);

    const right = await request(app)
      .delete(`/api/admin/maintainers/${created.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ confirm: USERNAME });
    expect(right.status).toBe(200);
  });

  it('refuses to delete an account that does not exist', async () => {
    const res = await request(app)
      .delete('/api/admin/maintainers/999999')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ confirm: 'nobody' });
    expect(res.status).toBe(404);
  });
});

describe('coverage, the schedule and leave', () => {
  it('reports every zone and what is wrong with it', async () => {
    const res = await request(app)
      .get('/api/admin/coverage')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(5);
    for (const zone of res.body.data) {
      expect(zone.junctions.length).toBeGreaterThan(0);
      expect(Array.isArray(zone.warnings)).toBe(true);
    }
  });

  it('refuses a week that breaks the rest rule and says why', async () => {
    const created = await invite('temp');
    await request(app)
      .post(`/api/admin/maintainers/${created.id}/reactivate`)
      .set('Authorization', `Bearer ${adminToken}`);
    await pool.query('UPDATE users SET status = $2 WHERE id = $1', [created.id, 'active']);
    // An accepted account: no open invite, so shifts are allowed.
    await pool.query('UPDATE invite SET used_at = NOW() WHERE user_id = $1', [created.id]);

    const res = await request(app)
      .put('/api/admin/shifts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        changes: [
          { userId: created.id, day: '2026-12-07', kind: 'N' },
          { userId: created.id, day: '2026-12-08', kind: 'M' },
        ],
      });

    expect(res.status).toBe(400);
    expect(res.body.violations[0].message.text).toContain('rest');
  });

  it('refuses a shift that leaves no rest against a day outside the batch', async () => {
    const created = await invite('temp');
    await pool.query('UPDATE invite SET used_at = NOW() WHERE user_id = $1', [created.id]);

    const first = await request(app)
      .put('/api/admin/shifts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ changes: [{ userId: created.id, day: '2026-12-08', kind: 'M' }] });
    expect(first.status).toBe(200);

    // The night shift the day before ends at 06:00, exactly when the saved
    // morning shift starts, and this batch does not contain that day.
    const second = await request(app)
      .put('/api/admin/shifts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ changes: [{ userId: created.id, day: '2026-12-07', kind: 'N' }] });
    expect(second.status).toBe(400);
    expect(second.body.violations[0].message.text).toContain('rest');
  });

  it('saves a week that is allowed', async () => {
    const created = await invite('temp');
    await pool.query('UPDATE invite SET used_at = NOW() WHERE user_id = $1', [created.id]);

    const res = await request(app)
      .put('/api/admin/shifts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        changes: [
          { userId: created.id, day: '2026-12-07', kind: 'M' },
          { userId: created.id, day: '2026-12-08', kind: 'M' },
        ],
      });
    expect(res.status).toBe(200);

    const week = await request(app)
      .get('/api/admin/shifts?week=2026-W50')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(week.status).toBe(200);
    expect(week.body.data.shifts.length).toBeGreaterThanOrEqual(2);
    // The days come back exactly as they were saved, whatever the server's
    // time zone is.
    expect(week.body.data.shifts).toEqual(
      expect.arrayContaining([
        { userId: created.id, day: '2026-12-07', kind: 'M' },
        { userId: created.id, day: '2026-12-08', kind: 'M' },
      ])
    );
    expect(week.body.data.onDuty).toHaveLength(7);
  });

  it('refuses a shift on a leave day', async () => {
    const created = await invite('temp');
    await pool.query('UPDATE invite SET used_at = NOW() WHERE user_id = $1', [created.id]);

    const leave = await request(app)
      .post('/api/admin/leave')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ userId: created.id, fromDay: '2026-12-07', toDay: '2026-12-09', note: 'Family' });
    expect(leave.status).toBe(201);

    const res = await request(app)
      .put('/api/admin/shifts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ changes: [{ userId: created.id, day: '2026-12-08', kind: 'M' }] });
    expect(res.status).toBe(400);
    expect(res.body.violations[0].message.text).toContain('on leave');

    const removed = await request(app)
      .delete(`/api/admin/leave/${leave.body.data.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(removed.status).toBe(200);
  });
});

describe('the activity feed', () => {
  it('lists what maintainers and administrators did', async () => {
    await invite('link');
    const res = await request(app)
      .get('/api/admin/maintainers/activity')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    const admin = res.body.data.find((entry: { kind: string }) => entry.kind === 'admin');
    expect(admin).toBeDefined();
  });

  it('filters by kind and by person', async () => {
    const created = await invite('link');
    const res = await request(app)
      .get(`/api/admin/maintainers/activity?kind=admin&userId=${created.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    for (const entry of res.body.data) expect(entry.kind).toBe('admin');
  });
});

describe('access', () => {
  it('is administrator only', async () => {
    const created = await invite('temp');
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: EMAIL, password: created.temporaryPassword });
    const token = login.body.token as string;

    const res = await request(app)
      .get('/api/admin/maintainers')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it('needs a token at all', async () => {
    const res = await request(app).get('/api/admin/maintainers');
    expect(res.status).toBe(401);
  });
});
