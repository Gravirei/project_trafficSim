import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app';
import { env } from '../src/config/env';
import { simServer } from '../src/engine/simServer';
import type { JunctionDef } from '../src/models/junction.model';
import type { PhaseDurations } from '../src/models/phaseDuration.model';

/**
 * Integration tests for the Phase 4 command + telemetry routes.
 * Mocks the model layer so the suite runs without a real DB. This is
 * the same pattern as junctionEngine/auditRunner tests.
 */

// --- Fixture data ---
// These constants are referenced by the mock factory below. `jest.mock` is
// hoisted to the top of the file by babel, so we cannot reference them
// directly in the factory. The workaround: define them inside the mock
// factory and export them onto `globalThis` so the tests can read them.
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
    geometry: {
      hw: 68,
      rL: 100,
      rR: 38,
      boxR: 70,
      off0: 17,
      off1: 51,
      stopD: 96,
      clearR: 104,
    },
    phases: [
      {
        name: 'E·W',
        short: 'E·W',
        dur: 'thru',
        moves: [
          [0, 'T'],
          [2, 'T'],
        ],
      },
      {
        name: 'E·W L',
        short: 'E·W·L',
        dur: 'left',
        moves: [
          [0, 'L'],
          [2, 'L'],
        ],
      },
      {
        name: 'N·S',
        short: 'N·S',
        dur: 'thru',
        moves: [
          [1, 'T'],
          [3, 'T'],
        ],
      },
      {
        name: 'N·S L',
        short: 'N·S·L',
        dur: 'left',
        moves: [
          [1, 'L'],
          [3, 'L'],
        ],
      },
    ],
    move_w: { L: 0.22, T: 0.5, R: 0.28, '*': 0 },
    created_at: new Date(0),
  };

  const PENTA: JunctionDef = {
    ...CROSS,
    id: 'penta',
    code: 'J45',
    name: 'CIVIC PENTA',
    shape: 'penta',
    legs: 5,
    leg_angles: [90, 162, 234, 306, 18],
    leg_names: ['S', 'SW', 'NW', 'N', 'NE'],
    leg_full: ['S', 'SW', 'NW', 'N', 'NE'],
    map_pos: { lat: 24.3691, lng: 88.5824 },
    phases: [
      {
        name: 'S·N',
        short: 'S·N',
        dur: 'thru',
        moves: [
          [0, 'T'],
          [3, 'T'],
        ],
      },
      {
        name: 'S·N L',
        short: 'S·N·L',
        dur: 'left',
        moves: [
          [0, 'L'],
          [3, 'L'],
        ],
      },
      {
        name: 'SW·NE',
        short: 'SW·NE',
        dur: 'thru',
        moves: [
          [1, 'T'],
          [4, 'T'],
        ],
      },
      {
        name: 'SW·NE L',
        short: 'SW·NE·L',
        dur: 'left',
        moves: [
          [1, 'L'],
          [4, 'L'],
        ],
      },
      {
        name: 'NW',
        short: 'NW',
        dur: 'left',
        moves: [
          [2, 'L'],
          [2, 'T'],
          [2, 'R'],
        ],
      },
    ],
  };

  // Three more minimal 4-leg fixtures so the test can verify a list of 5.
  const makeJ = (
    id: string,
    code: string,
    name: string,
    shape: 'cross' | 'round' | 'y' | 't',
    angles: number[]
  ): JunctionDef => ({
    ...CROSS,
    id,
    code,
    name,
    shape,
    legs: angles.length,
    leg_angles: angles,
    leg_names: angles.map((_, i) => `L${i}`),
    leg_full: angles.map((_, i) => `LEG ${i}`),
  });
  const ROUND = makeJ('round', 'J12', 'RING PLAZA', 'round', [0, 90, 180, 270]);
  const Y = makeJ('y', 'J21', 'MERIDIAN SPLIT', 'y', [0, 120, 240]);
  const T = makeJ('t', 'J33', 'HARBOR TEE', 't', [0, 90, 180]);

  const DURS: PhaseDurations = {
    junction_id: 'cross',
    yellow: 3,
    allred: 1,
    truck_share: 0.1,
    updated_at: new Date(0),
  };
  /** What the per-phase plan holds for the cross fixture. */
  const PLAN_GREEN = 12;

  return { CROSS, PENTA, ROUND, Y, T, DURS, PLAN_GREEN };
})();

