/**
 * Runs before every test module, so the database name is fixed before
 * `src/config/env.ts` reads it. dotenv never overrides a variable that is
 * already set, so this wins over `backend/.env`.
 *
 * The suite writes experiments, metrics and events. Pointing it at `mydb`
 * filled the development database with test leftovers, which is why every
 * stored experiment used to be called "test comparison".
 */
process.env.NODE_ENV = 'test';
process.env.DB_NAME = process.env.TEST_DB_NAME ?? 'mydb_test';

/**
 * Several suites take the same database lock and run one after another, so a
 * suite can spend minutes waiting for its turn before its first hook runs.
 * Sixty seconds is not that wait.
 */
jest.setTimeout(900_000);
