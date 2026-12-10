/**
 * Deletes the experiments the backend test suite used to leave in the
 * development database, along with their runs.
 *
 *   npm run db:clean-test-experiments --workspace=backend          # dry run
 *   npm run db:clean-test-experiments --workspace=backend -- --yes # delete
 *
 * Only rows that are unmistakably test fixtures are matched: the two names the
 * suite uses, at the 60-second duration it runs. An experiment an operator
 * happens to have called "listable" at 60 s would also be removed, so the dry
 * run prints the list before anything is deleted.
 */
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'backend', '.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const TEST_NAMES = ['test comparison', 'listable'];
const TEST_DURATION_S = 60;

const apply = process.argv.includes('--yes');

const log = (line: string): void => void process.stdout.write(`${line}\n`);

const client = new Client({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT) || 5432,
  user: process.env.DB_USER || 'admin',
  password: process.env.DB_PASSWORD || 'admin',
  database: process.env.DB_NAME || 'mydb',
});

async function main(): Promise<void> {
  await client.connect();
  const where = 'name = ANY($1::text[]) AND duration_s = $2';

  const experiments = await client.query<{ id: string; name: string; created_at: Date }>(
    `SELECT id, name, created_at FROM experiments WHERE ${where} ORDER BY id`,
    [TEST_NAMES, TEST_DURATION_S]
  );
  const runs = await client.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM experiment_runs
      WHERE experiment_id IN (SELECT id FROM experiments WHERE ${where})`,
    [TEST_NAMES, TEST_DURATION_S]
  );
  const runCount = Number(runs.rows[0]?.n ?? 0);

  log(`database: ${client.database}`);
  log(`matched experiments: ${experiments.rowCount}`);
  log(`matched runs:        ${runCount}`);
  for (const row of experiments.rows.slice(0, 10)) {
    log(`  ${row.id}  ${row.name}  ${row.created_at.toISOString()}`);
  }
  if (experiments.rowCount && experiments.rowCount > 10) {
    log(`  … and ${experiments.rowCount - 10} more`);
  }

  if (!apply) {
    log('\nDry run. Nothing was deleted. Re-run with --yes to delete.');
    return;
  }

  if (experiments.rowCount === 0) {
    log('\nNothing to delete.');
    return;
  }

  await client.query('BEGIN');
  try {
    // experiment_runs cascades on experiment_id, so deleting the experiments
    // removes the runs; the explicit delete keeps the reported count honest
    // if the cascade is ever dropped.
    await client.query(
      `DELETE FROM experiment_runs
        WHERE experiment_id IN (SELECT id FROM experiments WHERE ${where})`,
      [TEST_NAMES, TEST_DURATION_S]
    );
    const deleted = await client.query(`DELETE FROM experiments WHERE ${where}`, [
      TEST_NAMES,
      TEST_DURATION_S,
    ]);
    await client.query('COMMIT');
    log(`\nDeleted ${deleted.rowCount} experiments and ${runCount} runs.`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

void main()
  .catch((err) => {
    console.error('✗ cleanup failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => void client.end());
