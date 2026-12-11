import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app';
import { env } from '../src/config/env';
import { AnalyticsModel } from '../src/models/analytics.model';
import { EventLogModel } from '../src/models/eventLog.model';

/**
 * The Analytics page's endpoints. Models are mocked so this suite runs without
 * PostgreSQL; the SQL itself is covered against a real database in
 * analyticsModel.test.ts.
 */

jest.mock('../src/models/junction.model', () => ({
  JunctionModel: {
    getAll: jest.fn().mockResolvedValue([]),
    getById: jest
      .fn()
      .mockImplementation(async (id: string) =>
        id === 'osm1' ? { id: 'osm1', code: 'T01', name: 'Greater Road' } : null
      ),
    upsert: jest.fn(),
    delete: jest.fn(),
  },
}));

jest.mock('../src/models/analytics.model', () => ({
  AnalyticsModel: {
    hasLegacyRows: jest.fn().mockResolvedValue(false),
    kpis: jest.fn().mockResolvedValue({
      avgWait: 12.5,
      avgQueue: 9.7,
      p95Queue: 21,
      peakQueue: 28,
      served: 2400,
      samples: 100,
      windowedSamples: 100,
      legacySamples: 0,
      modes: [{ mode: 'actuated', samples: 100 }],
    }),
    trend: jest.fn().mockResolvedValue([
      {
        t: '2026-12-10T09:00:00.000Z',
        avgWait: 12,
        avgQueue: 9,
        peakQueue: 20,
        throughput: 2400,
        samples: 20,
      },
    ]),
    heatmap: jest.fn().mockResolvedValue({ hours: [], cells: [] }),
    distributions: jest.fn().mockResolvedValue({ modeWait: [], queueHistogram: [] }),
    junctions: jest.fn().mockResolvedValue([]),
    alertsByHour: jest.fn().mockResolvedValue({ hours: [], rules: [], total: 0 }),
  },
}));

jest.mock('../src/models/eventLog.model', () => ({
  EventLogModel: {
    insertMany: jest.fn().mockResolvedValue(0),
    list: jest.fn().mockResolvedValue([]),
    restarts: jest.fn().mockResolvedValue(['2026-12-10T09:45:58.000Z']),
  },
}));

function makeToken(role: 'ADMIN' | 'VIEWER' = 'VIEWER'): string {
  return jwt.sign({ id: 1, username: 'testadmin', role }, env.JWT_SECRET, { expiresIn: '1h' });
}
const viewer = `Bearer ${makeToken('VIEWER')}`;

const PAGE_PATHS = [
  '/api/analytics/kpis',
  '/api/analytics/trend',
  '/api/analytics/heatmap',
  '/api/analytics/distributions',
  '/api/analytics/junctions',
  '/api/analytics/alerts',
];

beforeEach(() => {
  jest.clearAllMocks();
});

describe('authentication on the analytics page endpoints', () => {
  for (const path of PAGE_PATHS) {
    it(`${path} rejects unauthenticated reads`, async () => {
      const res = await request(app).get(path);
      expect(res.status).toBe(401);
    });

    it(`${path} accepts a VIEWER token`, async () => {
      const res = await request(app).get(path).set('Authorization', viewer);
      expect(res.status).toBe(200);
    });
  }
});

