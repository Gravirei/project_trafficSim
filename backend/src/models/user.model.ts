import pool from '../config/db';

export type Role = 'ADMIN' | 'MAINTAINER';

export interface User {
  id: number;
  username: string;
  email: string | null;
  password_hash: string;
  role: Role;
  must_change_password: boolean;
  password_changed_at: Date;
  created_at: Date;
}

export type PublicUser = Omit<User, 'password_hash'>;

const PUBLIC_COLUMNS = 'id, username, email, role, must_change_password, created_at';

export const UserModel = {
  async findByUsername(username: string): Promise<User | null> {
    const result = await pool.query('SELECT * FROM users WHERE username = $1', [username]);
    return result.rows[0] ?? null;
  },

  async findByEmail(email: string): Promise<User | null> {
    const result = await pool.query('SELECT * FROM users WHERE LOWER(email) = LOWER($1)', [email]);
    return result.rows[0] ?? null;
  },

  async findById(id: number): Promise<User | null> {
    const result = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
    return result.rows[0] ?? null;
  },

  async list(): Promise<PublicUser[]> {
    const result = await pool.query(`SELECT ${PUBLIC_COLUMNS} FROM users ORDER BY role, username`);
    return result.rows;
  },

  /**
   * Creates the account and its subsystem assignments in one transaction, so a
   * failure part-way cannot leave an account that exists but controls nothing.
   */
  async createWithSubsystems(
    username: string,
    email: string,
    passwordHash: string,
    role: Role,
    mustChangePassword: boolean,
    subsystemIds: number[]
  ): Promise<PublicUser> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const created = await client.query(
        `INSERT INTO users (username, email, password_hash, role, must_change_password)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${PUBLIC_COLUMNS}`,
        [username, email, passwordHash, role, mustChangePassword]
      );
      const user = created.rows[0];
      for (const subsystemId of subsystemIds) {
        await client.query(
          'INSERT INTO maintainer_subsystem (user_id, subsystem_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [user.id, subsystemId]
        );
      }
      await client.query('COMMIT');
      return user;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  async create(
    username: string,
    email: string,
    passwordHash: string,
    role: Role,
    mustChangePassword: boolean
  ): Promise<PublicUser> {
    const result = await pool.query(
      `INSERT INTO users (username, email, password_hash, role, must_change_password)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${PUBLIC_COLUMNS}`,
      [username, email, passwordHash, role, mustChangePassword]
    );
    return result.rows[0];
  },

  /**
   * Sets a new password, clears the forced-change flag and moves the
   * invalidation watermark, so tokens issued before this moment stop working.
   */
  async setPassword(id: number, passwordHash: string): Promise<boolean> {
    const result = await pool.query(
      `UPDATE users
          SET password_hash = $1, must_change_password = FALSE, password_changed_at = NOW()
        WHERE id = $2`,
      [passwordHash, id]
    );
    return (result.rowCount ?? 0) > 0;
  },

  /** Issues a temporary password that must be changed before the account is usable. */
  async resetPassword(id: number, passwordHash: string): Promise<boolean> {
    const result = await pool.query(
      `UPDATE users
          SET password_hash = $1, must_change_password = TRUE, password_changed_at = NOW()
        WHERE id = $2`,
      [passwordHash, id]
    );
    return (result.rowCount ?? 0) > 0;
  },

  async remove(id: number): Promise<boolean> {
    const result = await pool.query('DELETE FROM users WHERE id = $1', [id]);
    return (result.rowCount ?? 0) > 0;
  },

  async subsystemIds(userId: number): Promise<number[]> {
    const result = await pool.query(
      'SELECT subsystem_id FROM maintainer_subsystem WHERE user_id = $1 ORDER BY subsystem_id',
      [userId]
    );
    return result.rows.map((row: { subsystem_id: number }) => row.subsystem_id);
  },

  /** Replaces a maintainer's subsystem assignments wholesale. */
  async setSubsystems(userId: number, subsystemIds: number[]): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM maintainer_subsystem WHERE user_id = $1', [userId]);
      for (const subsystemId of subsystemIds) {
        await client.query(
          'INSERT INTO maintainer_subsystem (user_id, subsystem_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [userId, subsystemId]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },
};
