/**
 * Removes what verifying the console-wide assistant left in the development
 * database: the maintainers those runs created, their invites, the action
 * cards and the conversations.
 *
 *   npm run db:clean-verification --workspace=backend          # dry run
 *   npm run db:clean-verification --workspace=backend -- --yes # delete
 *
 * Every conversation in the database goes, so read the dry run first. The
 * audit entries stay: `actor_id` becomes null when an account goes, so the
 * console shows "deleted user" for them.
 */
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'backend', '.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

/** The maintainers the verification runs created. */
const USERNAMES = ['sabbir', 'nusrat', 'tanvir.ahmed'];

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

const PEOPLE = `role = 'MAINTAINER' AND username = ANY($1::text[])`;

async function main(): Promise<void> {
  await client.connect();

  // The suites run against a database whose name ends in _test; this script
  // must never delete what they created there.
  if (DATABASE.endsWith('_test')) {
    log(`✗ refusing to run against the test database ${DATABASE}`);
    process.exitCode = 1;
    return;
  }

  log(`database: ${DATABASE}`);

  const people = await client.query<{ id: number; username: string; created_at: Date }>(
    `SELECT id, username, created_at FROM users WHERE ${PEOPLE} ORDER BY id`,
    [USERNAMES]
  );
  const invites = await client.query<{ n: string; open: string }>(
    `SELECT COUNT(*)::text AS n,
            COUNT(*) FILTER (WHERE used_at IS NULL)::text AS open
       FROM invite WHERE user_id IN (SELECT id FROM users WHERE ${PEOPLE})`,
    [USERNAMES]
  );
  const conversations = await client.query<{ id: string; title: string; created_at: Date }>(
    'SELECT id, title, created_at FROM ai_conversation ORDER BY id'
  );
  const messages = await client.query<{ n: string }>('SELECT COUNT(*)::text AS n FROM ai_message');
  const actions = await client.query<{ n: string }>('SELECT COUNT(*)::text AS n FROM ai_action');

  log(`matched accounts:   ${people.rowCount}`);
  for (const row of people.rows) {
    log(
      `  ${String(row.id).padStart(4)}  ${row.username.padEnd(26)} ${row.created_at.toISOString()}`
    );
  }
  log(`their invites:      ${invites.rows[0].n} (${invites.rows[0].open} still open)`);
  log(`conversations:      ${conversations.rowCount}`);
  for (const row of conversations.rows) {
    log(`  ${row.id.padStart(4)}  ${row.created_at.toISOString()}  ${row.title}`);
  }
  log(`their messages:     ${messages.rows[0].n}`);
  log(`action cards:       ${actions.rows[0].n}`);

  if (!apply) {
    log('\nDry run. Nothing was deleted. Re-run with --yes to delete.');
    return;
  }

  if (people.rowCount === 0 && conversations.rowCount === 0 && Number(actions.rows[0].n) === 0) {
    log('\nNothing to delete.');
    return;
  }

  await client.query('BEGIN');
  try {
    const deletedActions = await client.query('DELETE FROM ai_action');
    const deletedMessages = await client.query('DELETE FROM ai_message');
    const deletedConversations = await client.query('DELETE FROM ai_conversation');
    const deletedInvites = await client.query(
      `DELETE FROM invite WHERE user_id IN (SELECT id FROM users WHERE ${PEOPLE})`,
      [USERNAMES]
    );
    const deletedPeople = await client.query(`DELETE FROM users WHERE ${PEOPLE}`, [USERNAMES]);
    await client.query('COMMIT');
    log(
      `\nDeleted ${deletedPeople.rowCount} accounts, ${deletedInvites.rowCount} invites, ` +
        `${deletedConversations.rowCount} conversations, ${deletedMessages.rowCount} messages ` +
        `and ${deletedActions.rowCount} action cards. The audit entries stay.`
    );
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
