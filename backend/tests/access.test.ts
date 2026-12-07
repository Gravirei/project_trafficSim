import bcrypt from 'bcryptjs';
import pool from '../src/config/db';
import { controllableJunctionIds, canControlJunction } from '../src/lib/access';
import { UserModel } from '../src/models/user.model';

/**
 * The RBAC derivation is the security boundary, so it is exercised against the
 * real SQL rather than a mock. The command-route suite mocks `lib/access`
 * wholesale, which means a regression in this join would pass every other test.
 */

const EMAIL = 'access-test-maintainer@example.com';
const USERNAME = 'accesstestmaint';
const DOWNTOWN_CORE = 'downtown-core';

let maintainerId = 0;
let downtownId = 0;

beforeAll(async () => {
  await pool.query('DELETE FROM users WHERE email = $1 OR username = $2', [EMAIL, USERNAME]);

  const subsystem = await pool.query('SELECT id FROM subsystems WHERE slug = $1', [DOWNTOWN_CORE]);
  downtownId = subsystem.rows[0].id;

  const created = await pool.query(
    `INSERT INTO users (username, email, password_hash, role, must_change_password)
     VALUES ($1, $2, $3, 'MAINTAINER', FALSE) RETURNING id`,
    [USERNAME, EMAIL, await bcrypt.hash('irrelevant', 10)]
  );
  maintainerId = created.rows[0].id;

  await pool.query(
    'INSERT INTO maintainer_subsystem (user_id, subsystem_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    [maintainerId, downtownId]
  );
});

afterAll(async () => {
  await pool.query('DELETE FROM users WHERE email = $1 OR username = $2', [EMAIL, USERNAME]);
  await pool.end();
});

describe('controllableJunctionIds', () => {
  it('returns null for an administrator, meaning every junction', async () => {
    expect(await controllableJunctionIds(1, 'ADMIN')).toBeNull();
  });

  it('returns only the junctions owned by the assigned subsystems', async () => {
    const ids = await controllableJunctionIds(maintainerId, 'MAINTAINER');
    expect(ids).toEqual(['cross']);
  });

  it('returns an empty list for a maintainer with no assignments', async () => {
    const orphan = await pool.query(
      `INSERT INTO users (username, email, password_hash, role, must_change_password)
       VALUES ($1, $2, $3, 'MAINTAINER', FALSE) RETURNING id`,
      ['accesstestorphan', 'access-test-orphan@example.com', await bcrypt.hash('x', 10)]
    );
    try {
      expect(await controllableJunctionIds(orphan.rows[0].id, 'MAINTAINER')).toEqual([]);
    } finally {
      await pool.query('DELETE FROM users WHERE id = $1', [orphan.rows[0].id]);
    }
  });
});

describe('canControlJunction', () => {
  it('lets an administrator control any junction', async () => {
    expect(await canControlJunction(1, 'ADMIN', 'penta')).toBe(true);
    expect(await canControlJunction(1, 'ADMIN', 'cross')).toBe(true);
  });

  it('lets a maintainer control a junction in their subsystem', async () => {
    expect(await canControlJunction(maintainerId, 'MAINTAINER', 'cross')).toBe(true);
  });

  it('refuses a junction outside their subsystem', async () => {
    expect(await canControlJunction(maintainerId, 'MAINTAINER', 'penta')).toBe(false);
    expect(await canControlJunction(maintainerId, 'MAINTAINER', 'round')).toBe(false);
  });

  it('refuses an unknown junction id', async () => {
    expect(await canControlJunction(maintainerId, 'MAINTAINER', 'nosuchjunction')).toBe(false);
  });
});

describe('assignment changes take effect immediately', () => {
  it('grants control when the maintainer is assigned to another subsystem', async () => {
    const fivePoints = await pool.query('SELECT id FROM subsystems WHERE slug = $1', [
      'five-points',
    ]);
    try {
      await UserModel.setSubsystems(maintainerId, [fivePoints.rows[0].id]);
      expect(await canControlJunction(maintainerId, 'MAINTAINER', 'penta')).toBe(true);
      expect(await canControlJunction(maintainerId, 'MAINTAINER', 'cross')).toBe(false);
    } finally {
      await UserModel.setSubsystems(maintainerId, [downtownId]);
    }
  });
});
