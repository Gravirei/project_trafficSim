import pool from '../src/config/db';
import { AnalyticsModel, type AnalyticsFilter } from '../src/models/analytics.model';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * The Analytics queries against a real database, because the part that can go
 * wrong is the SQL: the windowed wait, and the throughput derived from the
 * steps of a cumulative counter for rows that predate V017.
 */

jest.setTimeout(120_000);

const JUNCTION = 'osm317589883';
const OTHER = 'osm6320312599';

let junctionId = '';
let otherId = '';

const now = Date.now();
const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000);

/**
 * The bucketed panels group by wall-clock hour, so two rows a few minutes
 * apart land in different buckets whenever the clock is near the top of the
 * hour. Anchoring to the previous hour keeps those tests deterministic.
 */
const prevHour = Math.floor(now / 3_600_000) * 3_600_000 - 3_600_000;
const inPrevHour = (minutes: number) => new Date(prevHour + minutes * 60_000);

function filter(overrides: Partial<AnalyticsFilter> = {}): AnalyticsFilter {
  return { from: at(60), to: new Date(now + 60_000), junctionId: null, modes: null, ...overrides };
}

/** A window that covers the whole of the previous hour. */
function hourFilter(overrides: Partial<AnalyticsFilter> = {}): AnalyticsFilter {
  return {
    from: new Date(prevHour - 60_000),
    to: new Date(prevHour + 3_600_000),
    junctionId: null,
    modes: null,
    ...overrides,
  };
}

interface Row {
  junctionId: string;
  at: Date;
  served: number;
  servedDelta?: number | null;
  waitInterval?: number | null;
  waitAvg?: number;
  queueMax?: number;
  queueAvg?: number;
  mode?: string;
}

async function insert(rows: Row[]): Promise<void> {
  for (const row of rows) {
    await pool.query(
      `INSERT INTO metrics_snapshots
         (junction_id, recorded_at, mode, sim_t, phase, "interval", queues, queue_max, queue_avg,
          wait_avg, wait_max, served, served_delta, wait_interval)
       VALUES ($1,$2,$3,0,0,'G','[]'::jsonb,$4,$5,$6,0,$7,$8,$9)`,
      [
        row.junctionId,
        row.at,
        row.mode ?? 'actuated',
        row.queueMax ?? 0,
        row.queueAvg ?? 0,
        row.waitAvg ?? 0,
        row.served,
        row.servedDelta ?? null,
        row.waitInterval ?? null,
      ]
    );
  }
}

beforeAll(async () => {
  // This suite writes snapshots and then asserts on what the whole database
  // holds, so it must not run beside another suite that writes snapshots too.
  await acquireDbLock();

  const rows = await pool.query<{ id: string }>(
    'SELECT id FROM junction_def WHERE id = ANY($1::text[]) ORDER BY id',
    [[JUNCTION, OTHER]]
  );
  junctionId = rows.rows.find((r) => r.id === JUNCTION)?.id ?? '';
  otherId = rows.rows.find((r) => r.id === OTHER)?.id ?? '';
  if (!junctionId || !otherId) throw new Error('junction seed missing; run db:test:prepare');

  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = ANY($1::text[])', [
    [junctionId, otherId],
  ]);
});

afterEach(async () => {
  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = ANY($1::text[])', [
    [junctionId, otherId],
  ]);
});

afterAll(async () => {
  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = ANY($1::text[])', [
    [junctionId, otherId],
  ]);
  releaseDbLock();
  await pool.end();
});