describe('the filter is a closed set', () => {
  it('accepts the 6h window the page offers', async () => {
    const res = await request(app)
      .get('/api/analytics/kpis?window=6h')
      .set('Authorization', viewer);
    expect(res.status).toBe(200);
  });

  it('keeps 15m for the callers that already use it', async () => {
    const res = await request(app)
      .get('/api/analytics/kpis?window=15m')
      .set('Authorization', viewer);
    expect(res.status).toBe(200);
  });

  it('rejects an out-of-range window', async () => {
    const res = await request(app)
      .get('/api/analytics/kpis?window=999y')
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('rejects an unknown control mode', async () => {
    const res = await request(app)
      .get('/api/analytics/kpis?modes=actuated,turbo')
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain('turbo');
  });

  it('accepts a comma-separated mode list', async () => {
    const res = await request(app)
      .get('/api/analytics/kpis?modes=actuated,fixed')
      .set('Authorization', viewer);
    expect(res.status).toBe(200);
    expect(AnalyticsModel.kpis).toHaveBeenCalledWith(
      expect.objectContaining({ modes: ['actuated', 'fixed'] })
    );
  });

  it('rejects unknown query keys', async () => {
    const res = await request(app)
      .get('/api/analytics/kpis?window=24h&admin=true')
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('rejects SQL-shaped input in junction_id', async () => {
    const res = await request(app)
      .get("/api/analytics/kpis?junction_id=cross'%20OR%201=1--")
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('returns 404 without echoing an unknown junction id', async () => {
    const res = await request(app)
      .get('/api/analytics/kpis?junction_id=nope')
      .set('Authorization', viewer);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('nope');
  });

  it('rejects a mode filter on alerts, which carry no mode', async () => {
    const res = await request(app)
      .get('/api/analytics/alerts?modes=actuated')
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
  });
});

describe('the page payloads', () => {
  it('reports throughput per hour alongside the raw count', async () => {
    const res = await request(app)
      .get('/api/analytics/kpis?window=1h')
      .set('Authorization', viewer);
    expect(res.status).toBe(200);
    // 2400 vehicles in a 60-minute window is 2400 per hour.
    expect(res.body.data.throughput).toBe(2400);
    expect(res.body.data.windowed).toBe(true);
  });

  it('picks the bucket size from the window', async () => {
    const cases: Array<[string, number]> = [
      ['1h', 1],
      ['6h', 5],
      ['24h', 60],
      ['7d', 60],
    ];
    for (const [window, bucket] of cases) {
      const res = await request(app)
        .get(`/api/analytics/trend?window=${window}`)
        .set('Authorization', viewer);
      expect(res.status).toBe(200);
      expect(res.body.meta.bucketMinutes).toBe(bucket);
      expect(AnalyticsModel.trend).toHaveBeenCalledWith(expect.anything(), bucket);
    }
  });

  it('returns the release and restart annotations with the trend', async () => {
    // The release list is fixed in the source, so the clock is pinned to a
    // moment whose 24-hour window contains it; left alone, this assertion
    // fails as soon as the day passes.
    jest.useFakeTimers({
      doNotFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate',
        'nextTick',
        'queueMicrotask',
        'performance',
        'hrtime',
      ],
    });
    jest.setSystemTime(new Date('2026-12-10T12:00:00Z'));
    try {
      const res = await request(app)
        .get('/api/analytics/trend?window=24h')
        .set('Authorization', viewer);
      expect(res.status).toBe(200);
      expect(res.body.data.annotations.restarts).toEqual(['2026-12-10T09:45:58.000Z']);
      expect(res.body.data.annotations.releases.map((r: { label: string }) => r.label)).toContain(
        'Adaptive cyclic control deployed'
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('leaves out a release that falls outside the window', async () => {
    const res = await request(app)
      .get('/api/analytics/trend?window=15m')
      .set('Authorization', viewer);
    expect(res.body.data.annotations.releases).toEqual([]);
  });

  it('returns only simulation metrics — no account data', async () => {
    const res = await request(app).get('/api/analytics/kpis').set('Authorization', viewer);
    expect(JSON.stringify(res.body)).not.toMatch(/password|token|email|jwt/i);
  });

  it('does not leak internal errors to the client', async () => {
    (AnalyticsModel.kpis as jest.Mock).mockRejectedValueOnce(
      new Error('SECRET_DSN postgres://user:hunter2@db/internal')
    );
    const res = await request(app).get('/api/analytics/kpis').set('Authorization', viewer);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('SECRET_DSN');
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
  });
});

describe('the event log model is wired to the trend annotations', () => {
  it('asks for the restarts in the requested window', async () => {
    await request(app).get('/api/analytics/trend?window=6h').set('Authorization', viewer);
    expect(EventLogModel.restarts).toHaveBeenCalledWith(
      expect.objectContaining({ junctionId: null })
    );
  });
});
