/**
 * Re-plans the phases of the junctions already in the database, using the
 * same planner as the seed (engine/sim/phasePlan.ts), without re-reading
 * OpenStreetMap. Only `junction_def.phases` changes; ids, geometry, legs and
 * everything that references a junction are left as they are.
 *
 *   npm run db:rebuild-phases --workspace=backend
 *
 * Restart the backend afterwards: the simulator reads phases at startup.
 */
import pool from '../config/db';
import { logger } from '../config/logger';
import { buildPhases } from '../engine/sim/phasePlan';

interface Row {
  id: string;
  code: string;
  leg_angles: number[];
  leg_names: string[];
  geometry: { hw?: number };
  phases: { name: string }[];
}

async function main(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<Row>(
      'SELECT id, code, leg_angles, leg_names, geometry, phases FROM junction_def ORDER BY code'
    );
    for (const row of rows) {
      const phases = buildPhases(row.leg_angles, row.leg_names, row.geometry.hw ?? 34);
      await client.query('UPDATE junction_def SET phases = $2::jsonb WHERE id = $1', [
        row.id,
        JSON.stringify(phases),
      ]);
      logger.info(
        { code: row.code, before: row.phases.map((p) => p.name), after: phases.map((p) => p.name) },
        'phases rebuilt'
      );
    }
    await client.query('COMMIT');
    logger.info({ junctions: rows.length }, 'phase rebuild complete');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

void main().catch((err) => {
  logger.error({ err }, 'phase rebuild failed');
  process.exitCode = 1;
});
