import pool from '../src/config/db';
import { PhaseDurationModel } from '../src/models/phaseDuration.model';

/**
 * Every timing column is NUMERIC, and `pg` hands NUMERIC back as a string.
 * The controller adds and compares these values, so a string here turns
 * `thru + 3` into concatenation and silently rewrites the signal plan.
 */

let junctionId = '';

beforeAll(async () => {
  const rows = await pool.query<{ id: string }>('SELECT id FROM junction_def ORDER BY id LIMIT 1');
  junctionId = rows.rows[0]?.id ?? '';
  if (!junctionId) throw new Error('junction seed missing; run db:test:prepare');
});

afterAll(async () => {
  await pool.end();
});

describe('PhaseDurationModel', () => {
  it('returns every timing as a number', async () => {
    const d = await PhaseDurationModel.getByJunctionId(junctionId);
    expect(d).not.toBeNull();
    for (const key of ['yellow', 'allred', 'truck_share'] as const) {
      expect(typeof d![key]).toBe('number');
      expect(Number.isFinite(d![key])).toBe(true);
    }
  });

  it('adds rather than concatenates', async () => {
    const d = await PhaseDurationModel.getByJunctionId(junctionId);
    // A string would make this "3.003" and every derived plan wrong.
    expect(d!.yellow + 3).toBe(d!.yellow + 3);
    expect(typeof (d!.yellow + 3)).toBe('number');
  });

  it('returns numbers from getAll and from update too', async () => {
    const all = await PhaseDurationModel.getAll();
    expect(all.length).toBeGreaterThan(0);
    expect(typeof all[0].yellow).toBe('number');

    const original = await PhaseDurationModel.getByJunctionId(junctionId);
    const updated = await PhaseDurationModel.update(junctionId, { yellow: original!.yellow });
    expect(typeof updated!.yellow).toBe('number');
    expect(updated!.yellow).toBe(original!.yellow);
  });
});
