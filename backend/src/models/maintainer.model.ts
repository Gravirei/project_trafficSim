import pool from '../config/db';
import type { ShiftKind } from '../lib/maintainers/time';
import { UserModel } from './user.model';

/**
 * Maintainers as people: their profile, the zones they cover, what they may
 * do, their shifts, their leave and their invites.
 *
 * Security: every value is a bound parameter. An invite token is only ever
 * stored as a SHA-256 hash, and nothing here returns a token or a password.
 */

export interface MaintainerRow {
  id: number;
  username: string;
  email: string | null;
  full_name: string | null;
  phone: string | null;
  title: string | null;
  status: 'active' | 'suspended';
  created_at: Date;
  last_login_at: Date | null;
  token_version: number;
  must_change_password: boolean;
  suspended_at: Date | null;
}

export interface MaintainerZone {
  zoneId: number;
  slug: string;
  name: string;
  color: string | null;
  role: 'primary' | 'backup';
  /** Junction codes in the zone. */
  junctions: string[];
  /** The same junctions by id, for anything that counts per junction. */
  junctionIds: string[];
}

export interface LeaveRow {
  id: string;
  user_id: number;
  from_day: string;
  to_day: string;
  note: string | null;
}

export interface InviteRow {
  id: string;
  user_id: number;
  expires_at: Date;
  used_at: Date | null;
  created_at: Date;
}

const COLUMNS = `id, username, email, full_name, phone, title, status, created_at,
                 last_login_at, token_version, must_change_password, suspended_at`;

/**
 * A DATE column comes back from the driver as a Date at local midnight, so it
 * is read with local getters. Reading it in UTC would move it a day back on a
 * server that runs ahead of UTC, which Rajshahi does.
 */
