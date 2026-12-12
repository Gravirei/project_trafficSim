import pool from '../config/db';
import { createSimState } from './sim/state';
import { step } from './sim/step';
import { toSimDef } from './sim/defs';
import { JunctionModel } from '../models/junction.model';
import { readJunctionPlan } from './sim/plan';
import { logger } from '../config/logger';
import type { Mode } from './sim/types';

/**
 * Runs a control-mode comparison.
 *
 * Each mode gets its own simulation built from the junction definition with the
 * same seed and the same demand, so the arrivals are identical and the only
 * variable is the controller. Nothing here touches the live junction: the
 * sandbox state is created, stepped and discarded.
 */

const TICK_HZ = 30;
const DT = 1 / TICK_HZ;
/** Simulated seconds between the points of a run's stored series. */
const SERIES_EVERY_S = 15;

export interface ExperimentRequest {
  junctionId: string;
  name: string;
  modes: Mode[];
  durationS: number;
  demand: number[];
  seed: number;
}

/** The controller parameters one side of a variant run runs with. */
export interface VariantParams {
  /** Fixed-mode green per phase; a phase left out keeps the stored one. */
  greens?: number[];
  minGreens?: number[];
  maxGreens?: number[];
}

export interface VariantRequest {
  junctionId: string;
  name: string;
  seed: number;
  durationS: number;
  demand: number[];
  current: { mode: Mode; params?: VariantParams };
  proposed: { mode: Mode; params?: VariantParams };
  createdBy: number;
}

export interface VariantResult {
  experimentId: number;
  current: ModeResult;
  proposed: ModeResult;
}

export interface SeriesPoint {
  /** Simulated seconds since the run started. */
  t: number;
  queue: number;
  served: number;
}

export interface ModeResult {
  mode: Mode;
  served: number;
  avgWait: number;
  p95Queue: number;
  peakQueue: number;
  throughput: number;
  /** Longest wait any vehicle in the run experienced. */
  maxWait: number;
  /** Queue and served every 15 simulated seconds; null for runs before V018. */
  series: SeriesPoint[] | null;
}

/** Deterministic seed from a string, so a rerun reproduces the same traffic. */
export function seedFrom(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0 || 1;
}

/**
 * Runs one mode in a sandbox and returns its metrics. The live junction is not
 * read or written.
 */
async function runMode(
  junctionId: string,
  mode: Mode,
  durationS: number,
  demand: number[],
  seed: number,
  params?: VariantParams
): Promise<ModeResult> {
  const row = await JunctionModel.getById(junctionId);
  if (!row) throw new Error(`junction not found: ${junctionId}`);

  const def = toSimDef(row);
  const plan = await readJunctionPlan(def);

  const S = createSimState(def, {
    greens: plan.timings.map((row) => row.green),
    minGreens: plan.timings.map((row) => row.min_green),
    maxGreens: plan.timings.map((row) => row.max_green),
    aiMin: plan.timings.map((row) => row.ai_min_green),
    aiMax: plan.timings.map((row) => row.ai_max_green),
    yellow: plan.yellow,
    allred: plan.allred,
    truck: plan.truck,
    demand,
    seed,
  });

  S.ctl.mode = mode;
  // A variant run differs from the live junction only in these parameters.
  for (const [idx] of def.phases.entries()) {
    if (params?.greens?.[idx] !== undefined) S.G.greens[idx] = params.greens[idx];
    if (params?.minGreens?.[idx] !== undefined) S.G.minGreens[idx] = params.minGreens[idx];
    if (params?.maxGreens?.[idx] !== undefined) S.G.maxGreens[idx] = params.maxGreens[idx];
  }

  const queueSamples: number[] = [];
  const series: SeriesPoint[] = [];
  const steps = Math.round(durationS * TICK_HZ);
  // Sample the total queue once a simulated second, not every tick, so the
  // percentile is over comparable observations.
  const sampleEvery = TICK_HZ;
  // The stored series is coarser still: one point every 15 simulated seconds
  // is what the queue-over-time chart can read.
  const seriesEvery = SERIES_EVERY_S * TICK_HZ;
  const totalQueue = () => S.vehs.filter((v) => v.s < v.path.stopS).length;

  for (let i = 0; i < steps; i++) {
    step(S, DT);
    if (i % sampleEvery === 0) queueSamples.push(totalQueue());
    if (i % seriesEvery === 0) {
      series.push({ t: i * DT, queue: totalQueue(), served: S.stats.served });
    }
  }

  queueSamples.sort((a, b) => a - b);
  const p95Index = Math.min(queueSamples.length - 1, Math.floor(queueSamples.length * 0.95));

  return {
    mode,
    served: S.stats.served,
    avgWait: S.stats.served > 0 ? S.stats.waitSum / S.stats.served : 0,
    p95Queue: queueSamples.length > 0 ? queueSamples[p95Index] : 0,
    peakQueue: queueSamples.length > 0 ? Math.max(...queueSamples) : 0,
    throughput: durationS > 0 ? (S.stats.served / durationS) * 60 : 0,
    maxWait: S.stats.waitMax,
    series,
  };
}

