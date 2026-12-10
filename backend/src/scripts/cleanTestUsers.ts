/**
 * Removes the maintainer accounts the test suites left in the development
 * database, along with their zone assignments.
 *
 *   npm run db:clean-test-users --workspace=backend          # dry run
 *   npm run db:clean-test-users --workspace=backend -- --yes # delete
 *
 * Only accounts whose username matches a pattern the suites use are matched,
 * and only MAINTAINER accounts — an administrator is never touched. The audit
 * entries stay: `actor_id` becomes null when the account goes, so the console
 * shows "deleted user" for them.
 */
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'backend', '.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

/** The usernames the backend suites create. */
const TEST_PATTERNS = ['^holder\\d+$', '^other\\d+$', '^outsider\\d+$', '^verifier_.*$'];

const apply = process.argv.includes('--yes');

const log = (line: string): void => void process.stdout.write(`${line}\n`);

const DATABASE = process.env.DB_NAME || 'mydb';

const client = new Client({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT) || 5432,
  user: process.env.DB_USER || 'admin',
  password: process.env.DB_PASSWORD || 'admin',
  database: DATABASE,
});

const WHERE = `role = 'MAINTAINER' AND username ~ ANY($1::text[])`;

async function main(): Promise<void> {
  await client.connect();

  // The suites run against a database whose name ends in _test; this script
  // must never delete the fixtures they just created there.
  if (DATABASE.endsWith('_test')) {
    log(`✗ refusing to run against the test database ${DATABASE}`);
    process.exitCode = 1;
    return;
  }

  log(`database: ${DATABASE}`);

  const users = await client.query<{ id: number; username: string; created_at: Date }>(
    `SELECT id, username, created_at FROM users WHERE ${WHERE} ORDER BY id`,
    [TEST_PATTERNS]
  );
  const assignments = await client.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM maintainer_subsystem
      WHERE user_id IN (SELECT id FROM users WHERE ${WHERE})`,
    [TEST_PATTERNS]
  );
  const assignmentCount = Number(assignments.rows[0]?.n ?? 0);

  log(`matched accounts:     ${users.rowCount}`);
  log(`matched assignments: ${assignmentCount}`);
  for (const row of users.rows) {
    log(
      `  ${String(row.id).padStart(4)}  ${row.username.padEnd(26)} ${row.created_at.toISOString()}`
    );
  }

  if (!apply) {
    log('\nDry run. Nothing was deleted. Re-run with --yes to delete.');
    return;
  }

  if (users.rowCount === 0) {
    log('\nNothing to delete.');
    return;
  }

  await client.query('BEGIN');
  try {
    // The assignments cascade, but deleting them first keeps the reported
    // count honest if that cascade is ever dropped.
    const removedAssignments = await client.query(
      `DELETE FROM maintainer_subsystem WHERE user_id IN (SELECT id FROM users WHERE ${WHERE})`,
      [TEST_PATTERNS]
    );
    const deleted = await client.query(`DELETE FROM users WHERE ${WHERE}`, [TEST_PATTERNS]);
    await client.query('COMMIT');
    log(`\nDeleted ${deleted.rowCount} accounts and ${removedAssignments.rowCount} assignments.`);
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