// --- Mocks ---
jest.mock('../src/models/junction.model', () => ({
  JunctionModel: {
    getAll: jest.fn().mockImplementation(async () => {
      const { CROSS, ROUND, Y, T, PENTA } = (globalThis as { __FIXTURES__?: typeof fixtureStore })
        .__FIXTURES__!;
      return [CROSS, ROUND, Y, T, PENTA];
    }),
    getById: jest.fn().mockImplementation(async (id: string) => {
      const { CROSS, ROUND, Y, T, PENTA } = (globalThis as { __FIXTURES__?: typeof fixtureStore })
        .__FIXTURES__!;
      if (id === 'cross') return CROSS;
      if (id === 'round') return ROUND;
      if (id === 'y') return Y;
      if (id === 't') return T;
      if (id === 'penta') return PENTA;
      return null;
    }),
    upsert: jest.fn().mockImplementation(async (def: JunctionDef) => def),
    delete: jest.fn().mockResolvedValue(true),
    zones: jest.fn().mockResolvedValue(new Map<string, string>()),
  },
}));

jest.mock('../src/models/phaseTiming.model', () => ({
  PhaseTimingModel: {
    list: jest.fn().mockImplementation(async (id: string) => {
      const { CROSS, PLAN_GREEN } = (globalThis as { __FIXTURES__?: typeof fixtureStore })
        .__FIXTURES__!;
      if (id !== 'cross') return [];
      return CROSS.phases.map((phase, index) => ({
        junction_id: id,
        phase_idx: index,
        green: PLAN_GREEN,
        min_green: 5,
        max_green: 60,
        ai_min_green: null,
        ai_max_green: null,
        ai_set_at: null,
        updated_at: new Date(),
      }));
    }),
    setGreenForKind: jest
      .fn()
      .mockImplementation(async (id: string, kinds: string[], kind: string, green: number) => {
        const { CROSS } = (globalThis as { __FIXTURES__?: typeof fixtureStore }).__FIXTURES__!;
        return CROSS.phases.map((phase, index) => ({
          junction_id: id,
          phase_idx: index,
          green: kinds[index] === kind ? green : 14,
          min_green: 5,
          max_green: 60,
          ai_min_green: null,
          ai_max_green: null,
          ai_set_at: null,
          updated_at: new Date(),
        }));
      }),
    update: jest.fn(),
  },
}));

jest.mock('../src/models/phaseDuration.model', () => ({
  PhaseDurationModel: {
    getByJunctionId: jest.fn().mockImplementation(async (id: string) => {
      const { DURS } = (globalThis as { __FIXTURES__?: typeof fixtureStore }).__FIXTURES__!;
      return id === 'cross' ? DURS : null;
    }),
    getAll: jest.fn().mockImplementation(async () => {
      const { DURS } = (globalThis as { __FIXTURES__?: typeof fixtureStore }).__FIXTURES__!;
      return [DURS];
    }),
    update: jest.fn().mockImplementation(async (id: string, patch: Partial<PhaseDurations>) => {
      const { DURS } = (globalThis as { __FIXTURES__?: typeof fixtureStore }).__FIXTURES__!;
      return { ...DURS, ...patch, junction_id: id };
    }),
  },
}));

