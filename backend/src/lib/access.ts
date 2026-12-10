import pool from '../config/db';
import type { Role } from '../models/user.model';

/**
 * Junction ids a user may send commands to.
 *
 * `null` means every junction — administrators are not scoped. A maintainer
 * gets the junctions owned by the subsystems they are assigned to, which may
 * legitimately be an empty list.
 *
 * Read access is never scoped: situational awareness is not a secret, only
 * control is.
 */
export async function controllableJunctionIds(
  userId: number,
  role: Role
): Promise<string[] | null> {
  if (role === 'ADMIN') return null;

  // A suspended account controls nothing, whatever it was assigned.
  const account = await pool.query<{ status: string }>('SELECT status FROM users WHERE id = $1', [
    userId,
  ]);
  if (account.rows[0]?.status === 'suspended') return [];

  const result = await pool.query(
    `SELECT js.junction_id
       FROM maintainer_subsystem ms
       JOIN junction_subsystem js ON js.subsystem_id = ms.subsystem_id
      WHERE ms.user_id = $1
      ORDER BY js.junction_id`,
    [userId]
  );
  return result.rows.map((row: { junction_id: string }) => row.junction_id);
}

export async function canControlJunction(
  userId: number,
  role: Role,
  junctionId: string
): Promise<boolean> {
  if (role === 'ADMIN') return true;
  const ids = await controllableJunctionIds(userId, role);
  return ids !== null && ids.includes(junctionId);
}

/**
 * The second in which a password last changed.
 *
 * JWT `iat` is whole seconds, so comparing it against a millisecond timestamp
 * would reject a token minted in the same second as the change. Truncating to
 * seconds keeps the check correct without a false positive on fresh tokens.
 */
export function passwordChangedSecond(value: Date | string): number {
  return Math.floor(new Date(value).getTime() / 1000);
}