describe('average wait', () => {
  it('weights each interval by the vehicles it served', async () => {
    await insert([
      { junctionId, at: at(30), served: 100, servedDelta: 10, waitInterval: 10 },
      { junctionId, at: at(20), served: 130, servedDelta: 30, waitInterval: 20 },
    ]);

    const kpis = await AnalyticsModel.kpis(filter({ junctionId }));

    // (10×10 + 30×20) / 40 = 17.5, not the unweighted mean of 15.
    expect(kpis.avgWait).toBeCloseTo(17.5, 2);
    expect(kpis.windowedSamples).toBe(2);
    expect(kpis.legacySamples).toBe(0);
  });

  it('falls back to the stored running average only for rows with no window', async () => {
    await insert([
      { junctionId, at: at(30), served: 500, waitAvg: 4000 },
      { junctionId, at: at(20), served: 520, waitAvg: 4100 },
    ]);

    const kpis = await AnalyticsModel.kpis(filter({ junctionId }));

    expect(kpis.avgWait).toBeCloseTo(4050, 0);
    expect(kpis.windowedSamples).toBe(0);
    expect(kpis.legacySamples).toBe(2);
  });

  it('ignores the legacy rows once a windowed row exists', async () => {
    await insert([
      { junctionId, at: at(30), served: 500, waitAvg: 4000 },
      { junctionId, at: at(20), served: 520, servedDelta: 20, waitInterval: 12 },
    ]);

    const kpis = await AnalyticsModel.kpis(filter({ junctionId }));

    expect(kpis.avgWait).toBeCloseTo(12, 2);
    expect(kpis.windowedSamples).toBe(1);
    expect(kpis.legacySamples).toBe(1);
  });
});

describe('throughput', () => {
  it('sums the stored interval counts', async () => {
    await insert([
      { junctionId, at: at(30), served: 100, servedDelta: 4, waitInterval: 1 },
      { junctionId, at: at(20), served: 112, servedDelta: 8, waitInterval: 1 },
    ]);

    expect((await AnalyticsModel.kpis(filter({ junctionId }))).served).toBe(12);
  });

  it('derives old rows from the steps of the cumulative counter', async () => {
    await insert([
      { junctionId, at: at(40), served: 100 },
      { junctionId, at: at(30), served: 105 },
      { junctionId, at: at(20), served: 112 },
    ]);

    expect((await AnalyticsModel.kpis(filter({ junctionId }))).served).toBe(12);
  });

  it('ignores a counter that went backwards, which is a restart', async () => {
    await insert([
      { junctionId, at: at(40), served: 5000 },
      { junctionId, at: at(30), served: 12 },
      { junctionId, at: at(20), served: 20 },
    ]);

    // 5000 → 12 is dropped; 12 → 20 counts.
    expect((await AnalyticsModel.kpis(filter({ junctionId }))).served).toBe(8);
  });

  it('ignores a step too large to be one snapshot of traffic', async () => {
    await insert([
      { junctionId, at: at(40), served: 100 },
      { junctionId, at: at(30), served: 400 },
      { junctionId, at: at(20), served: 405 },
    ]);

    expect((await AnalyticsModel.kpis(filter({ junctionId }))).served).toBe(5);
  });

  it('never mixes the counters of two junctions', async () => {
    await insert([
      { junctionId, at: at(40), served: 100 },
      { junctionId, at: at(30), served: 110 },
      { junctionId: otherId, at: at(40), served: 900 },
      { junctionId: otherId, at: at(30), served: 915 },
    ]);

    const kpis = await AnalyticsModel.kpis(filter());
    expect(kpis.served).toBe(10 + 15);
  });
});

describe('filters', () => {
  it('counts the samples of each control mode', async () => {
    await insert([
      { junctionId, at: at(30), served: 1, servedDelta: 1, waitInterval: 1, mode: 'actuated' },
      { junctionId, at: at(20), served: 2, servedDelta: 1, waitInterval: 1, mode: 'fixed' },
      { junctionId, at: at(10), served: 3, servedDelta: 1, waitInterval: 1, mode: 'fixed' },
    ]);

    const kpis = await AnalyticsModel.kpis(filter({ junctionId }));
    expect(kpis.modes).toEqual([
      { mode: 'fixed', samples: 2 },
      { mode: 'actuated', samples: 1 },
    ]);
  });

  it('restricts the window to the modes asked for', async () => {
    await insert([
      { junctionId, at: at(30), served: 1, servedDelta: 1, waitInterval: 1, mode: 'actuated' },
      { junctionId, at: at(20), served: 2, servedDelta: 1, waitInterval: 1, mode: 'fixed' },
    ]);

    const kpis = await AnalyticsModel.kpis(filter({ junctionId, modes: ['fixed'] }));
    expect(kpis.samples).toBe(1);
    expect(kpis.modes).toEqual([{ mode: 'fixed', samples: 1 }]);
  });

  it('leaves out rows outside the window', async () => {
    await insert([
      { junctionId, at: at(120), served: 1, servedDelta: 1, waitInterval: 1 },
      { junctionId, at: at(30), served: 2, servedDelta: 1, waitInterval: 1 },
    ]);

    expect((await AnalyticsModel.kpis(filter({ junctionId }))).samples).toBe(1);
  });
});

