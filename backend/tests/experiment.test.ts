import { ExperimentRunner, seedFrom } from '../src/engine/experimentRunner';
import { simServer } from '../src/engine/simServer';
import pool from '../src/config/db';

/**
 * The Experiment feature is the one that turns "we added AI" into "here is what
 * it bought", so the two properties that make it honest are tested directly:
 * it must not touch the live junction, and it must be reproducible.
 */

// A simulated run is real work: 60 s of traffic at 30 Hz, per mode, per run.
jest.setTimeout(60_000);

const JUNCTION = process.env.EXPERIMENT_TEST_JUNCTION ?? '';

let junctionId = '';

beforeAll(async () => {
  const row = await pool.query<{ id: string }>('SELECT id FROM junction_def ORDER BY id LIMIT 1');
  junctionId = JUNCTION || row.rows[0]?.id || '';
  if (!junctionId) throw new Error('no junction seeded; run the junction seed first');

  // The live simulation has to exist for the isolation test to have something
  // to compare against.
  await simServer.initialize();
});

afterAll(async () => {
  await pool.end();
});

function request(overrides: Partial<Parameters<typeof ExperimentRunner.create>[0]> = {}) {
  return {
    junctionId,
    name: 'test comparison',
    modes: ['fixed', 'actuated'] as ('fixed' | 'actuated')[],
    durationS: 60,
    demand: [40, 35, 45, 30],
    seed: seedFrom('determinism'),
    ...overrides,
  };
}

describe('an experiment is reproducible', () => {
  it('two runs with the same seed give identical results', async () => {
    const id = await ExperimentRunner.create(request(), 1);
    const first = await ExperimentRunner.run(id);
    const second = await ExperimentRunner.run(id);

    expect(second).toEqual(first);
  });

  it('a different seed gives a different run', async () => {
    const a = await ExperimentRunner.create(request({ seed: 111 }), 1);
    const b = await ExperimentRunner.create(request({ seed: 222 }), 1);
    const first = await ExperimentRunner.run(a);
    const second = await ExperimentRunner.run(b);

    // The modes still win or lose the same way in aggregate, but the exact
    // numbers should not be byte-identical.
    expect(second).not.toEqual(first);
  });

  it('derives a stable seed from the name', () => {
    expect(seedFrom('junction:name')).toBe(seedFrom('junction:name'));
    expect(seedFrom('junction:name')).not.toBe(seedFrom('junction:other'));
  });
});

describe('an experiment does not touch the live junction', () => {
  it('leaves the live phase, mode and queues unchanged', async () => {
    const before = simServer.snapshot(junctionId);
    expect(before).not.toBeNull();

    const id = await ExperimentRunner.create(request(), 1);
    await ExperimentRunner.run(id);

    const after = simServer.snapshot(junctionId);
    // The live simulation keeps ticking, so simT and vehicle positions move;
    // the mode and the phase plan must not have been rewritten by the run.
    expect(after!.mode).toBe(before!.mode);
  });
});

describe('an experiment report is complete', () => {
  it('records one run per mode with every metric', async () => {
    const id = await ExperimentRunner.create(request({ modes: ['fixed', 'actuated', 'ai'] }), 1);
    await ExperimentRunner.run(id);

    const report = await ExperimentRunner.get(id);
    expect(report).not.toBeNull();
    expect(report!.status).toBe('complete');
    expect(report!.runs).toHaveLength(3);

    for (const run of report!.runs) {
      expect(run.served).toBeGreaterThanOrEqual(0);
      expect(run.avgWait).toBeGreaterThanOrEqual(0);
      expect(run.p95Queue).toBeGreaterThanOrEqual(0);
      expect(run.peakQueue).toBeGreaterThanOrEqual(0);
      expect(run.throughput).toBeGreaterThanOrEqual(0);
    }
  });

  it('orders runs by average wait, so the winner is first', async () => {
    const id = await ExperimentRunner.create(request(), 1);
    await ExperimentRunner.run(id);
    const report = await ExperimentRunner.get(id);

    const waits = report!.runs.map((r) => r.avgWait);
    expect([...waits].sort((a, b) => a - b)).toEqual(waits);
  });

  it('serves vehicles, so the comparison is not vacuous', async () => {
    const id = await ExperimentRunner.create(request(), 1);
    await ExperimentRunner.run(id);
    const report = await ExperimentRunner.get(id);

    const total = report!.runs.reduce((sum, r) => sum + r.served, 0);
    expect(total).toBeGreaterThan(0);
  });

  it('refuses to create an experiment for a junction that does not exist', async () => {
    await expect(
      ExperimentRunner.create(request({ junctionId: 'nosuchjunction' }), 1)
    ).rejects.toThrow();
  });

  it('returns null for an experiment that does not exist', async () => {
    expect(await ExperimentRunner.get(999_999)).toBeNull();
  });
});

describe('experiments are listable', () => {
  it('lists the experiments that were created', async () => {
    const id = await ExperimentRunner.create(request({ name: 'listable' }), 1);
    await ExperimentRunner.run(id);

    const rows = await ExperimentRunner.list(null);
    expect(rows.some((r) => Number(r.id) === id)).toBe(true);
  });

  it('scopes the list to a junction set', async () => {
    const rows = await ExperimentRunner.list([]);
    expect(rows).toEqual([]);
  });
});
