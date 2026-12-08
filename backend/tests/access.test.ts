import bcrypt from 'bcryptjs';
import pool from '../src/config/db';
import { controllableJunctionIds, canControlJunction } from '../src/lib/access';
import { UserModel } from '../src/models/user.model';

/**
 * The RBAC derivation is the security boundary, so it is exercised against the
 * real SQL rather than a mock. The command-route suite mocks `lib/access`
 * wholesale, which means a regression in this join would pass every other test.
 *
 * The junctions are whatever the seed produced, so the assertions discover
 * them rather than naming ids that a re-seed may change.
 */

const EMAIL = 'access-test-maintainer@example.com';
const USERNAME = 'accesstestmaint';

let maintainerId = 0;
let subsystemId = 0;
let otherSubsystemId = 0;
let owned: string[] = [];
let unowned: string[] = [];

beforeAll(async () => {
  await pool.query('DELETE FROM users WHERE email = $1 OR username = $2', [EMAIL, USERNAME]);

  const subsystems = await pool.query<{ id: number }>(
    `SELECT s.id FROM subsystems s
       JOIN junction_subsystem js ON js.subsystem_id = s.id
      GROUP BY s.id HAVING count(*) > 0 ORDER BY s.id LIMIT 2`
  );
  if (subsystems.rows.length < 2) {
    throw new Error('need two subsystems with junctions; run the junction seed first');
  }
  subsystemId = subsystems.rows[0].id;
  otherSubsystemId = subsystems.rows[1].id;

  const created = await pool.query(
    `INSERT INTO users (username, email, password_hash, role, must_change_password)
     VALUES ($1, $2, $3, 'MAINTAINER', FALSE) RETURNING id`,
    [USERNAME, EMAIL, await bcrypt.hash('irrelevant', 10)]
  );
  maintainerId = created.rows[0].id;
  await UserModel.setSubsystems(maintainerId, [subsystemId]);

  const ownedRows = await pool.query<{ junction_id: string }>(
    'SELECT junction_id FROM junction_subsystem WHERE subsystem_id = $1 ORDER BY junction_id',
    [subsystemId]
  );
  owned = ownedRows.rows.map((r) => r.junction_id);

  const unownedRows = await pool.query<{ junction_id: string }>(
    'SELECT junction_id FROM junction_subsystem WHERE subsystem_id = $1 ORDER BY junction_id',
    [otherSubsystemId]
  );
  unowned = unownedRows.rows.map((r) => r.junction_id);
});

afterAll(async () => {
  await pool.query('DELETE FROM users WHERE email = $1 OR username = $2', [EMAIL, USERNAME]);
  await pool.end();
});

describe('controllableJunctionIds', () => {
  it('returns null for an administrator, meaning every junction', async () => {
    expect(await controllableJunctionIds(1, 'ADMIN')).toBeNull();
  });

  it('returns exactly the junctions owned by the assigned subsystem', async () => {
    expect(await controllableJunctionIds(maintainerId, 'MAINTAINER')).toEqual(owned);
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
    expect(await canControlJunction(1, 'ADMIN', unowned[0])).toBe(true);
    expect(await canControlJunction(1, 'ADMIN', owned[0])).toBe(true);
  });

  it('lets a maintainer control a junction in their subsystem', async () => {
    expect(await canControlJunction(maintainerId, 'MAINTAINER', owned[0])).toBe(true);
  });

  it('refuses a junction outside their subsystem', async () => {
    expect(await canControlJunction(maintainerId, 'MAINTAINER', unowned[0])).toBe(false);
  });

  it('refuses an unknown junction id', async () => {
    expect(await canControlJunction(maintainerId, 'MAINTAINER', 'nosuchjunction')).toBe(false);
  });
});

describe('assignment changes take effect immediately', () => {
  it('moves control when the maintainer is reassigned', async () => {
    try {
      await UserModel.setSubsystems(maintainerId, [otherSubsystemId]);
      expect(await canControlJunction(maintainerId, 'MAINTAINER', unowned[0])).toBe(true);
      expect(await canControlJunction(maintainerId, 'MAINTAINER', owned[0])).toBe(false);
    } finally {
      await UserModel.setSubsystems(maintainerId, [subsystemId]);
    }
  });
});