jest.mock('../src/models/user.model', () => ({
  UserModel: {
    findById: jest.fn().mockImplementation(async (id: number) => {
      if (id === 1) {
        return {
          id: 1,
          username: 'testadmin',
          email: 'admin@test.local',
          password_hash: 'x',
          role: 'ADMIN',
          must_change_password: false,
          created_at: new Date(0),
          status: 'active',
          token_version: 0,
        };
      }
      if (id === 2) {
        return {
          id: 2,
          username: 'testmaint',
          email: 'maint@test.local',
          password_hash: 'x',
          role: 'MAINTAINER',
          must_change_password: false,
          created_at: new Date(0),
          status: 'active',
          token_version: 0,
        };
      }
      if (id === 3) {
        return {
          id: 3,
          username: 'testtiming',
          email: 'timing@test.local',
          password_hash: 'x',
          role: 'MAINTAINER',
          must_change_password: false,
          created_at: new Date(0),
          status: 'active',
          token_version: 0,
        };
      }
      return null;
    }),
    subsystemIds: jest.fn().mockResolvedValue([]),
    // Everything but timing for the first maintainer, so this suite is about
    // junction scope; the third account holds the timing permission too.
    permissions: jest
      .fn()
      .mockImplementation(async (userId: number) =>
        userId === 3
          ? ['control', 'mode', 'manual', 'preempt', 'timing']
          : ['control', 'mode', 'manual', 'preempt']
      ),
  },
}));

// The maintainer fixture controls 'cross' only, so every other junction must
// refuse a command from it.
jest.mock('../src/lib/access', () => ({
  passwordChangedSecond: jest.fn().mockReturnValue(0),
  controllableJunctionIds: jest
    .fn()
    .mockImplementation(async (_userId: number, role: string) =>
      role === 'ADMIN' ? null : ['cross']
    ),
  canControlJunction: jest
    .fn()
    .mockImplementation(
      async (_userId: number, role: string, junctionId: string) =>
        role === 'ADMIN' || junctionId === 'cross'
    ),
}));

jest.mock('../src/models/audit.model', () => ({
  AuditModel: {
    append: jest.fn().mockResolvedValue(undefined),
    list: jest.fn().mockResolvedValue([]),
  },
}));

// Make fixtures available to the mock factories via globalThis.
(globalThis as { __FIXTURES__?: typeof fixtureStore }).__FIXTURES__ = fixtureStore;

function makeToken(id: number, username: string, role: string): string {
  return jwt.sign({ id, username, role }, env.JWT_SECRET, { expiresIn: '1h' });
}
const adminToken = makeToken(1, 'testadmin', 'ADMIN');
const maintainerToken = makeToken(2, 'testmaint', 'MAINTAINER');
const maintainerWithTiming = makeToken(3, 'testtiming', 'MAINTAINER');
const auth = (token: string) => `Bearer ${token}`;

beforeAll(async () => {
  // The simulation server is not ticked in tests; it is only initialised so the
  // command routes have junctions to act on.
  await simServer.initialize();
});

describe('GET /api/junctions', () => {
  it('returns 401 without token', async () => {
    const res = await request(app).get('/api/junctions');
    expect(res.status).toBe(401);
  });

  it('returns array of 5 seeded junctions when authenticated', async () => {
    const res = await request(app).get('/api/junctions').set('Authorization', auth(adminToken));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    const ids = res.body.data.map((j: { id: string }) => j.id);
    expect(ids).toEqual(expect.arrayContaining(['cross', 'round', 'y', 't', 'penta']));
  });

  it('returns single junction for GET /:id', async () => {
    const res = await request(app)
      .get('/api/junctions/cross')
      .set('Authorization', auth(adminToken));
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe('cross');
    expect(res.body.data.code).toBe('J07');
  });

  it('returns 404 for unknown junction', async () => {
    const res = await request(app)
      .get('/api/junctions/nope')
      .set('Authorization', auth(adminToken));
    expect(res.status).toBe(404);
  });
});

