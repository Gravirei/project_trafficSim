import pool from '../src/config/db';
import { HistoryModel } from '../src/models/history.model';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/** These suites write to the tables the inbox reads, so they take the lock too. */
jest.setTimeout(120_000);

/**
 * The History queries against a real database. The merge of two very different
 * tables, and the exclusion of `phase` rows, are the parts that can go wrong.
 */

// Deliberately not the junctions analyticsModel.test.ts uses: both suites
// clear the snapshot rows of the junctions they touch, and jest runs them in
// parallel.
const JUNCTION = 'osm367872141';
const OTHER = 'osm575992279';
const BOTH = [JUNCTION, OTHER];

let junctionId = '';
const now = Date.now();
const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000);

/** Anchored to the previous hour so two rows always share a five-minute bucket. */
const prevHour = Math.floor(now / 3_600_000) * 3_600_000 - 3_600_000;
const inPrevHour = (minutes: number) => new Date(prevHour + minutes * 60_000);

beforeAll(async () => {
  await acquireDbLock();
  const rows = await pool.query<{ id: string }>('SELECT id FROM junction_def WHERE id = $1', [
    JUNCTION,
  ]);
  junctionId = rows.rows[0]?.id ?? '';
  if (!junctionId) throw new Error('junction seed missing; run db:test:prepare');
  // The simulator writes a start row per junction on every boot, so both
  // junctions are cleared rather than only the one under test.
  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = ANY($1::text[])', [BOTH]);
  await pool.query('DELETE FROM event_log WHERE junction_id = ANY($1::text[])', [BOTH]);
  await pool.query('DELETE FROM alerts WHERE junction_id = ANY($1::text[])', [BOTH]);
});

afterEach(async () => {
  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = ANY($1::text[])', [BOTH]);
  await pool.query('DELETE FROM event_log WHERE junction_id = ANY($1::text[])', [BOTH]);
  await pool.query('DELETE FROM alerts WHERE junction_id = ANY($1::text[])', [BOTH]);
});

afterAll(async () => {
  releaseDbLock();
  await pool.query('DELETE FROM alerts WHERE junction_id = ANY($1::text[])', [BOTH]);
  await pool.end();
});

async function snapshot(recordedAt: Date, queueAvg: number, served: number): Promise<void> {
  await pool.query(
    `INSERT INTO metrics_snapshots
       (junction_id, recorded_at, mode, sim_t, phase, "interval", queues, queue_max, queue_avg,
        wait_avg, wait_max, served)
     VALUES ($1,$2,'actuated',0,0,'G','[]'::jsonb,$3,$4,0,0,$5)`,
    [junctionId, recordedAt, Math.round(queueAvg), queueAvg, served]
  );
}

async function event(recordedAt: Date, tag: string, msg: string): Promise<void> {
  await pool.query(
    'INSERT INTO event_log (junction_id, t, tag, msg, recorded_at) VALUES ($1, 0, $2, $3, $4)',
    [junctionId, tag, msg, recordedAt]
  );
}

