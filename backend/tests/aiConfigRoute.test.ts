import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app';
import { env } from '../src/config/env';
import { AiModel } from '../src/models/ai.model';
import { emergencyStop } from '../src/lib/ai/emergencyStop';
import { chat } from '../src/lib/ai/provider';

/**
 * The AI control routes. The model is mocked so the suite runs without a
 * provider; the configuration itself is covered against a real database in
 * aiConfigModel.test.ts.
 */

jest.mock('../src/models/user.model', () => ({
  UserModel: {
    // The token carries the id; the role comes from the account, as it does in
    // production, so a maintainer token cannot pretend to be an administrator.
    findById: jest.fn().mockImplementation(async (id: number) => ({
      id,
      username: id === 1 ? 'admin' : 'maint',
      role: id === 1 ? 'ADMIN' : 'MAINTAINER',
      must_change_password: false,
      password_changed_at: new Date(0),
    })),
  },
}));

jest.mock('../src/lib/access', () => ({
  controllableJunctionIds: jest.fn().mockResolvedValue(null),
  canControlJunction: jest.fn().mockResolvedValue(true),
  passwordChangedSecond: (value: Date | string) => Math.floor(new Date(value).getTime() / 1000),
}));

jest.mock('../src/engine/simServer', () => ({
  simServer: {
    has: jest.fn().mockReturnValue(true),
    networkStatus: jest.fn().mockReturnValue([]),
    explain: jest.fn(),
  },
}));

jest.mock('../src/lib/ai/emergencyStop', () => ({
  emergencyStop: jest.fn().mockResolvedValue({ reverted: 3, junctions: ['osm1'] }),
}));

jest.mock('../src/lib/ai/provider', () => ({
  chat: jest.fn(),
  ProviderError: class ProviderError extends Error {},
}));

jest.mock('../src/models/ai.model', () => ({
  AiModel: {
    getPublicConfig: jest.fn().mockResolvedValue({
      autonomy: 'suggest',
      actionPolicy: {
        timing: 'suggest',
        prefer: 'suggest',
        wo: 'suggest',
        mode: 'off',
        wave: 'off',
        rule: 'off',
      },
      capabilities: {
        orb: true,
        review: true,
        incidents: true,
        brief: true,
        test: true,
        wave: false,
      },
      limits: { minFloor: 5, maxCeil: 60, stepPct: 20, cooldownMin: 15, aiModeMax: 8 },
      junctionScope: [],
      privacy: { hist: true, alerts: true, names: true },
      warnPct: 80,
      maxTokens: 600,
      fallbackModel: null,
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      reviewIntervalS: 300,
      dailyCapUsd: 5,
      updatedAt: '2026-12-10T00:00:00.000Z',
    }),
    getConfig: jest.fn().mockResolvedValue({
      autonomy: 'suggest',
      apiKey: 'sk-live-1234567890',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      limits: { minFloor: 5, maxCeil: 60, stepPct: 20, cooldownMin: 15, aiModeMax: 8 },
      capabilities: { review: true },
      junctionScope: [],
      actionPolicy: {
        timing: 'suggest',
        prefer: 'suggest',
        wo: 'suggest',
        mode: 'off',
        wave: 'off',
        rule: 'off',
      },
    }),
    keyStatus: jest
      .fn()
      .mockResolvedValue({ hasKey: true, keyHint: '7890', secretConfigured: true }),
    spendToday: jest.fn().mockResolvedValue({ spent_usd: '1.37', reviews: 12 }),
    updateConfig: jest.fn().mockResolvedValue({}),
    performance: jest.fn().mockResolvedValue({
      hours: ['2026-12-10T08:00:00.000Z'],
      ai: [16.1],
      adaptive: [19.3],
      aiJunctions: ['osm1'],
      adaptiveJunctions: ['osm2'],
    }),
    configHistory: jest.fn().mockResolvedValue([]),
    recentDecisions: jest.fn().mockResolvedValue([]),
    decisionsFor: jest.fn().mockResolvedValue([]),
    setToolSupport: jest.fn().mockResolvedValue(undefined),
  },
}));

const admin = `Bearer ${jwt.sign({ id: 1, username: 'admin' }, env.JWT_SECRET, {
  expiresIn: '1h',
})}`;
const maintainer = `Bearer ${jwt.sign({ id: 2, username: 'maint' }, env.JWT_SECRET, {
  expiresIn: '1h',
})}`;

beforeEach(() => {
  jest.clearAllMocks();
});

describe('GET /api/ai/config', () => {
  it('is administrator only', async () => {
    const res = await request(app).get('/api/ai/config').set('Authorization', maintainer);
    expect(res.status).toBe(403);
  });

  it('never returns the key, only whether one is set and its last four characters', async () => {
    const res = await request(app).get('/api/ai/config').set('Authorization', admin);
    expect(res.status).toBe(200);
    expect(res.body.data.hasKey).toBe(true);
    expect(res.body.data.keyHint).toBe('7890');
    expect(JSON.stringify(res.body)).not.toContain('sk-live');
  });

  it('rejects unauthenticated reads', async () => {
    expect((await request(app).get('/api/ai/config')).status).toBe(401);
  });
});

