import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app';
import { env } from '../src/config/env';
import { simServer } from '../src/engine/simServer';
import { MetricsModel } from '../src/models/metrics.model';
import type { JunctionDef } from '../src/models/junction.model';
import type { PhaseDurations } from '../src/models/phaseDuration.model';

/**
 * Security + integration tests for the analytics/history surfaces and the
 * snapshot-to-metrics ingestion path. All models are mocked so the suite
 * runs without PostgreSQL (same pattern as commands.test.ts).
 */
const fixtureStore = (() => {
  const CROSS: JunctionDef = {
    id: 'cross',
    code: 'J07',
    name: 'CENTRAL CROSS',
    shape: 'cross',
    legs: 4,
    leg_angles: [0, 90, 180, 270],
    leg_names: ['E', 'N', 'W', 'S'],
    leg_full: ['EAST', 'NORTH', 'WEST', 'SOUTH'],
    map_pos: { lat: 24.3683, lng: 88.5811 },
    geometry: {},
    phases: [],
    move_w: { L: 0.2, T: 0.5, R: 0.3, '*': 0 },
    created_at: new Date(0),
  };
  const ids = ['cross', 'round', 'y', 't', 'penta'];
  const all = ids.map((id) => ({ ...CROSS, id }));
  const DURS: PhaseDurations = {
    junction_id: 'cross',
    thru: 12,
    left: 8,
    yellow: 3,
    allred: 1,
    truck_share: 0.1,
    updated_at: new Date(0),
  };
  return { CROSS, all, DURS };
})();

jest.mock('../src/models/junction.model', () => ({
  JunctionModel: {
    getAll: jest.fn().mockImplementation(
      async () =>
        (
          globalThis as never as {
            __FIXTURES__: typeof fixtureStore;
          }
        ).__FIXTURES__.all
    ),
    getById: jest.fn().mockImplementation(async (id: string) => {
      const f = (globalThis as never as { __FIXTURES__: typeof fixtureStore }).__FIXTURES__;
      return f.all.find((j) => j.id === id) ?? null;
    }),
    upsert: jest.fn(),
    delete: jest.fn(),
  },
}));

jest.mock('../src/models/phaseDuration.model', () => ({
  PhaseDurationModel: {
    getAll: jest
      .fn()
      .mockImplementation(async () => [
        (globalThis as never as { __FIXTURES__: typeof fixtureStore }).__FIXTURES__.DURS,
      ]),
    getByJunctionId: jest.fn().mockResolvedValue(null),
    update: jest.fn(),
  },
}));

jest.mock('../src/models/metrics.model', () => ({
  MetricsModel: {
    insertSnapshot: jest.fn().mockResolvedValue(undefined),
    summary: jest.fn().mockResolvedValue({
      avgWait: 2.5,
      p95Queue: 9,
      peakQueue: 12,
      avgQueue: 4,
      samples: 100,
      served: 240,
      pedCalls: 3,
      preempts: 1,
    }),
    series: jest
      .fn()
      .mockResolvedValue([
        { t: '2026-11-24T10:00:00.000Z', avgWait: 2, p95Queue: 8, peakQueue: 10, samples: 20 },
      ]),
    byJunction: jest
      .fn()
      .mockResolvedValue([
        { junctionId: 'cross', samples: 100, avgWait: 2.5, p95Queue: 9, peakQueue: 12 },
      ]),
    list: jest.fn().mockImplementation(async (opts: { limit: number }) =>
      Array.from({ length: Math.min(opts.limit + 1, 3) }, (_, i) => ({
        id: i + 1,
        junction_id: 'cross',
        recorded_at: new Date('2026-11-24T10:00:00.000Z'),
        sim_t: i,
        phase: 0,
        interval: 'G',
        queues: [1, 2],
        queue_max: 2,
        queue_avg: 1.5,
        wait_avg: 2,
        wait_max: 5,
        served: 3,
        ped_active: false,
        preempt_active: false,
      }))
    ),
    listBucketed: jest.fn().mockResolvedValue([
      {
        id: 1,
        junction_id: 'cross',
        mode: 'actuated',
        recorded_at: new Date('2026-11-24T10:00:00.000Z'),
        sim_t: 0,
        phase: 0,
        interval: 'G',
        queues: [1, 2],
        queue_max: 2,
        queue_avg: 1.5,
        wait_avg: 2,
        wait_max: 5,
        served: 3,
        served_delta: 3,
        wait_interval: 2,
        ped_active: false,
        preempt_active: false,
        samples: 4,
      },
    ]),
    purgeOlderThan: jest.fn().mockResolvedValue(0),
  },
}));

(globalThis as never as { __FIXTURES__: typeof fixtureStore }).__FIXTURES__ = fixtureStore;

function makeToken(role: 'ADMIN' | 'VIEWER' = 'VIEWER'): string {
  return jwt.sign({ id: 1, username: 'testadmin', role }, env.JWT_SECRET, { expiresIn: '1h' });
}
const auth = (token: string) => `Bearer ${token}`;
const viewer = auth(makeToken('VIEWER'));

beforeAll(async () => {
  await simServer.initialize();
});

const protectedPaths = ['/api/analytics/summary', '/api/analytics/series', '/api/history'];

