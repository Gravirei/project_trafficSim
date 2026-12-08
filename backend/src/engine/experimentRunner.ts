import pool from '../config/db';
import { createSimState } from './sim/state';
import { step } from './sim/step';
import { DEFAULT_DURATIONS } from './sim/constants';
import { toSimDef } from './sim/defs';
import { JunctionModel } from '../models/junction.model';
import { PhaseDurationModel } from '../models/phaseDuration.model';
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

export interface ExperimentRequest {
  junctionId: string;
  name: string;
  modes: Mode[];
  durationS: number;
  demand: number[];
  seed: number;
}

export interface ModeResult {
  mode: Mode;
  served: number;
  avgWait: number;
  p95Queue: number;
  peakQueue: number;
  throughput: number;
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
  seed: number
): Promise<ModeResult> {
  const row = await JunctionModel.getById(junctionId);
  if (!row) throw new Error(`junction not found: ${junctionId}`);

  const def = toSimDef(row);
  const durations = await PhaseDurationModel.getByJunctionId(junctionId);

  const S = createSimState(def, {
    thru: durations?.thru ?? DEFAULT_DURATIONS.thru,
    left: durations?.left ?? DEFAULT_DURATIONS.left,
    yellow: durations?.yellow ?? DEFAULT_DURATIONS.yellow,
    allred: durations?.allred ?? DEFAULT_DURATIONS.allred,
    truck: (durations?.truck_share ?? DEFAULT_DURATIONS.truck / 100) * 100,
    demand,
    seed,
  });

  S.ctl.mode = mode;

  const queueSamples: number[] = [];
  const steps = Math.round(durationS * TICK_HZ);
  // Sample the total queue once a simulated second, not every tick, so the
  // percentile is over comparable observations.
  const sampleEvery = TICK_HZ;

  for (let i = 0; i < steps; i++) {
    step(S, DT);
    if (i % sampleEvery === 0) {
      queueSamples.push(S.vehs.filter((v) => v.s < v.path.stopS).length);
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
  };
}

export const ExperimentRunner = {
  /** Creates the experiment row and returns its id. */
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
             (experiment_id, mode, served, avg_wait, p95_queue, peak_queue, throughput)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (experiment_id, mode) DO UPDATE SET
             served = EXCLUDED.served, avg_wait = EXCLUDED.avg_wait,
             p95_queue = EXCLUDED.p95_queue, peak_queue = EXCLUDED.peak_queue,
             throughput = EXCLUDED.throughput`,
          [experimentId, r.mode, r.served, r.avgWait, r.p95Queue, r.peakQueue, r.throughput]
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
    name: string;
    seed: string;
    duration_s: number;
    demand_profile: number[];
    modes: Mode[];
    status: string;
    error: string | null;
    created_at: string;
    completed_at: string | null;
    runs: (ModeResult & { id: string })[];
  } | null> {
    const row = await pool.query(
      `SELECT id, junction_id, name, seed, duration_s, demand_profile, modes,
              status, error, created_at, completed_at
         FROM experiments WHERE id = $1`,
      [experimentId]
    );
    const experiment = row.rows[0];
    if (!experiment) return null;

    const runs = await pool.query(
      `SELECT id, mode, served, avg_wait, p95_queue, peak_queue, throughput
         FROM experiment_runs WHERE experiment_id = $1 ORDER BY avg_wait ASC`,
      [experimentId]
    );

    return {
      ...experiment,
      runs: runs.rows.map((r) => ({
        id: r.id,
        mode: r.mode,
        served: r.served,
        avgWait: Number(r.avg_wait),
        p95Queue: Number(r.p95_queue),
        peakQueue: r.peak_queue,
        throughput: Number(r.throughput),
      })),
    };
  },

  async list(junctionIds: string[] | null): Promise<
    Array<{
      id: string;
      junction_id: string;
      name: string;
      status: string;
      modes: Mode[];
      created_at: string;
      completed_at: string | null;
    }>
  > {
    const params: unknown[] = [];
    const where =
      junctionIds === null ? '' : `WHERE junction_id = ANY($${params.push(junctionIds)}::text[])`;
    const result = await pool.query(
      `SELECT id, junction_id, name, status, modes, created_at, completed_at
         FROM experiments ${where} ORDER BY created_at DESC LIMIT 50`,
      params
    );
    return result.rows;
  },
};
