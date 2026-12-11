import pool from '../config/db';

export type Role = 'ADMIN' | 'MAINTAINER';

/** The languages the console is written in. */
export type Locale = 'en' | 'ja' | 'zh' | 'ko';
/** What an operator chose; `system` follows the operating system. */
export type ThemeMode = 'dark' | 'light' | 'system';

/** Null means the account never chose, so the browser's own setting stands. */
export interface UserPreferences {
  locale: Locale | null;
  theme: ThemeMode | null;
}

export interface User {
  id: number;
  username: string;
  email: string | null;
  password_hash: string;
  role: Role;
  must_change_password: boolean;
  password_changed_at: Date;
  created_at: Date;
  full_name: string | null;
  phone: string | null;
  title: string | null;
  status: 'active' | 'suspended';
  suspended_at: Date | null;
  suspended_by: number | null;
  /** Bumped to invalidate every token this account has. */
  token_version: number;
  last_login_at: Date | null;
  locale: Locale | null;
  theme: ThemeMode | null;
}

export type PublicUser = Omit<User, 'password_hash'>;

const PUBLIC_COLUMNS =
  'id, username, email, role, must_change_password, created_at, full_name, phone, title, status, last_login_at';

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

  /** What this maintainer is allowed to do; an administrator has every permission. */
  async permissions(userId: number): Promise<string[]> {
    const result = await pool.query<{ perm: string }>(
      'SELECT perm FROM maintainer_permission WHERE user_id = $1 ORDER BY perm',
      [userId]
    );
    return result.rows.map((row) => row.perm);
  },

  /** Replaces a maintainer's permissions wholesale. */
  async setPermissions(userId: number, perms: string[]): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM maintainer_permission WHERE user_id = $1', [userId]);
      for (const perm of perms) {
        await client.query(
          'INSERT INTO maintainer_permission (user_id, perm) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [userId, perm]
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

  /**
   * Invalidates every token this account holds, which is what suspending and
   * "sign out everywhere" both do.
   */
  async bumpTokenVersion(id: number): Promise<number> {
    const result = await pool.query<{ token_version: number }>(
      'UPDATE users SET token_version = token_version + 1 WHERE id = $1 RETURNING token_version',
      [id]
    );
    return result.rows[0]?.token_version ?? 0;
  },

  async setStatus(id: number, status: 'active' | 'suspended', by: number | null): Promise<void> {
    await pool.query(
      `UPDATE users
          SET status = $2,
              suspended_at = CASE WHEN $2 = 'suspended' THEN NOW() ELSE NULL END,
              suspended_by = CASE WHEN $2 = 'suspended' THEN $3::integer ELSE NULL END
        WHERE id = $1`,
      [id, status, by]
    );
  },

  async touchLogin(id: number): Promise<void> {
    await pool.query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [id]);
  },

  /** What this account saved, so a new browser can start where the last one did. */
  async preferences(id: number): Promise<UserPreferences> {
    const result = await pool.query<UserPreferences>(
      'SELECT locale, theme FROM users WHERE id = $1',
      [id]
    );
    return result.rows[0] ?? { locale: null, theme: null };
  },

  /**
   * Writes only the settings named, so changing one leaves the other alone.
   * The row is named by the caller's own id: there is no way to address
   * somebody else's.
   */
  async setPreferences(
    id: number,
    patch: { locale?: Locale; theme?: ThemeMode }
  ): Promise<UserPreferences> {
    const result = await pool.query<UserPreferences>(
      `UPDATE users
          SET locale = COALESCE($2, locale),
              theme = COALESCE($3, theme)
        WHERE id = $1
        RETURNING locale, theme`,
      [id, patch.locale ?? null, patch.theme ?? null]
    );
    return result.rows[0] ?? { locale: null, theme: null };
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