export const ExperimentRunner = {
  /** Creates the experiment row and returns its id. */
  /**
   * Runs the same junction, seed and demand twice: once as it is, once with
   * the proposed change. Stored as a normal experiment marked `agent`, so the
   * "open the experiment" link in the inbox works.
   */
  async runVariant(request: VariantRequest): Promise<VariantResult> {
    const modes = [...new Set([request.current.mode, request.proposed.mode])];
    const result = await pool.query<{ id: string }>(
      `INSERT INTO experiments
         (junction_id, created_by, name, seed, duration_s, demand_profile, modes, source)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, 'agent')
       RETURNING id`,
      [
        request.junctionId,
        request.createdBy,
        request.name,
        request.seed,
        request.durationS,
        JSON.stringify(request.demand),
        modes,
      ]
    );
    const experimentId = Number(result.rows[0].id);

    const sides: Array<{ variant: string; side: VariantRequest['current'] }> = [
      { variant: 'current', side: request.current },
      { variant: 'proposed', side: request.proposed },
    ];

    const runs: ModeResult[] = [];
    for (const { variant, side } of sides) {
      const run = await runMode(
        request.junctionId,
        side.mode,
        request.durationS,
        request.demand,
        request.seed,
        side.params
      );
      runs.push(run);
      await pool.query(
        `INSERT INTO experiment_runs
           (experiment_id, mode, variant, served, avg_wait, p95_queue, peak_queue, throughput,
            max_wait, series)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
         ON CONFLICT (experiment_id, mode, variant) DO UPDATE SET
           served = EXCLUDED.served, avg_wait = EXCLUDED.avg_wait,
           p95_queue = EXCLUDED.p95_queue, peak_queue = EXCLUDED.peak_queue,
           throughput = EXCLUDED.throughput, max_wait = EXCLUDED.max_wait,
           series = EXCLUDED.series`,
        [
          experimentId,
          run.mode,
          variant,
          run.served,
          run.avgWait,
          run.p95Queue,
          run.peakQueue,
          run.throughput,
          run.maxWait,
          JSON.stringify(run.series),
        ]
      );
    }

    await pool.query(
      "UPDATE experiments SET status = 'complete', completed_at = NOW() WHERE id = $1",
      [experimentId]
    );

    return { experimentId, current: runs[0], proposed: runs[1] };
  },

  async create(request: ExperimentRequest, createdBy: number): Promise<number> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO experiments
         (junction_id, created_by, name, seed, duration_s, demand_profile, modes)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
       RETURNING id`,
      [
        request.junctionId,
        createdBy,
        request.name,
        request.seed,
        request.durationS,
        JSON.stringify(request.demand),
        request.modes,
      ]
    );
    return Number(result.rows[0].id);
  },

  /** Runs every mode and stores the comparison. */
  async run(experimentId: number): Promise<ModeResult[]> {
    const row = await pool.query<{
      junction_id: string;
      seed: string;
      duration_s: number;
      demand_profile: number[];
      modes: Mode[];
    }>(
      'SELECT junction_id, seed, duration_s, demand_profile, modes FROM experiments WHERE id = $1',
      [experimentId]
    );
    const experiment = row.rows[0];
    if (!experiment) throw new Error('experiment not found');

    await pool.query("UPDATE experiments SET status = 'running' WHERE id = $1", [experimentId]);

    try {
      const results: ModeResult[] = [];
      for (const mode of experiment.modes) {
        results.push(
          await runMode(
            experiment.junction_id,
            mode,
            experiment.duration_s,
            experiment.demand_profile,
            Number(experiment.seed)
          )
        );
      }

      for (const r of results) {
        await pool.query(
          `INSERT INTO experiment_runs
             (experiment_id, mode, variant, served, avg_wait, p95_queue, peak_queue, throughput,
              max_wait, series)
           VALUES ($1, $2, '', $3, $4, $5, $6, $7, $8, $9::jsonb)
           ON CONFLICT (experiment_id, mode, variant) DO UPDATE SET
             served = EXCLUDED.served, avg_wait = EXCLUDED.avg_wait,
             p95_queue = EXCLUDED.p95_queue, peak_queue = EXCLUDED.peak_queue,
             throughput = EXCLUDED.throughput, max_wait = EXCLUDED.max_wait,
             series = EXCLUDED.series`,
          [
            experimentId,
            r.mode,
            r.served,
            r.avgWait,
            r.p95Queue,
            r.peakQueue,
            r.throughput,
            r.maxWait,
            JSON.stringify(r.series),
          ]
        );
      }

      await pool.query(
        "UPDATE experiments SET status = 'complete', completed_at = NOW() WHERE id = $1",
        [experimentId]
      );
      return results;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'experiment failed';
      await pool.query(
        "UPDATE experiments SET status = 'failed', error = $2, completed_at = NOW() WHERE id = $1",
        [experimentId, message]
      );
      logger.error({ err, experimentId }, 'experiment failed');
      throw err;
    }
  },

  async get(experimentId: number): Promise<{
    id: string;
    junction_id: string;
    code: string;
    junction_name: string;
    leg_names: string[];
    phase_count: number;
    name: string;
    seed: string;
    duration_s: number;
    demand_profile: number[];
    modes: Mode[];
    status: string;
    error: string | null;
    created_at: string;
    completed_at: string | null;
    created_by: string | null;
    runs: (ModeResult & { id: string; variant: string })[];
  } | null> {
    const row = await pool.query(
      `SELECT e.id, e.junction_id, j.code, j.name AS junction_name, j.leg_names,
              jsonb_array_length(j.phases) AS phase_count,
              e.name, e.seed, e.duration_s, e.demand_profile, e.modes,
              e.status, e.error, e.created_at, e.completed_at, u.username AS created_by
         FROM experiments e
         JOIN junction_def j ON j.id = e.junction_id
         LEFT JOIN users u ON u.id = e.created_by
        WHERE e.id = $1`,
      [experimentId]
    );
    const experiment = row.rows[0];
    if (!experiment) return null;

    const runs = await pool.query(
      `SELECT id, mode, variant, served, avg_wait, p95_queue, peak_queue, throughput, max_wait, series
         FROM experiment_runs WHERE experiment_id = $1 ORDER BY avg_wait ASC`,
      [experimentId]
    );

    return {
      ...experiment,
      phase_count: Number(experiment.phase_count),
      runs: runs.rows.map((r) => ({
        id: r.id,
        mode: r.mode,
        variant: r.variant as string,
        served: r.served,
        avgWait: Number(r.avg_wait),
        p95Queue: Number(r.p95_queue),
        peakQueue: r.peak_queue,
        throughput: Number(r.throughput),
        maxWait: r.max_wait === null ? 0 : Number(r.max_wait),
        series: r.series ?? null,
      })),
    };
  },

  async list(junctionIds: string[] | null): Promise<
    Array<{
      id: string;
      junction_id: string;
      code: string;
      name: string;
      status: string;
      modes: Mode[];
      seed: string;
      duration_s: number;
      created_at: string;
      completed_at: string | null;
      runs: Array<{
        mode: Mode;
        avgWait: number;
        p95Queue: number;
        throughput: number;
        served: number;
      }>;
    }>
  > {
    const params: unknown[] = [];
    const where =
      junctionIds === null ? '' : `WHERE e.junction_id = ANY($${params.push(junctionIds)}::text[])`;
    const result = await pool.query(
      `SELECT e.id, e.junction_id, j.code, e.name, e.status, e.modes, e.seed, e.duration_s,
              e.created_at, e.completed_at
         FROM experiments e
         JOIN junction_def j ON j.id = e.junction_id
         ${where}
        ORDER BY e.created_at DESC LIMIT 50`,
      params
    );

    const ids = result.rows.map((row) => row.id);
    const runs = ids.length
      ? await pool.query(
          `SELECT experiment_id, mode, avg_wait, p95_queue, throughput, served
             FROM experiment_runs WHERE experiment_id = ANY($1::bigint[])`,
          [ids]
        )
      : { rows: [] };

    const byExperiment = new Map<
      string,
      Array<{ mode: Mode; avgWait: number; p95Queue: number; throughput: number; served: number }>
    >();
    for (const run of runs.rows) {
      const key = String(run.experiment_id);
      if (!byExperiment.has(key)) byExperiment.set(key, []);
      byExperiment.get(key)!.push({
        mode: run.mode,
        avgWait: Number(run.avg_wait),
        p95Queue: Number(run.p95_queue),
        throughput: Number(run.throughput),
        served: run.served,
      });
    }

    return result.rows.map((row) => ({
      ...row,
      runs: byExperiment.get(String(row.id)) ?? [],
    }));
  },
};