describe('authentication on analytics + history', () => {
  for (const path of protectedPaths) {
    it(`${path} rejects unauthenticated reads`, async () => {
      const res = await request(app).get(path);
      expect(res.status).toBe(401);
      expect(res.body.error).toBe('Authentication required');
    });

    it(`${path} accepts a VIEWER token`, async () => {
      const res = await request(app).get(path).set('Authorization', viewer);
      expect(res.status).toBe(200);
    });
  }
});

describe('GET /api/analytics/summary validation', () => {
  it('rejects an out-of-range window', async () => {
    const res = await request(app)
      .get('/api/analytics/summary?window=999y')
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('rejects unknown query keys (strict allowlist)', async () => {
    const res = await request(app)
      .get('/api/analytics/summary?window=1h&admin=true')
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('rejects SQL-shaped input in junction_id', async () => {
    const res = await request(app)
      .get("/api/analytics/summary?junction_id=cross'%20OR%201=1--")
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('returns 404 without echoing an unknown junction id', async () => {
    const res = await request(app)
      .get('/api/analytics/summary?junction_id=nope')
      .set('Authorization', viewer);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('nope');
  });

  it('returns only simulation metrics — no account data', async () => {
    const res = await request(app).get('/api/analytics/summary').set('Authorization', viewer);
    expect(res.status).toBe(200);
    expect(res.body.data.avgWait).toBe(2.5);
    expect(JSON.stringify(res.body)).not.toMatch(/password|token|email|jwt/i);
  });

  it('does not leak internal errors to the client', async () => {
    (MetricsModel.summary as jest.Mock).mockRejectedValueOnce(
      new Error('SECRET_DSN postgres://user:hunter2@db/internal')
    );
    const res = await request(app).get('/api/analytics/summary').set('Authorization', viewer);
    expect(res.status).toBe(500);
    expect(res.body.message).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('SECRET_DSN');
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
  });
});

describe('GET /api/analytics/series validation', () => {
  it('rejects an unlisted bucket size', async () => {
    const res = await request(app)
      .get('/api/analytics/series?bucket=999')
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('returns bounded trend data', async () => {
    const res = await request(app)
      .get('/api/analytics/series?window=24h&bucket=15')
      .set('Authorization', viewer);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.meta.bucketMinutes).toBe(15);
  });
});

describe('GET /api/history validation', () => {
  const iso = (ms: number) => new Date(ms).toISOString();

  it('rejects an oversized limit', async () => {
    const res = await request(app).get('/api/history?limit=10000').set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('rejects page 0', async () => {
    const res = await request(app).get('/api/history?page=0').set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('rejects a malformed timestamp', async () => {
    const res = await request(app).get('/api/history?from=not-a-date').set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('rejects inverted and over-long ranges', async () => {
    const now = Date.now();
    const inverted = await request(app)
      .get(`/api/history?from=${iso(now - 3600_000)}&to=${iso(now - 7200_000)}`)
      .set('Authorization', viewer);
    expect(inverted.status).toBe(400);

    const tooLong = await request(app)
      .get(`/api/history?from=${iso(now - 9 * 86400_000)}&to=${iso(now)}`)
      .set('Authorization', viewer);
    expect(tooLong.status).toBe(400);
  });

  it('rejects a future time range', async () => {
    const now = Date.now();
    const res = await request(app)
      .get(`/api/history?from=${iso(now + 3600_000)}&to=${iso(now + 7200_000)}`)
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('rejects unknown keys and SQL-shaped junction ids', async () => {
    const extra = await request(app)
      .get('/api/history?password=hunter2')
      .set('Authorization', viewer);
    expect(extra.status).toBe(400);

    const injection = await request(app)
      .get("/api/history?junction_id=cross'%3BDROP%20TABLE%20users--")
      .set('Authorization', viewer);
    expect(injection.status).toBe(400);
    expect(JSON.stringify(injection.body)).not.toMatch(/DROP|users/i);
  });

  it('paginates raw rows without account fields', async () => {
    // A window of the raw maximum or shorter is still served one row per
    // snapshot; anything longer is downsampled (the next test).
    const now = Date.now();
    const res = await request(app)
      .get(
        `/api/history?junction_id=cross&limit=2&page=1&from=${iso(now - 30 * 60_000)}&to=${iso(now)}`
      )
      .set('Authorization', viewer);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(2);
    expect(res.body.meta.hasMore).toBe(true);
    expect(res.body.meta.bucketed).toBe(false);
    expect(JSON.stringify(res.body)).not.toMatch(/password|token|email|jwt/i);
  });

  it('buckets a window longer than the raw maximum', async () => {
    const now = Date.now();
    const res = await request(app)
      .get(`/api/history?junction_id=cross&from=${iso(now - 2 * 3_600_000)}&to=${iso(now)}`)
      .set('Authorization', viewer);
    expect(res.status).toBe(200);
    expect(res.body.meta.bucketed).toBe(true);
    expect(res.body.meta.bucketSeconds).toBe(20);
    expect(res.body.meta.hasMore).toBe(false);
    expect(res.body.data[0]).toMatchObject({ interval: 'G', phase: 0, samples: 4 });
    expect(res.body.data[0].queues).toEqual([1, 2]);
    expect(MetricsModel.listBucketed).toHaveBeenCalledWith(
      expect.objectContaining({ junctionId: 'cross', bucketSeconds: 20 })
    );
  });
});
