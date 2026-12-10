/**
 * Creates and runs the six scenarios the approved Experiments design was built
 * on, so the page has real content to show.
 *
 *   npm run exp:seed-demo --workspace=backend
 *
 * Every scenario is a real run of the simulator: the same seed for both modes,
 * so the arrivals are identical and the controller is the only variable. The
 * script is idempotent — a scenario whose name already exists is left alone.
 */
import pool from '../config/db';
import { ExperimentRunner } from '../engine/experimentRunner';
import { logger } from '../config/logger';

const DURATION_S = 900;
const MODES = ['fixed', 'actuated'] as const;

const SCENARIOS: Array<{ name: string; code: string; seed: number; demand: number[] }> = [
  { name: 'Evening peak, balanced', code: 'T14', seed: 7101, demand: [30, 30, 30, 30] },
  { name: 'Off-peak', code: 'T14', seed: 7102, demand: [12, 10, 12, 10] },
  { name: 'Greater Road, east–west tidal flow', code: 'T01', seed: 7103, demand: [45, 15, 40, 12] },
  { name: 'New Market, Y-junction rush', code: 'T07', seed: 7104, demand: [28, 22, 26] },
  { name: 'Upashahar T, side-road surge', code: 'T16', seed: 7105, demand: [18, 34, 16] },
  { name: 'Station Road, default demand', code: 'T20', seed: 7106, demand: [20, 20, 20, 20] },
];

async function main(): Promise<void> {
  const admin = await pool.query<{ id: number }>(
    "SELECT id FROM users WHERE role = 'ADMIN' ORDER BY id LIMIT 1"
  );
  const createdBy = admin.rows[0]?.id;
  if (!createdBy) throw new Error('no administrator exists; run the migrations first');

  for (const scenario of SCENARIOS) {
    const junction = await pool.query<{ id: string; legs: number }>(
      'SELECT id, legs FROM junction_def WHERE code = $1',
      [scenario.code]
    );
    const row = junction.rows[0];
    if (!row) {
      logger.warn({ code: scenario.code }, 'junction not in the seed; skipping');
      continue;
    }
    if (scenario.demand.length !== row.legs) {
      throw new Error(
        `${scenario.name}: demand has ${scenario.demand.length} entries but ${scenario.code} has ${row.legs} approaches`
      );
    }

    const existing = await pool.query<{ id: string }>(
      'SELECT id FROM experiments WHERE name = $1 AND junction_id = $2',
      [scenario.name, row.id]
    );
    if (existing.rowCount) {
      logger.info({ name: scenario.name }, 'already seeded; skipping');
      continue;
    }

    const id = await ExperimentRunner.create(
      {
        junctionId: row.id,
        name: scenario.name,
        modes: [...MODES],
        durationS: DURATION_S,
        demand: scenario.demand,
        seed: scenario.seed,
      },
      createdBy
    );
    await ExperimentRunner.run(id);
    logger.info({ id, name: scenario.name, code: scenario.code }, 'demo experiment complete');
  }
}

void main()
  .catch((err) => {
    logger.error({ err }, 'demo experiment seed failed');
    process.exitCode = 1;
  })
  .finally(() => void pool.end());