describe('PUT /api/junctions/:id/durations', () => {
  it('returns 401 without auth', async () => {
    const res = await request(app).put('/api/junctions/cross/durations').send({ thru: 20 });
    expect(res.status).toBe(401);
  });

  it('refuses a maintainer without the timing permission', async () => {
    const res = await request(app)
      .put('/api/junctions/cross/durations')
      .set('Authorization', auth(maintainerToken))
      .send({ thru: 20 });
    expect(res.status).toBe(403);
    expect(res.body.reason).toContain('timing');
  });

  it('returns 200 for a maintainer assigned to the junction who holds it', async () => {
    const res = await request(app)
      .put('/api/junctions/cross/durations')
      .set('Authorization', auth(maintainerWithTiming))
      .send({ thru: 20 });
    expect(res.status).toBe(200);
  });

  it('returns 403 for a maintainer not assigned to the junction', async () => {
    const res = await request(app)
      .put('/api/junctions/penta/durations')
      .set('Authorization', auth(maintainerToken))
      .send({ thru: 20 });
    expect(res.status).toBe(403);
  });

  it('returns 200 for ADMIN with valid body, and the plan it wrote', async () => {
    const res = await request(app)
      .put('/api/junctions/cross/durations')
      .set('Authorization', auth(adminToken))
      .send({ thru: 20 });
    expect(res.status).toBe(200);
    // The greens are per phase now, so the answer is the plan, not two numbers.
    expect(res.body.data.phases).toHaveLength(4);
    expect(res.body.data.phases[0].green).toBe(20);
    expect(res.body.data.yellow).toBe(3);
  });

  it('returns 400 for out-of-range value', async () => {
    const res = await request(app)
      .put('/api/junctions/cross/durations')
      .set('Authorization', auth(adminToken))
      .send({ thru: 999 });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/commands/:id/reset', () => {
  it('returns 200 for ADMIN', async () => {
    const res = await request(app)
      .post('/api/commands/cross/reset')
      .set('Authorization', auth(adminToken));
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('returns 403 for a maintainer not assigned to the junction', async () => {
    const res = await request(app)
      .post('/api/commands/penta/reset')
      .set('Authorization', auth(maintainerToken));
    expect(res.status).toBe(403);
  });

  it('returns 400 on bad body for set-mode', async () => {
    const res = await request(app)
      .post('/api/commands/cross/set-mode')
      .set('Authorization', auth(adminToken))
      .send({ mode: 'invalid' });
    expect(res.status).toBe(400);
  });

  it('returns 404 for unknown junction', async () => {
    const res = await request(app)
      .post('/api/commands/nope/reset')
      .set('Authorization', auth(adminToken));
    expect(res.status).toBe(404);
  });
});

describe('POST /api/commands/:id/preempt', () => {
  it('returns 200 for ADMIN with valid leg', async () => {
    const res = await request(app)
      .post('/api/commands/cross/preempt')
      .set('Authorization', auth(adminToken))
      .send({ leg: 1 });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('returns 400 for second preempt while one active', async () => {
    const res = await request(app)
      .post('/api/commands/cross/preempt')
      .set('Authorization', auth(adminToken))
      .send({ leg: 2 });
    expect(res.status).toBe(400);
    expect(res.body.ok).toBe(false);
  });

  it('returns 400 for invalid leg', async () => {
    const res = await request(app)
      .post('/api/commands/cross/preempt')
      .set('Authorization', auth(adminToken))
      .send({ leg: 99 });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/commands/:id/ped-call', () => {
  it('returns 200 for ADMIN', async () => {
    const res = await request(app)
      .post('/api/commands/cross/ped-call')
      .set('Authorization', auth(adminToken))
      .send({ side: 1 });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });
});

describe('POST /api/commands/:id/force-phase', () => {
  it('returns 200 with valid phase', async () => {
    const res = await request(app)
      .post('/api/commands/cross/force-phase')
      .set('Authorization', auth(adminToken))
      .send({ phase: 2 });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('returns 400 with invalid phase', async () => {
    const res = await request(app)
      .post('/api/commands/cross/force-phase')
      .set('Authorization', auth(adminToken))
      .send({ phase: 99 });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/commands/:id/set-mode', () => {
  it('returns 200 with valid mode', async () => {
    const res = await request(app)
      .post('/api/commands/cross/set-mode')
      .set('Authorization', auth(adminToken))
      .send({ mode: 'manual' });
    expect(res.status).toBe(200);
    expect(res.body.status.mode).toBe('manual');
  });
});
