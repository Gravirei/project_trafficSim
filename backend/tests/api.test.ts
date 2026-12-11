import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import app from '../src/app';
import pool from '../src/config/db';
import { env } from '../src/config/env';

/**
 * REST endpoint integration tests.
 * Requires a running PostgreSQL instance (docker compose up -d in postgres-setup/).
 * Run: npm test
 */

function makeToken(id: number, username: string, role: string): string {
  return jwt.sign({ id, username, role }, env.JWT_SECRET, { expiresIn: '1h' });
}

const authHeader = (token: string) => `Bearer ${token}`;

// This suite runs against a real database, and the role now comes from the
// account rather than the token, so the maintainer has to be a real row.
// Its own address: the maintainer API suite invites someone with the old one.
const MAINTAINER_EMAIL = 'apitestmaint@example.com';
let maintainerToken = '';

beforeAll(async () => {
  await pool.query('DELETE FROM users WHERE email = $1', [MAINTAINER_EMAIL]);
  const created = await pool.query(
    `INSERT INTO users (username, email, password_hash, role, must_change_password)
     VALUES ($1, $2, $3, 'MAINTAINER', FALSE) RETURNING id, username`,
    ['apitestmaint', MAINTAINER_EMAIL, await bcrypt.hash('irrelevant', 10)]
  );
  maintainerToken = makeToken(created.rows[0].id, created.rows[0].username, 'MAINTAINER');
});

afterAll(async () => {
  await pool.query('DELETE FROM users WHERE email = $1', [MAINTAINER_EMAIL]);
  await pool.end();
});

describe('GET /api/health', () => {
  it('returns 200 with status ok', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.timestamp).toBeDefined();
  });
});

describe('GET /api/ready', () => {
  it('returns 200 or 503 depending on DB', async () => {
    const res = await request(app).get('/api/ready');
    expect([200, 503]).toContain(res.status);
  });
});

describe('GET /api/history', () => {
  it('returns 200 with data array when authenticated', async () => {
    const res = await request(app)
      .get('/api/history?limit=10')
      .set('Authorization', authHeader(maintainerToken));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });
});
