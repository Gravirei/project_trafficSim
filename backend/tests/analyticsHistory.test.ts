import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app';
import { env } from '../src/config/env';
import { auditRunner } from '../src/engine/auditRunner';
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
    map_pos: { x: 560, y: 360 },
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
    getAll: jest.fn().mockImplementation(async () => (globalThis as never as {
      __FIXTURES__: typeof fixtureStore;
    }).__FIXTURES__.all),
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
    getAll: jest.fn().mockImplementation(async () => [
      (globalThis as never as { __FIXTURES__: typeof fixtureStore }).__FIXTURES__.DURS,
    ]),
    getByJunctionId: jest.fn().mockResolvedValue(null),
    update: jest.fn(),
  },
}));

jest.mock('../src/models/eventLog.model', () => ({
  EventLogModel: {
    append: jest.fn().mockResolvedValue({ id: 1 }),
    getSince: jest.fn().mockResolvedValue([]),
    getRecent: jest.fn().mockResolvedValue([]),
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
    series: jest.fn().mockResolvedValue([
      { t: '2026-11-24T10:00:00.000Z', avgWait: 2, p95Queue: 8, peakQueue: 10, samples: 20 },
    ]),
    byJunction: jest.fn().mockResolvedValue([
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
      })),
    ),
    purgeOlderThan: jest.fn().mockResolvedValue(0),
  },
}));

(globalThis as never as { __FIXTURES__: typeof fixtureStore }).__FIXTURES__ = fixtureStore;

function makeToken(role: 'ADMIN' | 'VIEWER' = 'VIEWER'): string {
  return jwt.sign({ id: 1, username: 'testadmin', role }, env.JWT_SECRET, { expiresIn: '1h' });
}
const auth = (token: string) => `Bearer ${token}`;
const viewer = auth(makeToken('VIEWER'));

function validSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    junctionId: 'cross',
    simT: 12,
    phase: 0,
    interval: 'G',
    resting: false,
    pedPending: false,
    pedActive: false,
    preempt: null,
    queues: [1, 2, 3, 4],
    served: 10,
    waitAvg: 2.5,
    waitMax: 9,
    pushedAt: Date.now(),
    ...overrides,
  };
}

beforeAll(async () => {
  (auditRunner as unknown as { engines: Map<string, unknown> }).engines = new Map();
  await auditRunner.initialize();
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
      new Error('SECRET_DSN postgres://user:hunter2@db/internal'),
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
    const res = await request(app)
      .get('/api/history?from=not-a-date')
      .set('Authorization', viewer);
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
    const res = await request(app)
      .get('/api/history?junction_id=cross&limit=2&page=1')
      .set('Authorization', viewer);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(2);
    expect(res.body.meta.hasMore).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/password|token|email|jwt/i);
  });
});

describe('POST /api/commands/:id/snapshot ingestion security', () => {
  it('rejects unknown body keys', async () => {
    const res = await request(app)
      .post('/api/commands/cross/snapshot')
      .set('Authorization', viewer)
      .send(validSnapshot({ evil: 'DROP TABLE users' }));
    expect(res.status).toBe(400);
  });

  it('rejects an unbounded queues array', async () => {
    const res = await request(app)
      .post('/api/commands/cross/snapshot')
      .set('Authorization', viewer)
      .send(validSnapshot({ queues: Array.from({ length: 17 }, () => 1) }));
    expect(res.status).toBe(400);
  });

  it('rejects a mismatched junction id and invalid interval', async () => {
    const mismatch = await request(app)
      .post('/api/commands/cross/snapshot')
      .set('Authorization', viewer)
      .send(validSnapshot({ junctionId: 'round' }));
    expect(mismatch.status).toBe(400);

    const badInterval = await request(app)
      .post('/api/commands/cross/snapshot')
      .set('Authorization', viewer)
      .send(validSnapshot({ interval: 'X' }));
    expect(badInterval.status).toBe(400);
  });

  it('stores a validated snapshot with a DB-generated timestamp', async () => {
    (MetricsModel.insertSnapshot as jest.Mock).mockClear();
    const res = await request(app)
      .post('/api/commands/cross/snapshot')
      .set('Authorization', viewer)
      .send(validSnapshot());
    expect(res.status).toBe(200);
    expect(MetricsModel.insertSnapshot).toHaveBeenCalledTimes(1);
    const stored = (MetricsModel.insertSnapshot as jest.Mock).mock.calls[0][0];
    expect(stored).toMatchObject({
      junctionId: 'cross',
      interval: 'G',
      queues: [1, 2, 3, 4],
    });
    expect(stored).not.toHaveProperty('recorded_at');
    expect(stored).not.toHaveProperty('evil');
  });
});
