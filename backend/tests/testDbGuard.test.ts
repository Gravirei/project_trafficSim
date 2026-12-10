import { env } from '../src/config/env';

/**
 * The backend suite writes experiments, metrics and events. It used to run
 * against `mydb`, which is why every stored experiment was called
 * "test comparison". The guard is what stops that coming back.
 */
describe('the test database guard', () => {
  const original = process.env.DB_NAME;

  afterEach(() => {
    process.env.DB_NAME = original;
  });

  function loadDb(): void {
    jest.isolateModules(() => {
      require('../src/config/db');
    });
  }

  it('is pointed at a test database by the Jest setup', () => {
    expect(env.NODE_ENV).toBe('test');
    expect(env.DB_NAME.endsWith('_test')).toBe(true);
  });

  it('refuses the development database name', () => {
    process.env.DB_NAME = 'mydb';
    expect(loadDb).toThrow(/Refusing to run tests against the non-test database "mydb"/);
  });

  it('refuses any other name that is not a test database', () => {
    process.env.DB_NAME = 'greenwave';
    expect(loadDb).toThrow(/Refusing to run tests/);
  });

  it('accepts a name ending in _test', () => {
    process.env.DB_NAME = 'mydb_test';
    expect(loadDb).not.toThrow();
  });
});
