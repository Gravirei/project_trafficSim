import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app';
import pool from '../src/config/db';
import { env } from '../src/config/env';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';
import {
  DOWNSAMPLED_POINTS,
  RAW_WINDOW_MAX_MINUTES,
  bucketSecondsFor,
} from '../src/lib/history/windows';

/**
 * A History window longer than the raw maximum comes back downsampled.
 *
 * Two hours of five-second snapshots is 1,440 rows and a page holds 500, so
 * the API buckets them into at most DOWNSAMPLED_POINTS points. A window of the
 * raw maximum or shorter is still served one row per snapshot.
 */

jest.setTimeout(120_000);

const USERNAME = 'history-downsample-viewer';
const EMAIL = 'history-downsample@example.com';
/** Junctions other suites write to and then clear; this one must not be one. */
const TAKEN = ['osm367872141', 'osm575992279', 'osm317589883', 'osm6320312599'];

/** Two hours, ending now, one snapshot every five seconds. */
const SPAN_MS = 2 * 3_600_000;
const SPACING_MS = 5_000;
const SNAPSHOTS = SPAN_MS / SPACING_MS;

let junctionId = '';
let viewer = '';

beforeAll(async () => {
  await acquireDbLock();

  const junctions = await pool.query<{ id: string }>('SELECT id FROM junction_def ORDER BY id');
  junctionId = junctions.rows.map((row) => row.id).find((id) => !TAKEN.includes(id)) ?? '';
  if (!junctionId) throw new Error('junction seed missing; run db:test:prepare');

  await pool.query('DELETE FROM users WHERE username = $1 OR email = $2', [USERNAME, EMAIL]);
  const user = await pool.query<{ id: number; username: string }>(
    `INSERT INTO users (username, email, password_hash, role, must_change_password)
     VALUES ($1, $2, 'x', 'MAINTAINER', FALSE) RETURNING id, username`,
    [USERNAME, EMAIL]
  );
  viewer = `Bearer ${jwt.sign(
    { id: user.rows[0].id, username: user.rows[0].username, role: 'MAINTAINER' },
    env.JWT_SECRET,
    { expiresIn: '1h' }
  )}`;

  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = $1', [junctionId]);
  await pool.query(
    `INSERT INTO metrics_snapshots
       (junction_id, recorded_at, mode, sim_t, phase, "interval", queues, queue_max, queue_avg,
        wait_avg, wait_max, served, served_delta, wait_interval)
     SELECT $1,
            $2::timestamptz - (($3::int - 1 - i) * $4::int) * INTERVAL '1 second',
            'actuated',
            i,
            i % 4,
            (ARRAY['G', 'Y', 'R', 'WALK'])[1 + (i % 4)],
            jsonb_build_array(i % 7, (i + 1) % 5, (i + 2) % 3, (i + 3) % 9),
            1 + (i % 7),
            (1 + (i % 7)) / 2.0,
            2 + (i % 5),
            5 + (i % 5),
            i * 3,
            3,
            2.50
       FROM generate_series(0, $3::int - 1) AS i`,
    [junctionId, new Date().toISOString(), SNAPSHOTS, SPACING_MS / 1000]
  );
});

afterAll(async () => {
  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = $1', [junctionId]);
  await pool.query('DELETE FROM users WHERE username = $1 OR email = $2', [USERNAME, EMAIL]);
  releaseDbLock();
  await pool.end();
});

const iso = (ms: number) => new Date(ms).toISOString();

describe('GET /api/history over a long window', () => {
  it('buckets two hours into at most the point budget', async () => {
    const now = Date.now();
    const res = await request(app)
      .get(`/api/history?junction_id=${junctionId}&from=${iso(now - SPAN_MS)}&to=${iso(now)}`)
      .set('Authorization', viewer);

    expect(res.status).toBe(200);
    expect(res.body.meta.bucketed).toBe(true);
    expect(res.body.meta.bucketSeconds).toBe(bucketSecondsFor(SPAN_MS / 60_000));
    expect(res.body.meta.count).toBe(res.body.data.length);
    // 1,440 snapshots went in; what comes back fits the budget.
    expect(res.body.data.length).toBeLessThanOrEqual(DOWNSAMPLED_POINTS);
    expect(res.body.data.length).toBeGreaterThan(300);

    for (const point of res.body.data) {
      expect(Array.isArray(point.queues)).toBe(true);
      expect(point.queues).toHaveLength(4);
      expect(typeof point.phase).toBe('number');
      expect(['G', 'Y', 'R', 'WALK']).toContain(point.interval);
      expect(typeof point.mode).toBe('string');
      expect(point.samples).toBeGreaterThan(0);
    }
  });

  it('keeps the raw snapshots for a window up to the raw maximum', async () => {
    const now = Date.now();
    const res = await request(app)
      .get(
        `/api/history?junction_id=${junctionId}&from=${iso(
          now - RAW_WINDOW_MAX_MINUTES * 60_000
        )}&to=${iso(now)}&limit=500`
      )
      .set('Authorization', viewer);

    expect(res.status).toBe(200);
    expect(res.body.meta.bucketed).toBe(false);
    expect(res.body.meta.bucketSeconds).toBe(0);
    expect(res.body.data.length).toBeGreaterThan(300);
    expect(res.body.data[0].samples).toBeUndefined();
    expect(res.body.data[0].queues).toHaveLength(4);
  });
});