describe('PUT /api/ai/config', () => {
  it('accepts a partial update', async () => {
    const res = await request(app)
      .put('/api/ai/config')
      .set('Authorization', admin)
      .send({ autonomy: 'suggest' });
    expect(res.status).toBe(200);
    expect(AiModel.updateConfig).toHaveBeenCalledWith({ autonomy: 'suggest' });
  });

  it('refuses Auto for an action that can never be automatic', async () => {
    const res = await request(app)
      .put('/api/ai/config')
      .set('Authorization', admin)
      .send({
        actionPolicy: {
          timing: 'suggest',
          prefer: 'suggest',
          wo: 'suggest',
          mode: 'auto',
          wave: 'off',
          rule: 'off',
        },
      });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('never be automatic');
    expect(AiModel.updateConfig).not.toHaveBeenCalled();
  });

  it('refuses a limit beyond the hard bounds', async () => {
    const res = await request(app)
      .put('/api/ai/config')
      .set('Authorization', admin)
      .send({ limits: { minFloor: 5, maxCeil: 500, stepPct: 20, cooldownMin: 15, aiModeMax: 8 } });
    expect(res.status).toBe(400);
  });

  it('refuses to turn history or alerts off', async () => {
    const res = await request(app)
      .put('/api/ai/config')
      .set('Authorization', admin)
      .send({ privacy: { hist: false, alerts: true, names: true } });
    expect(res.status).toBe(400);
  });

  it('refuses the old boolean field', async () => {
    const res = await request(app)
      .put('/api/ai/config')
      .set('Authorization', admin)
      .send({ enabled: true });
    expect(res.status).toBe(400);
  });

  it('is administrator only', async () => {
    const res = await request(app)
      .put('/api/ai/config')
      .set('Authorization', maintainer)
      .send({ autonomy: 'off' });
    expect(res.status).toBe(403);
  });
});

describe('POST /api/ai/test', () => {
  it('reports latency, JSON validity and tool support', async () => {
    (chat as jest.Mock)
      .mockResolvedValueOnce({ content: '{"ok":true}', toolCalls: [], latencyMs: 120 })
      .mockResolvedValueOnce({
        content: '',
        toolCalls: [{ id: '1', name: 'get_network_summary', arguments: '{}' }],
        latencyMs: 90,
      });

    const res = await request(app).post('/api/ai/test').set('Authorization', admin);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ ok: true, validJson: true, toolCalls: true });
    expect(res.body.data.latencyMs).toBe(120);
    // The assistant reads this to decide whether it can offer tools at all.
    expect(AiModel.setToolSupport).toHaveBeenCalledWith(true);
  });

  it('reports a model that cannot call tools', async () => {
    (chat as jest.Mock)
      .mockResolvedValueOnce({ content: '{"ok":true}', toolCalls: [], latencyMs: 120 })
      .mockResolvedValueOnce({ content: 'I cannot do that.', toolCalls: [], latencyMs: 90 });

    const res = await request(app).post('/api/ai/test').set('Authorization', admin);
    expect(res.body.data.toolCalls).toBe(false);
    expect(AiModel.setToolSupport).toHaveBeenCalledWith(false);
  });

  it('reports a reply that was not JSON', async () => {
    (chat as jest.Mock)
      .mockResolvedValueOnce({ content: 'sure thing', toolCalls: [], latencyMs: 120 })
      .mockResolvedValueOnce({ content: '', toolCalls: [], latencyMs: 90 });

    const res = await request(app).post('/api/ai/test').set('Authorization', admin);
    expect(res.body.data.validJson).toBe(false);
    expect(res.body.data.ok).toBe(false);
  });

  it('reports a provider failure instead of throwing', async () => {
    (chat as jest.Mock).mockRejectedValue(new Error('provider unreachable'));
    const res = await request(app).post('/api/ai/test').set('Authorization', admin);
    expect(res.status).toBe(200);
    expect(res.body.data.ok).toBe(false);
    expect(res.body.data.error).toContain('provider');
  });

  it('needs a key', async () => {
    (AiModel.getConfig as jest.Mock).mockResolvedValueOnce({ apiKey: null });
    const res = await request(app).post('/api/ai/test').set('Authorization', admin);
    expect(res.status).toBe(400);
  });
});

describe('POST /api/ai/stop', () => {
  it('reverts and reports how many parameters it put back', async () => {
    const res = await request(app).post('/api/ai/stop').set('Authorization', admin);
    expect(res.status).toBe(200);
    expect(res.body.data.reverted).toBe(3);
    expect(emergencyStop).toHaveBeenCalledWith({ id: 1, role: 'ADMIN' });
  });

  it('is administrator only', async () => {
    const res = await request(app).post('/api/ai/stop').set('Authorization', maintainer);
    expect(res.status).toBe(403);
  });
});

describe('GET /api/ai/performance', () => {
  it('returns both series', async () => {
    const res = await request(app)
      .get('/api/ai/performance?window=24h')
      .set('Authorization', admin);
    expect(res.status).toBe(200);
    expect(res.body.data.ai).toEqual([16.1]);
    expect(res.body.data.adaptive).toEqual([19.3]);
  });

  it('rejects an unknown window', async () => {
    const res = await request(app)
      .get('/api/ai/performance?window=99y')
      .set('Authorization', admin);
    expect(res.status).toBe(400);
  });
});

describe('GET /api/ai/config/history', () => {
  it('returns the change log', async () => {
    const res = await request(app).get('/api/ai/config/history').set('Authorization', admin);
    expect(res.status).toBe(200);
    expect(AiModel.configHistory).toHaveBeenCalled();
  });
});