async function alert(openedAt: Date, rule: string, severity: string): Promise<void> {
  await pool.query(
    `INSERT INTO alerts (junction_id, rule, severity, title, detail, opened_at)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [junctionId, rule, severity, `${rule} at T01`, 'detail', openedAt]
  );
}

describe('the overview', () => {
  it('buckets in five minutes and reports queue and wait', async () => {
    // Both rows sit inside the previous hour, so they always share a bucket.
    await snapshot(inPrevHour(10), 4, 100);
    await snapshot(inPrevHour(12), 6, 110);

    const points = await HistoryModel.overview({
      junctionId,
      from: new Date(prevHour - 60_000),
      to: new Date(prevHour + 3_600_000),
      bucketSeconds: 300,
    });

    expect(points).toHaveLength(1);
    expect(points[0].avgQueue).toBeCloseTo(5, 5);
    expect(points[0].samples).toBe(2);
  });

  it('leaves out rows from another junction', async () => {
    await snapshot(inPrevHour(10), 4, 100);
    await pool.query(
      `INSERT INTO metrics_snapshots
         (junction_id, recorded_at, mode, sim_t, phase, "interval", queues, queue_max, queue_avg,
          wait_avg, wait_max, served)
       VALUES ($1,$2,'actuated',0,0,'G','[]'::jsonb,90,90,0,0,1)`,
      [OTHER, inPrevHour(10)]
    );

    const points = await HistoryModel.overview({
      junctionId,
      from: new Date(prevHour - 60_000),
      to: new Date(prevHour + 3_600_000),
      bucketSeconds: 300,
    });

    expect(points).toHaveLength(1);
    expect(points[0].avgQueue).toBeCloseTo(4, 5);
  });
});

describe('the event stream', () => {
  // Assertions look for the rows this suite inserted rather than counting the
  // whole result: the simulator writes a start row per junction on every boot,
  // and a boot from another suite running in parallel can land in the window.
  const find = (events: Awaited<ReturnType<typeof HistoryModel.events>>, title: string) =>
    events.find((e) => e.title === title);

  it('merges alerts and controller events, newest first', async () => {
    await alert(at(30), 'detector_fault', 'critical');
    await event(at(20), 'ev', 'PREEMPTION — EMERGENCY VEHICLE ON NORTH');
    await alert(at(10), 'long_wait', 'warning');

    const events = await HistoryModel.events({
      junctionId,
      from: at(60),
      to: new Date(now + 60_000),
      limit: 100,
    });

    const order = events
      .filter((e) =>
        [
          'detector_fault at T01',
          'long_wait at T01',
          'PREEMPTION — EMERGENCY VEHICLE ON NORTH',
        ].includes(e.title)
      )
      .map((e) => e.title);
    expect(order).toEqual([
      'long_wait at T01',
      'PREEMPTION — EMERGENCY VEHICLE ON NORTH',
      'detector_fault at T01',
    ]);
    expect(find(events, 'PREEMPTION — EMERGENCY VEHICLE ON NORTH')?.kind).toBe('event');
    expect(find(events, 'PREEMPTION — EMERGENCY VEHICLE ON NORTH')?.severity).toBe('critical');
  });

  it('never returns phase rows, which are already in the snapshots', async () => {
    await event(at(20), 'phase', 'PHASE 2 — E · W THROUGH + LEFT · GREEN 14S');
    await event(at(10), 'sys', 'WATCHDOG — PHASE 3 WAITED 90S');

    const events = await HistoryModel.events({
      junctionId,
      from: at(60),
      to: new Date(now + 60_000),
      limit: 100,
    });

    expect(events.some((e) => e.tag === 'phase')).toBe(false);
    expect(find(events, 'WATCHDOG — PHASE 3 WAITED 90S')?.tag).toBe('sys');
  });

  it('gives a controller event a severity the chips can show', async () => {
    await event(at(30), 'mode', 'MODE CHANGED — FIXED → ACTUATED');
    await event(at(20), 'ped', 'WALK INTERVAL — CROSSING N LEG');
    await event(at(10), 'ev', 'PREEMPTION — EMERGENCY VEHICLE ON NORTH');

    const events = await HistoryModel.events({
      junctionId,
      from: at(60),
      to: new Date(now + 60_000),
      limit: 100,
    });

    expect(find(events, 'MODE CHANGED — FIXED → ACTUATED')?.severity).toBe('warning');
    expect(find(events, 'WALK INTERVAL — CROSSING N LEG')?.severity).toBe('warning');
    expect(find(events, 'PREEMPTION — EMERGENCY VEHICLE ON NORTH')?.severity).toBe('critical');
  });

  it('leaves out events outside the range', async () => {
    await alert(at(120), 'long_wait', 'warning');
    await alert(at(10), 'detector_fault', 'critical');

    const events = await HistoryModel.events({
      junctionId,
      from: at(60),
      to: new Date(now + 60_000),
      limit: 100,
    });

    expect(find(events, 'long_wait at T01')).toBeUndefined();
    expect(find(events, 'detector_fault at T01')).toBeDefined();
  });

  it('scopes to one junction when asked', async () => {
    await alert(at(10), 'long_wait', 'warning');
    const events = await HistoryModel.events({
      junctionId: OTHER,
      from: at(60),
      to: new Date(now + 60_000),
      limit: 100,
    });
    expect(find(events, 'long_wait at T01')).toBeUndefined();
  });
});
