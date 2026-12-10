import { Pool } from 'pg';
import { env } from './env';
import { logger } from './logger';

// A test that reaches the development database writes its fixtures into the
// data the console shows. Refuse rather than silently pollute it.
if (env.NODE_ENV === 'test' && !env.DB_NAME.endsWith('_test')) {
  throw new Error(
    `Refusing to run tests against the non-test database "${env.DB_NAME}". ` +
      'jest.setup.ts sets DB_NAME; check that it is still listed in setupFiles.'
  );
}

const pool = new Pool({
  host: env.DB_HOST,
  port: env.DB_PORT,
  user: env.DB_USER,
  password: env.DB_PASSWORD,
  database: env.DB_NAME,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('connect', () => {
  logger.info('Connected to PostgreSQL');
});

pool.on('error', (err) => {
  logger.error({ err }, 'PostgreSQL pool error');
});

export default pool;
