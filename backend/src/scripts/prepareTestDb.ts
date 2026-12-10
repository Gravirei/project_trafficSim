/**
 * Creates the backend test database and brings it up to the same shape as the
 * development database: every migration applied, then the junction seed.
 *
 *   npm run db:test:prepare --workspace=backend
 *
 * The suite must never run against `mydb` — see jest.setup.ts and the guard in
 * config/db.ts — so this is the only supported way to get a writable test
 * database.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';
import dotenv from 'dotenv';
import { Client } from 'pg';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'backend', '.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const TEST_DB = process.env.TEST_DB_NAME ?? 'mydb_test';
if (!TEST_DB.endsWith('_test')) {
  console.error(`✗ TEST_DB_NAME must end in _test (got "${TEST_DB}")`);
  process.exit(1);
}

const log = (line: string): void => void process.stdout.write(`${line}\n`);

const CONNECTION = {
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT) || 5432,
  user: process.env.DB_USER || 'admin',
  password: process.env.DB_PASSWORD || 'admin',
};

/** Runs one of the backend's tsx entry points against the test database. */
function runScript(script: string): void {
  const require = createRequire(__filename);
  const tsx = require.resolve('tsx/cli');
  const result = spawnSync(process.execPath, [tsx, path.resolve(__dirname, '..', script)], {
    stdio: 'inherit',
    env: { ...process.env, DB_NAME: TEST_DB },
  });
  if (result.status !== 0) {
    console.error(`✗ ${script} failed (exit ${result.status ?? 'signal ' + result.signal})`);
    process.exit(1);
  }
}

async function createDatabase(): Promise<void> {
  // CREATE DATABASE cannot run inside a transaction and has no IF NOT EXISTS,
  // so connect to the maintenance database and check first.
  const client = new Client({ ...CONNECTION, database: 'postgres' });
  await client.connect();
  try {
    const existing = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [TEST_DB]);
    if (existing.rowCount) {
      log(`→ ${TEST_DB} already exists`);
      return;
    }
    // The name is interpolated because CREATE DATABASE takes no bind
    // parameters; it is constrained to a validated `_test` suffix above.
    await client.query(`CREATE DATABASE "${TEST_DB}"`);
    log(`✓ created ${TEST_DB}`);
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  await createDatabase();
  log('→ applying migrations');
  runScript('config/migrate.ts');
  log('→ seeding junctions');
  runScript('scripts/seedJunctions.ts');
  log(`✓ ${TEST_DB} ready`);
}

void main().catch((err) => {
  console.error('✗ test database preparation failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
