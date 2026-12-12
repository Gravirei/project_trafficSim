import pool from '../src/config/db';
import { JunctionModel } from '../src/models/junction.model';
import { PhaseTimingModel, reseedForPhases } from '../src/models/phaseTiming.model';
import { readJunctionPlan } from '../src/engine/sim/plan';
import { toSimDef } from '../src/engine/sim/defs';
import { createSimState } from '../src/engine/sim/state';
import { step } from '../src/engine/sim/step';
import { planDur } from '../src/engine/sim/controller';
import {
  DEFAULT_DURATIONS,
  planRefusal,
  phaseTimingRefusal,
  TIMING_LIMITS,
} from '../src/engine/sim/constants';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * A timing plan per phase, and the promise that nothing changes on day one.
 *
 * The seed copies each junction's through or left green onto every phase of
 * that kind, so a controller reading the new table must plan exactly the same
 * greens it planned from the two per-kind columns.
 */

jest.setTimeout(120_000);

beforeAll(async () => {
  await acquireDbLock();
});

afterAll(async () => {
  releaseDbLock();
  await pool.end();
});

describe('the seeded plan', () => {
  it('gives every phase of every junction a row', async () => {
    const junctions = await JunctionModel.getAll();
    const counts = await pool.query<{ junction_id: string; n: string; phases: string }>(
      `SELECT j.id AS junction_id, COUNT(t.phase_idx)::text AS n, jsonb_array_length(j.phases)::text AS phases
         FROM junction_def j LEFT JOIN phase_timing t ON t.junction_id = j.id
        GROUP BY j.id`
    );
    expect(counts.rows).toHaveLength(junctions.length);
    for (const row of counts.rows) expect(row.n).toBe(row.phases);
  });

  it('copies each junction’s own through and left green onto the phases of that kind', async () => {
    const rows = await pool.query<{
      id: string;
      dur: string;
      green: string;
      thru: string | null;
      left_phase: string | null;
    }>(
      `SELECT j.id, phase.value->>'dur' AS dur, t.green, d.thru, d.left_phase
         FROM junction_def j
         CROSS JOIN LATERAL jsonb_array_elements(j.phases) WITH ORDINALITY AS phase(value, ord)
         JOIN phase_timing t ON t.junction_id = j.id AND t.phase_idx = phase.ord - 1
         LEFT JOIN phase_durations d ON d.junction_id = j.id`
    );
    expect(rows.rows.length).toBeGreaterThan(0);
    for (const row of rows.rows) {
      const expected = row.dur === 'left' ? row.left_phase : row.thru;
      expect([row.id, row.dur, Number(row.green)]).toEqual([
        row.id,
        row.dur,
        Number(expected ?? (row.dur === 'left' ? DEFAULT_DURATIONS.left : DEFAULT_DURATIONS.thru)),
      ]);
    }
  });

  it('starts every range at the controller’s own bounds, with no AI range', async () => {
    const rows = await pool.query<{ min_green: string; max_green: string; ai: string }>(
      `SELECT min_green, max_green, (ai_min_green IS NULL AND ai_max_green IS NULL)::text AS ai
         FROM phase_timing`
    );
    expect(rows.rows.length).toBeGreaterThan(0);
    for (const row of rows.rows) {
      expect([Number(row.min_green), Number(row.max_green), row.ai]).toEqual([5, 60, 'true']);
    }
  });
});