function toDay(value: unknown): string {
  if (value instanceof Date) {
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${value.getFullYear()}-${month}-${day}`;
  }
  return String(value).slice(0, 10);
}

export const MaintainerModel = {
  async list(): Promise<MaintainerRow[]> {
    const result = await pool.query<MaintainerRow>(
      `SELECT ${COLUMNS} FROM users WHERE role = 'MAINTAINER' ORDER BY COALESCE(full_name, username)`
    );
    return result.rows;
  },

  async findById(id: number): Promise<MaintainerRow | null> {
    const result = await pool.query<MaintainerRow>(
      `SELECT ${COLUMNS} FROM users WHERE id = $1 AND role = 'MAINTAINER'`,
      [id]
    );
    return result.rows[0] ?? null;
  },

  /** The zones a maintainer covers, with the role and the junction codes. */
  async zones(userId: number): Promise<MaintainerZone[]> {
    const result = await pool.query<{
      zone_id: number;
      slug: string;
      name: string;
      color: string | null;
      role: 'primary' | 'backup';
      junctions: string[] | null;
      junction_ids: string[] | null;
    }>(
      `SELECT s.id AS zone_id, s.slug, s.name, s.color, ms.role,
              ARRAY(
                SELECT j.code FROM junction_subsystem js
                  JOIN junction_def j ON j.id = js.junction_id
                 WHERE js.subsystem_id = s.id
                 ORDER BY j.code
              ) AS junctions,
              ARRAY(
                SELECT js.junction_id FROM junction_subsystem js
                 WHERE js.subsystem_id = s.id
                 ORDER BY js.junction_id
              ) AS junction_ids
         FROM maintainer_subsystem ms
         JOIN subsystems s ON s.id = ms.subsystem_id
        WHERE ms.user_id = $1
        ORDER BY s.sort, s.name`,
      [userId]
    );
    return result.rows.map((row) => ({
      zoneId: row.zone_id,
      slug: row.slug,
      name: row.name,
      color: row.color,
      role: row.role,
      junctions: row.junctions ?? [],
      junctionIds: row.junction_ids ?? [],
    }));
  },

  /** The junction ids a maintainer can act on, from their zones. */
  async junctionIds(userId: number): Promise<string[]> {
    const result = await pool.query<{ junction_id: string }>(
      `SELECT js.junction_id
         FROM maintainer_subsystem ms
         JOIN junction_subsystem js ON js.subsystem_id = ms.subsystem_id
        WHERE ms.user_id = $1`,
      [userId]
    );
    return result.rows.map((row) => row.junction_id);
  },

  async setProfile(
    id: number,
    profile: { fullName: string | null; phone: string | null; title: string | null }
  ): Promise<void> {
    await pool.query('UPDATE users SET full_name = $2, phone = $3, title = $4 WHERE id = $1', [
      id,
      profile.fullName,
      profile.phone,
      profile.title,
    ]);
  },

  /** Replaces a maintainer's zone assignments, with their roles. */
  async setZones(
    id: number,
    zones: Array<{ zoneId: number; role: 'primary' | 'backup' }>
  ): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM maintainer_subsystem WHERE user_id = $1', [id]);
      for (const zone of zones) {
        await client.query(
          `INSERT INTO maintainer_subsystem (user_id, subsystem_id, role)
           VALUES ($1, $2, $3) ON CONFLICT (user_id, subsystem_id) DO UPDATE SET role = EXCLUDED.role`,
          [id, zone.zoneId, zone.role]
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

  /** An invite that has not been used and has not expired. */
  async openInvite(userId: number): Promise<InviteRow | null> {
    const result = await pool.query<InviteRow>(
      `SELECT id, user_id, expires_at, used_at, created_at
         FROM invite
        WHERE user_id = $1 AND used_at IS NULL AND expires_at > NOW()
        ORDER BY created_at DESC LIMIT 1`,
      [userId]
    );
    return result.rows[0] ?? null;
  },

  /** Every open invite, for the roster. */
  async openInvites(): Promise<Map<number, InviteRow>> {
    const result = await pool.query<InviteRow>(
      `SELECT DISTINCT ON (user_id) id, user_id, expires_at, used_at, created_at
         FROM invite
        WHERE used_at IS NULL AND expires_at > NOW()
        ORDER BY user_id, created_at DESC`
    );
    return new Map(result.rows.map((row) => [row.user_id, row]));
  },

  /** Leave covering a day, for everyone. */
  async leaveOnDay(day: string): Promise<Map<number, LeaveRow>> {
    const result = await pool.query<LeaveRow>(
      `SELECT DISTINCT ON (user_id) id, user_id, from_day, to_day, note
         FROM leave WHERE from_day <= $1 AND to_day >= $1
        ORDER BY user_id, from_day DESC`,
      [day]
    );
    return new Map(
      result.rows.map((row) => [
        row.user_id,
        { ...row, id: String(row.id), from_day: toDay(row.from_day), to_day: toDay(row.to_day) },
      ])
    );
  },

  /** The shift each person works on a day. */
  async shiftsOn(day: string): Promise<Map<number, ShiftKind>> {
    const result = await pool.query<{ user_id: number; kind: ShiftKind }>(
      'SELECT user_id, kind FROM shift WHERE day = $1',
      [day]
    );
    return new Map(result.rows.map((row) => [row.user_id, row.kind]));
  },

  /** Leave covering a day, if any. */
  async leaveOn(userId: number, day: string): Promise<LeaveRow | null> {
    const result = await pool.query<LeaveRow>(
      `SELECT id, user_id, from_day, to_day, note
         FROM leave
        WHERE user_id = $1 AND from_day <= $2 AND to_day >= $2
        ORDER BY from_day DESC LIMIT 1`,
      [userId, day]
    );
    const row = result.rows[0];
    return row
      ? { ...row, id: String(row.id), from_day: toDay(row.from_day), to_day: toDay(row.to_day) }
      : null;
  },

  async leaves(userId: number): Promise<LeaveRow[]> {
    const result = await pool.query<LeaveRow>(
      'SELECT id, user_id, from_day, to_day, note FROM leave WHERE user_id = $1 ORDER BY from_day',
      [userId]
    );
    return result.rows.map((row) => ({
      ...row,
      id: String(row.id),
      from_day: toDay(row.from_day),
      to_day: toDay(row.to_day),
    }));
  },

  async allLeave(): Promise<LeaveRow[]> {
    const result = await pool.query<LeaveRow>(
      'SELECT id, user_id, from_day, to_day, note FROM leave ORDER BY from_day'
    );
    return result.rows.map((row) => ({
      ...row,
      id: String(row.id),
      from_day: toDay(row.from_day),
      to_day: toDay(row.to_day),
    }));
  },

  async addLeave(entry: {
    userId: number;
    fromDay: string;
    toDay: string;
    note: string | null;
    createdBy: number;
  }): Promise<LeaveRow> {
    const result = await pool.query<LeaveRow>(
      `INSERT INTO leave (user_id, from_day, to_day, note, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, user_id, from_day, to_day, note`,
      [entry.userId, entry.fromDay, entry.toDay, entry.note, entry.createdBy]
    );
    const row = result.rows[0];
    return { ...row, id: String(row.id), from_day: toDay(row.from_day), to_day: toDay(row.to_day) };
  },

  async removeLeave(id: string): Promise<boolean> {
    const result = await pool.query('DELETE FROM leave WHERE id = $1', [id]);
    return (result.rowCount ?? 0) > 0;
  },

  /** Every shift between two days, for the schedule grid and the rules. */
  async shiftsBetween(
    startDay: string,
    endDay: string
  ): Promise<Array<{ userId: number; day: string; kind: ShiftKind }>> {
    const result = await pool.query<{ user_id: number; day: Date; kind: ShiftKind }>(
      'SELECT user_id, day, kind FROM shift WHERE day >= $1 AND day <= $2 ORDER BY day, user_id',
      [startDay, endDay]
    );
    return result.rows.map((row) => ({ userId: row.user_id, day: toDay(row.day), kind: row.kind }));
  },

  async shiftOn(userId: number, day: string): Promise<ShiftKind | null> {
    const result = await pool.query<{ kind: ShiftKind }>(
      'SELECT kind FROM shift WHERE user_id = $1 AND day = $2',
      [userId, day]
    );
    return result.rows[0]?.kind ?? null;
  },

  /** Applies a batch of shift changes: a null kind clears the day. */
  async applyShifts(
    changes: Array<{ userId: number; day: string; kind: ShiftKind | null }>
  ): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const change of changes) {
        if (change.kind === null) {
          await client.query('DELETE FROM shift WHERE user_id = $1 AND day = $2', [
            change.userId,
            change.day,
          ]);
        } else {
          await client.query(
            `INSERT INTO shift (user_id, day, kind) VALUES ($1, $2, $3)
             ON CONFLICT (user_id, day) DO UPDATE SET kind = EXCLUDED.kind`,
            [change.userId, change.day, change.kind]
          );
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  /** Acknowledgements in the last week, per person, with the median time. */
  async ackStats(): Promise<Map<number, { acks: number; medianSeconds: number | null }>> {
    const result = await pool.query<{ user_id: number; acks: number; median: string | null }>(
      `SELECT acknowledged_by AS user_id,
              COUNT(*)::int AS acks,
              percentile_cont(0.5) WITHIN GROUP (
                ORDER BY EXTRACT(EPOCH FROM (acknowledged_at - opened_at))
              ) AS median
         FROM alerts
        WHERE acknowledged_by IS NOT NULL AND acknowledged_at >= NOW() - INTERVAL '7 days'
        GROUP BY acknowledged_by`
    );
    return new Map(
      result.rows.map((row) => [
        row.user_id,
        { acks: row.acks, medianSeconds: row.median === null ? null : Number(row.median) },
      ])
    );
  },

  /** Acknowledgements per day for one person, for the drawer's bars. */
  async acksPerDay(userId: number): Promise<Array<{ day: string; acks: number }>> {
    const result = await pool.query<{ day: Date; acks: number }>(
      `SELECT date_trunc('day', acknowledged_at) AS day, COUNT(*)::int AS acks
         FROM alerts
        WHERE acknowledged_by = $1 AND acknowledged_at >= NOW() - INTERVAL '7 days'
        GROUP BY 1 ORDER BY 1`,
      [userId]
    );
    return result.rows.map((row) => ({ day: toDay(row.day), acks: row.acks }));
  },

  /** Commands issued in the last week, per person. */
  async commandCounts(): Promise<Map<number, number>> {
    const result = await pool.query<{ user_id: number; n: number }>(
      `SELECT actor_id AS user_id, COUNT(*)::int AS n
         FROM audit_log
        WHERE actor_id IS NOT NULL AND action LIKE 'command.%'
          AND created_at >= NOW() - INTERVAL '7 days'
        GROUP BY actor_id`
    );
    return new Map(result.rows.map((row) => [row.user_id, row.n]));
  },

  /** What one person did between two moments, newest first. */
  async activityFor(
    userId: number,
    from: Date,
    to: Date,
    limit = 50
  ): Promise<Array<{ action: string; at: Date; junctionId: string | null }>> {
    const result = await pool.query<{
      action: string;
      created_at: Date;
      junction_id: string | null;
    }>(
      `SELECT action, created_at, junction_id
         FROM audit_log
        WHERE actor_id = $1 AND created_at >= $2 AND created_at <= $3
        ORDER BY created_at DESC LIMIT $4`,
      [userId, from, to, limit]
    );
    return result.rows.map((row) => ({
      action: row.action,
      at: row.created_at,
      junctionId: row.junction_id,
    }));
  },

  /** The most recent thing each person did, as an action and a time. */
  async lastActivity(): Promise<
    Map<number, { action: string; at: Date; junctionId: string | null }>
  > {
    const result = await pool.query<{
      actor_id: number;
      action: string;
      created_at: Date;
      junction_id: string | null;
    }>(
      `SELECT DISTINCT ON (actor_id) actor_id, action, created_at, junction_id
         FROM audit_log
        WHERE actor_id IS NOT NULL
        ORDER BY actor_id, created_at DESC`
    );
    return new Map(
      result.rows.map((row) => [
        row.actor_id,
        { action: row.action, at: row.created_at, junctionId: row.junction_id },
      ])
    );
  },

  /** Open, unmuted alerts per junction, for the open-items count. */
  async openAlertsByJunction(): Promise<Map<string, number>> {
    const result = await pool.query<{ junction_id: string; n: number }>(
      `SELECT junction_id, COUNT(*)::int AS n
         FROM alerts WHERE state = 'open' AND muted = FALSE GROUP BY junction_id`
    );
    return new Map(result.rows.map((row) => [row.junction_id, row.n]));
  },

  /** Pending suggestions per junction. */
  async pendingSuggestionsByJunction(): Promise<Map<string, number>> {
    const result = await pool.query<{ junction_id: string; n: number }>(
      `SELECT jid AS junction_id, COUNT(*)::int AS n
         FROM suggestion, unnest(junction_ids) AS jid
        WHERE status = 'pending' GROUP BY jid`
    );
    return new Map(result.rows.map((row) => [row.junction_id, row.n]));
  },

  permissions: (userId: number) => UserModel.permissions(userId),
};
