import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app';
import pool from '../src/config/db';
import { env } from '../src/config/env';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * A reader's own language and theme.
 *
 * The route takes no id, so the only row it can reach is the caller's; these
 * tests hold that line with a second account that must never change.
 */

jest.setTimeout(900_000);

const MINE = 'prefs-test-mine';
const THEIRS = 'prefs-test-theirs';

let mineId = 0;
let theirsId = 0;
let mineToken = '';
let theirsToken = '';

const tokenFor = (id: number, username: string, role: string): string =>
  jwt.sign({ id, username, role, tv: 0 }, env.JWT_SECRET, { expiresIn: '1h' });

beforeAll(async () => {
  await acquireDbLock();
  await pool.query('DELETE FROM users WHERE username = ANY($1)', [[MINE, THEIRS]]);

  const inserted = await pool.query<{ id: number; username: string }>(
    `INSERT INTO users (username, password_hash, role, full_name)
     VALUES ($1, 'x', 'MAINTAINER', 'Mine'), ($2, 'x', 'MAINTAINER', 'Theirs')
     RETURNING id, username`,
    [MINE, THEIRS]
  );
  mineId = inserted.rows.find((row) => row.username === MINE)!.id;
  theirsId = inserted.rows.find((row) => row.username === THEIRS)!.id;
  mineToken = tokenFor(mineId, MINE, 'MAINTAINER');
  theirsToken = tokenFor(theirsId, THEIRS, 'MAINTAINER');
});

afterAll(async () => {
  await pool.query('DELETE FROM users WHERE username = ANY($1)', [[MINE, THEIRS]]);
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  await pool.query('UPDATE users SET locale = NULL, theme = NULL WHERE id = ANY($1)', [
    [mineId, theirsId],
  ]);
});

describe('reading the saved preferences', () => {
  it('answers with nothing saved before the first choice', async () => {
    const res = await request(app)
      .get('/api/me/preferences')
      .set('Authorization', `Bearer ${mineToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ locale: null, theme: null });
  });

  it('needs a signed-in caller', async () => {
    const res = await request(app).get('/api/me/preferences');
    expect(res.status).toBe(401);
  });
});

describe('saving a preference', () => {
  it('writes only the caller’s row', async () => {
    const res = await request(app)
      .patch('/api/me/preferences')
      .set('Authorization', `Bearer ${mineToken}`)
      .send({ locale: 'ko', theme: 'system' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ locale: 'ko', theme: 'system' });

    const rows = await pool.query<{ id: number; locale: string | null; theme: string | null }>(
      'SELECT id, locale, theme FROM users WHERE id = ANY($1) ORDER BY id',
      [[mineId, theirsId]]
    );
    const mine = rows.rows.find((row) => row.id === mineId)!;
    const theirs = rows.rows.find((row) => row.id === theirsId)!;
    expect(mine).toMatchObject({ locale: 'ko', theme: 'system' });
    expect(theirs).toMatchObject({ locale: null, theme: null });
  });

  it('leaves the other setting alone when only one is named', async () => {
    await request(app)
      .patch('/api/me/preferences')
      .set('Authorization', `Bearer ${mineToken}`)
      .send({ locale: 'ja' });
    const res = await request(app)
      .patch('/api/me/preferences')
      .set('Authorization', `Bearer ${mineToken}`)
      .send({ theme: 'light' });
    expect(res.body.data).toEqual({ locale: 'ja', theme: 'light' });
  });

  it('refuses a value it does not know', async () => {
    for (const body of [
      { locale: 'fr' },
      { theme: 'sepia' },
      { locale: 'ko', userId: theirsId },
      { locale: 'ko', role: 'ADMIN' },
    ]) {
      const res = await request(app)
        .patch('/api/me/preferences')
        .set('Authorization', `Bearer ${mineToken}`)
        .send(body);
      expect(res.status).toBe(400);
    }

    const rows = await pool.query<{ locale: string | null; theme: string | null }>(
      'SELECT locale, theme FROM users WHERE id = $1',
      [mineId]
    );
    expect(rows.rows[0]).toEqual({ locale: null, theme: null });
  });

  it('keeps one account’s settings out of another’s answer', async () => {
    await request(app)
      .patch('/api/me/preferences')
      .set('Authorization', `Bearer ${theirsToken}`)
      .send({ locale: 'zh', theme: 'dark' });

    const mine = await request(app)
      .get('/api/me/preferences')
      .set('Authorization', `Bearer ${mineToken}`);
    expect(mine.body.data).toEqual({ locale: null, theme: null });

    const theirs = await request(app)
      .get('/api/me/preferences')
      .set('Authorization', `Bearer ${theirsToken}`);
    expect(theirs.body.data).toEqual({ locale: 'zh', theme: 'dark' });
  });
});