describe('a plan read from the new table', () => {
  it('plans the same greens as the two per-kind columns did', async () => {
    const junctions = await JunctionModel.getAll();
    const legacy = await pool.query<{ junction_id: string; thru: string; left_phase: string }>(
      'SELECT junction_id, thru, left_phase FROM phase_durations'
    );
    const stored = new Map(legacy.rows.map((row) => [row.junction_id, row]));

    for (const junction of junctions.slice(0, 8)) {
      const def = toSimDef(junction);
      const plan = await readJunctionPlan(def);
      const durations = stored.get(junction.id);
      const kinds = def.phases.map((phase) => phase.dur);
      // Only the kinds this junction actually has are compared: a stored left
      // on a junction with no left phase was never used by anything.
      if (kinds.includes('thru')) expect(plan.thru).toBe(Number(durations?.thru));
      if (kinds.includes('left')) expect(plan.left).toBe(Number(durations?.left_phase));
      expect(plan.timings).toHaveLength(def.phases.length);
    }
  });

  it('runs a junction to the same phase timings either way', async () => {
    const junction = (await JunctionModel.getAll())[0];
    const def = toSimDef(junction);
    const plan = await readJunctionPlan(def);
    const durations = await pool.query<{
      thru: string;
      left_phase: string;
      yellow: string;
      allred: string;
      truck_share: string;
    }>(
      'SELECT thru, left_phase, yellow, allred, truck_share FROM phase_durations WHERE junction_id = $1',
      [junction.id]
    );

    const options = {
      yellow: plan.yellow,
      allred: plan.allred,
      truck: plan.truck,
      demand: [],
      seed: 11,
    };
    const fromPlan = createSimState(def, { ...options, thru: plan.thru, left: plan.left });
    const fromColumns = createSimState(def, {
      ...options,
      thru: Number(durations.rows[0].thru),
      left: Number(durations.rows[0].left_phase),
    });

    // Fixed mode plans from the greens alone, so the two must agree exactly.
    fromPlan.ctl.mode = 'fixed';
    fromColumns.ctl.mode = 'fixed';
    for (let t = 0; t < 120; t += 1 / 30) {
      step(fromPlan, 1 / 30);
      step(fromColumns, 1 / 30);
    }

    for (let phase = 0; phase < def.phases.length; phase += 1) {
      expect(planDur(fromPlan, phase)).toBe(planDur(fromColumns, phase));
    }
    expect(fromPlan.stats.served).toBe(fromColumns.stats.served);
    expect(fromPlan.stats.waitSum).toBe(fromColumns.stats.waitSum);
  });
});

describe('the model', () => {
  it('hands back numbers, not the strings NUMERIC comes back as', async () => {
    const junction = (await JunctionModel.getAll())[0];
    const rows = await PhaseTimingModel.list(junction.id);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(typeof row.green).toBe('number');
      expect(typeof row.min_green).toBe('number');
      expect(typeof row.max_green).toBe('number');
      expect(row.ai_min_green).toBeNull();
    }
  });

  it('writes one phase without touching the others', async () => {
    const junction = (await JunctionModel.getAll())[0];
    const before = await PhaseTimingModel.list(junction.id);
    const target = before[0];

    const written = await PhaseTimingModel.update(junction.id, 0, { green: 22 });
    expect(written.green).toBe(22);

    const after = await PhaseTimingModel.list(junction.id);
    expect(after[0].green).toBe(22);
    expect(after[0].min_green).toBe(target.min_green);
    expect(after.slice(1)).toEqual(before.slice(1));

    // Put it back, so the suite leaves the plan as it found it.
    await PhaseTimingModel.update(junction.id, 0, { green: target.green });
  });

  it('sets every phase of a kind, which is what a thru or left patch means', async () => {
    const junction = (await JunctionModel.getAll())[0];
    const def = toSimDef(junction);
    const kinds = def.phases.map((phase) => phase.dur);
    const before = await PhaseTimingModel.list(junction.id);

    const after = await PhaseTimingModel.setGreenForKind(junction.id, kinds, 'thru', 18);
    for (const row of after) {
      expect([row.phase_idx, row.green]).toEqual([
        row.phase_idx,
        kinds[row.phase_idx] === 'thru' ? 18 : before[row.phase_idx].green,
      ]);
    }

    for (const row of before) {
      await PhaseTimingModel.update(junction.id, row.phase_idx, { green: row.green });
    }
  });
});

