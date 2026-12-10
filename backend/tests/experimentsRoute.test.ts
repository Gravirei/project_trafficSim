import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app';
import { env } from '../src/config/env';
import { ExperimentRunner } from '../src/engine/experimentRunner';

/**
 * The Experiments routes. Models are mocked so the suite runs without
 * PostgreSQL; the runner itself is covered against a real database in
 * experiment.test.ts.
 */

jest.mock('../src/models/user.model', () => ({
  UserModel: {
    findById: jest.fn().mockResolvedValue({
      id: 1,
      username: 'admin',
      role: 'ADMIN',
      must_change_password: false,
      password_changed_at: new Date(0),
      status: 'active',
      token_version: 0,
    }),
  },
}));

jest.mock('../src/lib/access', () => ({
  controllableJunctionIds: jest.fn().mockResolvedValue(null),
  canControlJunction: jest.fn().mockResolvedValue(true),
  passwordChangedSecond: (value: Date | string) => Math.floor(new Date(value).getTime() / 1000),
}));

jest.mock('../src/engine/simServer', () => ({
  simServer: { has: jest.fn().mockReturnValue(true) },
}));

jest.mock('../src/engine/experimentRunner', () => ({
  ExperimentRunner: {
    create: jest.fn().mockResolvedValue(7),
    run: jest.fn().mockResolvedValue([]),
    get: jest.fn().mockResolvedValue({ id: '7', name: 'test', runs: [] }),
    list: jest.fn().mockResolvedValue([]),
  },
  seedFrom: () => 1,
}));

const admin = `Bearer ${jwt.sign({ id: 1, username: 'admin' }, env.JWT_SECRET, {
  expiresIn: '1h',
})}`;

function body(overrides: Record<string, unknown> = {}) {
  return {
    junctionId: 'osm1',
    name: 'Evening peak',
    modes: ['fixed', 'actuated'],
    durationS: 900,
    demand: [30, 30, 30, 30],
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('POST /api/experiments', () => {
  it('runs the comparison and returns the finished experiment', async () => {
    const res = await request(app)
      .post('/api/experiments')
      .set('Authorization', admin)
      .send(body());
    expect(res.status).toBe(201);
    expect(ExperimentRunner.create).toHaveBeenCalled();
    expect(ExperimentRunner.run).toHaveBeenCalledWith(7);
  });

  it('refuses ai mode, because an offline run cannot call the AI reviewer', async () => {
    const res = await request(app)
      .post('/api/experiments')
      .set('Authorization', admin)
      .send(body({ modes: ['fixed', 'ai'] }));

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('identical to actuated');
    expect(ExperimentRunner.create).not.toHaveBeenCalled();
  });

  it('refuses ai even alongside other modes', async () => {
    const res = await request(app)
      .post('/api/experiments')
      .set('Authorization', admin)
      .send(body({ modes: ['fixed', 'actuated', 'ai'] }));
    expect(res.status).toBe(400);
  });

  it('accepts manual, which the simulator can run offline', async () => {
    const res = await request(app)
      .post('/api/experiments')
      .set('Authorization', admin)
      .send(body({ modes: ['fixed', 'manual'] }));
    expect(res.status).toBe(201);
  });

  it('still needs two modes to compare', async () => {
    const res = await request(app)
      .post('/api/experiments')
      .set('Authorization', admin)
      .send(body({ modes: ['fixed'] }));
    expect(res.status).toBe(400);
  });

  it('rejects an unknown mode', async () => {
    const res = await request(app)
      .post('/api/experiments')
      .set('Authorization', admin)
      .send(body({ modes: ['fixed', 'turbo'] }));
    expect(res.status).toBe(400);
  });

  it('rejects unknown body keys', async () => {
    const res = await request(app)
      .post('/api/experiments')
      .set('Authorization', admin)
      .send(body({ isAdmin: true }));
    expect(res.status).toBe(400);
  });

  it('rejects a duration outside the bounds', async () => {
    const res = await request(app)
      .post('/api/experiments')
      .set('Authorization', admin)
      .send(body({ durationS: 5 }));
    expect(res.status).toBe(400);
  });

  it('rejects unauthenticated writes', async () => {
    const res = await request(app).post('/api/experiments').send(body());
    expect(res.status).toBe(401);
  });
});

describe('GET /api/experiments', () => {
  it('lists the experiments the account may see', async () => {
    const res = await request(app).get('/api/experiments').set('Authorization', admin);
    expect(res.status).toBe(200);
    expect(ExperimentRunner.list).toHaveBeenCalledWith(null);
  });

  it('rejects unauthenticated reads', async () => {
    expect((await request(app).get('/api/experiments')).status).toBe(401);
  });
});
