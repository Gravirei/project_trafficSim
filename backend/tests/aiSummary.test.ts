import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app';
import pool from '../src/config/db';
import { env } from '../src/config/env';
import { computeDayFor, fillDay, summarize, backfill } from '../src/lib/ai/summary';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * Period summaries: the stored day matches the raw tables, a range that is
 * longer than the data says so, and switching period costs no model call.
 */

jest.setTimeout(120_000);

const DAY = '2026-12-08';
const LATER = '2026-12-09';

let adminToken = '';
let junctionId = '';

/** A handful of snapshots on one Dhaka day, with known deltas. */
async function seed(
  day: string,
  junction: string,
  rows: number,
  served: number,
  wait: number
): Promise<void> {
  for (let i = 0; i < rows; i += 1) {
    // 10:00 Dhaka and every 30 s after it.
    const at = new Date(new Date(`${day}T10:00:00+06:00`).getTime() + i * 30_000);
    await pool.query(
      `INSERT INTO metrics_snapshots (junction_id, recorded_at, sim_t, phase, interval, queues,
                                      queue_max, queue_avg, wait_avg, wait_max, served, mode,
                                      served_delta, wait_interval)
       VALUES ($1, $2, $3, 0, 'G', '[1,2]'::jsonb, $4, 1, 10, 20, 100, $5, $6, $7)`,
      [junction, at, i * 30, 5 + (i % 7), i % 2 === 0 ? 'actuated' : 'fixed', served, wait]
    );
  }
}

beforeAll(async () => {
  await acquireDbLock();
  const admin = await pool.query<{ id: number; username: string }>(
    "SELECT id, username FROM users WHERE role = 'ADMIN' LIMIT 1"
  );
  adminToken = jwt.sign(
    { id: admin.rows[0].id, username: admin.rows[0].username, role: 'ADMIN', tv: 0 },
    env.JWT_SECRET,
    { expiresIn: '1h' }
  );
  // A junction no other suite writes fixtures for.
  const junction = await pool.query<{ id: string }>(
    "SELECT id FROM junction_def WHERE code = 'T27'"
  );
  junctionId = junction.rows[0].id;
});

afterAll(async () => {
  await pool.query(
    `DELETE FROM metrics_snapshots
      WHERE junction_id = $1
        AND (recorded_at AT TIME ZONE 'Asia/Dhaka')::date IN ($2::date, $3::date)`,
    [junctionId, DAY, LATER]
  );
  await pool.query('DELETE FROM daily_summary WHERE junction_id = $1', [junctionId]);
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  // Only the two days this suite writes, so another suite's fixtures survive.
  await pool.query(
    `DELETE FROM metrics_snapshots
      WHERE junction_id = $1
        AND (recorded_at AT TIME ZONE 'Asia/Dhaka')::date IN ($2::date, $3::date)`,
    [junctionId, DAY, LATER]
  );
  await pool.query('DELETE FROM daily_summary WHERE junction_id = $1', [junctionId]);
});

describe('a stored day', () => {
  it('matches what the raw tables say', async () => {
    await seed(DAY, junctionId, 20, 12, 24.5);
    const direct = await computeDayFor(junctionId, DAY);
    expect(direct.served).toBe(240);
    expect(direct.waitWeighted).toBeCloseTo(24.5, 1);
    expect(direct.deltaSamples).toBe(20);
    expect(direct.modeMinutes.actuated).toBeGreaterThan(0);
    expect(direct.modeMinutes.fixed).toBeGreaterThan(0);

    await fillDay(DAY);
    const stored = await pool.query<{
      served: number;
      delta_samples: number;
      wait_weighted: string;
      samples: number;
    }>(
      'SELECT served, delta_samples, wait_weighted, samples FROM daily_summary WHERE junction_id = $1 AND day = $2::date',
      [junctionId, DAY]
    );
    expect(stored.rows[0].served).toBe(240);
    expect(stored.rows[0].delta_samples).toBe(20);
    expect(Number(stored.rows[0].wait_weighted)).toBeCloseTo(24.5, 1);
    expect(stored.rows[0].samples).toBe(20);
  });

  it('says there is no served figure when the snapshots carry no deltas', async () => {
    await pool.query(
      `INSERT INTO metrics_snapshots (junction_id, recorded_at, sim_t, phase, interval, queues,
                                      queue_max, queue_avg, wait_avg, wait_max, served, mode)
       VALUES ($1, $2, 0, 0, 'G', '[1]'::jsonb, 3, 1, 10, 20, 100, 'actuated')`,
      [junctionId, new Date(`${DAY}T10:00:00+06:00`)]
    );
    const row = await computeDayFor(junctionId, DAY);
    expect(row.served).toBeNull();
    expect(row.deltaSamples).toBe(0);
    expect(row.waitWeighted).toBeNull();
  });

  it('is written for every junction by the backfill', async () => {
    await seed(DAY, junctionId, 5, 10, 20);
    const result = await backfill(DAY, DAY);
    expect(result.days).toBe(1);
    expect(result.junctions).toBeGreaterThan(1);
    const stored = await pool.query<{ n: string }>(
      'SELECT COUNT(*)::text AS n FROM daily_summary WHERE day = $1::date',
      [DAY]
    );
    expect(Number(stored.rows[0].n)).toBe(result.junctions);
  });
});

describe('a period', () => {
  it('says when the data covers less than the period asked for', async () => {
    await seed(LATER, junctionId, 10, 12, 22);
    const week = await summarize({ preset: '7d', junctionIds: [junctionId] });
    expect(week.coverage.note).toMatch(/Data only starts on/);
    expect(week.seriesKind).toBe('daily');
    expect(week.series).toHaveLength(7);

    const month = await summarize({ preset: 'month', junctionIds: [junctionId] });
    expect(month.coverage.note).toMatch(/Data only starts on/);
  });

  it('reads today live, hour by hour', async () => {
    const today = await summarize({ preset: 'today', junctionIds: [junctionId] });
    expect(today.seriesKind).toBe('hourly');
    expect(today.range.from).toBe(today.range.to);
    expect(today.coverage.note).toBeNull();
  });

  it('gives the model facts and never a number of its own', async () => {
    await seed(LATER, junctionId, 10, 12, 22);
    // A finished day is read from the table the nightly job fills.
    await fillDay(LATER);
    const summary = await summarize({ preset: 'day', date: LATER, junctionIds: [junctionId] });
    expect(summary.kpis).toHaveLength(4);
    expect(summary.facts.worstJunction).not.toBeNull();
    expect(summary.facts.openAlerts).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(summary)).not.toMatch(/apiKey|api_key/);
  });
});

describe('the summary endpoint', () => {
  it('answers every preset without calling the model', async () => {
    const before = await pool.query<{ n: string }>('SELECT COUNT(*)::text AS n FROM ai_decision');

    for (const preset of ['today', '7d', 'month', 'day']) {
      const res = await request(app)
        .get(`/api/ai/summary?preset=${preset}${preset === 'day' ? '&date=2026-12-09' : ''}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(res.status).toBe(200);
      expect(res.body.data.kpis).toHaveLength(4);
    }

    const after = await pool.query<{ n: string }>('SELECT COUNT(*)::text AS n FROM ai_decision');
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it('needs a session', async () => {
    const res = await request(app).get('/api/ai/summary?preset=today');
    expect(res.status).toBe(401);
  });
});