describe('the other panels', () => {
  it('buckets the trend and reports throughput per hour', async () => {
    await insert([
      {
        junctionId,
        at: inPrevHour(10),
        served: 100,
        servedDelta: 10,
        waitInterval: 5,
        queueAvg: 4,
      },
      {
        junctionId,
        at: inPrevHour(20),
        served: 120,
        servedDelta: 20,
        waitInterval: 5,
        queueAvg: 6,
      },
    ]);

    const points = await AnalyticsModel.trend(hourFilter({ junctionId }), 60);

    expect(points).toHaveLength(1);
    expect(points[0].avgQueue).toBeCloseTo(5, 5);
    // 30 vehicles in a 60-minute bucket is 30 per hour.
    expect(points[0].throughput).toBe(30);
    expect(points[0].avgWait).toBeCloseTo(5, 2);
  });

  it('reports one heatmap cell per junction per hour', async () => {
    await insert([
      { junctionId, at: inPrevHour(10), served: 1, servedDelta: 1, waitInterval: 1, queueAvg: 4 },
      { junctionId, at: inPrevHour(20), served: 2, servedDelta: 1, waitInterval: 1, queueAvg: 6 },
      {
        junctionId: otherId,
        at: inPrevHour(20),
        served: 2,
        servedDelta: 1,
        waitInterval: 1,
        queueAvg: 2,
      },
    ]);

    const { cells } = await AnalyticsModel.heatmap(hourFilter());
    const mine = cells.filter((c) => c.junctionId === junctionId);
    expect(mine).toHaveLength(1);
    expect(mine[0].avgQueue).toBeCloseTo(5, 5);
    expect(mine[0].code).toBe('T01');
  });

  it('reports wait percentiles per mode', async () => {
    const rows: Row[] = [];
    for (let i = 1; i <= 100; i++) {
      rows.push({
        junctionId,
        at: at(30),
        served: i,
        servedDelta: 1,
        waitInterval: i,
        mode: 'fixed',
      });
    }
    await insert(rows);

    const { modeWait } = await AnalyticsModel.distributions(filter({ junctionId }));
    const fixed = modeWait.find((m) => m.mode === 'fixed');

    expect(fixed?.samples).toBe(100);
    expect(fixed?.p50).toBeCloseTo(50.5, 1);
    expect(fixed?.p10).toBeCloseTo(10.9, 1);
    expect(fixed?.p90).toBeCloseTo(90.1, 1);
  });

  it('bins the peak queue in fives', async () => {
    await insert([
      { junctionId, at: at(30), served: 1, servedDelta: 1, waitInterval: 1, queueMax: 3 },
      { junctionId, at: at(20), served: 2, servedDelta: 1, waitInterval: 1, queueMax: 7 },
      { junctionId, at: at(10), served: 3, servedDelta: 1, waitInterval: 1, queueMax: 9 },
    ]);

    const { queueHistogram } = await AnalyticsModel.distributions(filter({ junctionId }));
    expect(queueHistogram).toEqual([
      { bin: 0, count: 1 },
      { bin: 5, count: 2 },
    ]);
  });

  it('reports per-junction figures with the junction name', async () => {
    await insert([
      { junctionId, at: at(30), served: 1, servedDelta: 1, waitInterval: 4, queueMax: 6 },
      { junctionId, at: at(20), served: 2, servedDelta: 1, waitInterval: 6, queueMax: 8 },
    ]);

    const [stat] = await AnalyticsModel.junctions(filter({ junctionId }));
    expect(stat.code).toBe('T01');
    expect(stat.peakQueue).toBe(8);
    expect(stat.avgWait).toBeCloseTo(5, 2);
    expect(stat.samples).toBe(2);
  });
});
