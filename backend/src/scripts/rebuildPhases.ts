/**
 * Re-plans the phases of the junctions already in the database, using the
 * same planner as the seed (engine/sim/phasePlan.ts), without re-reading
 * OpenStreetMap. Only `junction_def.phases` changes; ids, geometry, legs and
 * everything that references a junction are left as they are.
 *
 * A junction's timing plan is per phase, so a rebuild re-seeds it too: a phase
 * that keeps its index and its kind keeps its green and its range, and one
 * that does not starts at the default for its new kind. Every change is
 * written to the audit log, so a timing is never silently lost.
 *
 *   npm run db:rebuild-phases --workspace=backend
 *
 * Restart the backend afterwards: the simulator reads phases at startup.
 */
import pool from '../config/db';
import { logger } from '../config/logger';
import { buildPhases } from '../engine/sim/phasePlan';
import { AuditModel } from '../models/audit.model';
import { reseedForPhases } from '../models/phaseTiming.model';

interface Row {
  id: string;
  code: string;
  leg_angles: number[];
  leg_names: string[];
  geometry: { hw?: number };
  phases: { name: string; dur: string }[];
}

async function main(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<Row>(
      'SELECT id, code, leg_angles, leg_names, geometry, phases FROM junction_def ORDER BY code'
    );
    // Audited after the commit, so a row never describes a plan that rolled back.
    const reseeded: Array<{
      junctionId: string;
      before: string[];
      after: string[];
      changes: Array<{ phase: number; from: string; to: string }>;
    }> = [];
    for (const row of rows) {
      const phases = buildPhases(row.leg_angles, row.leg_names, row.geometry.hw ?? 34);
      const before = row.phases.map((phase) => phase.dur);
      const after = phases.map((phase) => phase.dur);

      await client.query('UPDATE junction_def SET phases = $2::jsonb WHERE id = $1', [
        row.id,
        JSON.stringify(phases),
      ]);

      const changes = await reseedForPhases(
        (text, values) => client.query(text, values),
        row.id,
        before,
        after
      );

      logger.info(
        { code: row.code, before: row.phases.map((p) => p.name), after: phases.map((p) => p.name) },
        'phases rebuilt'
      );

      if (changes.length > 0) reseeded.push({ junctionId: row.id, before, after, changes });
    }
    await client.query('COMMIT');

    for (const entry of reseeded) {
      await AuditModel.append({
        actorId: null,
        actorRole: null,
        junctionId: entry.junctionId,
        action: 'junction.timing_reseeded',
        before: { phases: entry.before },
        after: { phases: entry.after, changes: entry.changes, via: 'system: rebuild-phases' },
      });
    }
    logger.info({ junctions: rows.length, reseeded: reseeded.length }, 'phase rebuild complete');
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