describe('re-seeding after a phase rebuild', () => {
  it('keeps a phase that still has the same index and kind, and resets the rest', async () => {
    const junction = (await JunctionModel.getAll())[0];
    const def = toSimDef(junction);
    const kinds = def.phases.map((phase) => phase.dur);
    const original = await PhaseTimingModel.list(junction.id);

    // Give one phase a value of its own, so keeping it is observable.
    await PhaseTimingModel.update(junction.id, 0, { green: 21, min_green: 6, max_green: 55 });

    try {
      // The rebuild turns phase 1 into a left phase and drops the last one.
      const after = ['left', ...kinds.slice(1, -1)];
      const changes = await reseedForPhases(
        (text, values) => pool.query(text, values),
        junction.id,
        kinds,
        after
      );

      const rows = await PhaseTimingModel.list(junction.id);
      expect(rows).toHaveLength(after.length);
      // Index 0 changed kind, so it starts again at the default for a left phase.
      expect([rows[0].green, rows[0].min_green, rows[0].max_green]).toEqual([7, 5, 60]);
      // Index 1 kept its kind, so it kept its own values.
      expect([rows[1].green, rows[1].min_green, rows[1].max_green]).toEqual([
        original[1].green,
        original[1].min_green,
        original[1].max_green,
      ]);

      expect(changes).toEqual([
        { phase: 1, from: `${kinds[0]} 21 s`, to: 'left 7 s' },
        {
          phase: after.length + 1,
          from: `${kinds[kinds.length - 1]} ${original[original.length - 1].green} s`,
          to: 'nothing',
        },
      ]);
    } finally {
      // Put the plan back exactly as it was: a re-seed would reset whatever the
      // rebuild changed, and this junction's own values are not the defaults.
      await pool.query('DELETE FROM phase_timing WHERE junction_id = $1', [junction.id]);
      for (const row of original) {
        await pool.query(
          `INSERT INTO phase_timing (junction_id, phase_idx, green, min_green, max_green)
           VALUES ($1, $2, $3, $4, $5)`,
          [junction.id, row.phase_idx, row.green, row.min_green, row.max_green]
        );
      }
    }
  });
});

describe('the limits', () => {
  it('refuses a green outside the limit for the phase’s kind', () => {
    expect(phaseTimingRefusal({ green: 6 }, 'thru')).toContain('thru');
    expect(phaseTimingRefusal({ green: 6 }, 'left')).toBeNull();
    expect(phaseTimingRefusal({ green: 61 }, 'left')).toContain('left');
    expect(phaseTimingRefusal({ green: 121 }, 'thru')).toContain('thru');
    expect(phaseTimingRefusal({ green: TIMING_LIMITS.thru.max }, 'thru')).toBeNull();
  });

  it('refuses a range outside the safety bounds, or one that cannot open', () => {
    expect(phaseTimingRefusal({ minGreen: 4 }, 'thru')).toContain('shortest');
    expect(phaseTimingRefusal({ maxGreen: 61 }, 'thru')).toContain('longest');
    expect(phaseTimingRefusal({ minGreen: 20, maxGreen: 20 }, 'thru')).toContain('more than');
    expect(phaseTimingRefusal({ minGreen: 5, maxGreen: 60 }, 'thru')).toBeNull();
  });

  it('checks a whole plan against the junction’s phase kinds', () => {
    const kinds = ['thru', 'left', 'thru'] as const;
    expect(
      planRefusal({ yellow: 3, allred: 2, phases: [{ idx: 0, green: 20 }] }, kinds)
    ).toBeNull();
    expect(planRefusal({ yellow: 2 }, kinds)).toContain('yellow');
    expect(planRefusal({ phases: [{ idx: 1, green: 90 }] }, kinds)).toContain('phase 2');
    expect(planRefusal({ phases: [{ idx: 9, green: 20 }] }, kinds)).toContain('no phase 10');
  });
});
