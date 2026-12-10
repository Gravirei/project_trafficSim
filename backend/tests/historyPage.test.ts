import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app';
import { env } from '../src/config/env';
import { HistoryModel } from '../src/models/history.model';

/**
 * The two History endpoints that are not the raw snapshot list. Models are
 * mocked so the suite runs without PostgreSQL; the SQL is covered against a
 * real database in historyModel.test.ts.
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

jest.mock('../src/models/metrics.model', () => ({
  MetricsModel: {
    list: jest.fn().mockResolvedValue([]),
    purgeOlderThan: jest.fn().mockResolvedValue(0),
  },
}));

jest.mock('../src/models/history.model', () => ({
  HistoryModel: {
    overview: jest
      .fn()
      .mockResolvedValue([
        { t: '2026-12-10T09:00:00.000Z', avgQueue: 9, avgWait: 12, samples: 60 },
      ]),
    events: jest.fn().mockResolvedValue([
      {
        kind: 'alert',
        id: '1',
        at: '2026-12-10T09:30:00.000Z',
        severity: 'critical',
        title: 'Detector fault at T01',
        detail: '1 of 3 detector loops report a fault.',
        rule: 'detector_fault',
        state: 'open',
        resolvedAt: null,
        tag: null,
      },
    ]),
  },
}));

function makeToken(role: 'ADMIN' | 'VIEWER' = 'VIEWER'): string {
  return jwt.sign({ id: 1, username: 'testadmin', role }, env.JWT_SECRET, { expiresIn: '1h' });
}
const viewer = `Bearer ${makeToken('VIEWER')}`;

beforeEach(() => {
  jest.clearAllMocks();
});

describe('authentication on the history page endpoints', () => {
  for (const path of ['/api/history/overview?junction_id=osm1', '/api/history/events']) {
    it(`${path} rejects unauthenticated reads`, async () => {
      expect((await request(app).get(path)).status).toBe(401);
    });

    it(`${path} accepts a VIEWER token`, async () => {
      const res = await request(app).get(path).set('Authorization', viewer);
      expect(res.status).toBe(200);
    });
  }
});

describe('GET /api/history/overview', () => {
  it('needs a junction', async () => {
    const res = await request(app).get('/api/history/overview').set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('returns 404 without echoing an unknown junction', async () => {
    const res = await request(app)
      .get('/api/history/overview?junction_id=nope')
      .set('Authorization', viewer);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('nope');
  });

  it('buckets in five minutes by default', async () => {
    const res = await request(app)
      .get('/api/history/overview?junction_id=osm1')
      .set('Authorization', viewer);
    expect(res.status).toBe(200);
    expect(res.body.meta.bucketMinutes).toBe(5);
    expect(HistoryModel.overview).toHaveBeenCalledWith(
      expect.objectContaining({ bucketSeconds: 300 })
    );
  });

  it('rejects a span longer than the retention window', async () => {
    const res = await request(app)
      .get('/api/history/overview?junction_id=osm1&hours=999')
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('rejects unknown query keys', async () => {
    const res = await request(app)
      .get('/api/history/overview?junction_id=osm1&admin=true')
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('rejects SQL-shaped input in junction_id', async () => {
    const res = await request(app)
      .get("/api/history/overview?junction_id=cross'%20OR%201=1--")
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
  });
});

describe('GET /api/history/events', () => {
  it('merges alerts and controller events', async () => {
    const res = await request(app)
      .get('/api/history/events?junction_id=osm1')
      .set('Authorization', viewer);
    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({ kind: 'alert', severity: 'critical' });
  });

  it('defaults to the last day', async () => {
    await request(app).get('/api/history/events?junction_id=osm1').set('Authorization', viewer);
    const call = (HistoryModel.events as jest.Mock).mock.calls[0][0];
    expect(call.to.getTime() - call.from.getTime()).toBeCloseTo(24 * 3_600_000, -3);
  });

  it('rejects an inverted range', async () => {
    const now = Date.now();
    const res = await request(app)
      .get(
        `/api/history/events?from=${new Date(now - 3600_000).toISOString()}&to=${new Date(now - 7200_000).toISOString()}`
      )
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('rejects a future range', async () => {
    const now = Date.now();
    const res = await request(app)
      .get(
        `/api/history/events?from=${new Date(now + 3600_000).toISOString()}&to=${new Date(now + 7200_000).toISOString()}`
      )
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('rejects an oversized limit', async () => {
    const res = await request(app)
      .get('/api/history/events?limit=10000')
      .set('Authorization', viewer);
    expect(res.status).toBe(400);
  });

  it('returns only event data — no account data', async () => {
    const res = await request(app)
      .get('/api/history/events?junction_id=osm1')
      .set('Authorization', viewer);
    expect(JSON.stringify(res.body)).not.toMatch(/password|token|email|jwt/i);
  });
});
