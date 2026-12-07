import pool from '../config/db';

export interface AuditEntry {
  id: string;
  actor_id: number | null;
  actor_username: string | null;
  actor_role: string | null;
  junction_id: string | null;
  action: string;
  before: unknown;
  after: unknown;
  created_at: Date;
}

export interface AuditInput {
  actorId: number | null;
  actorRole: string | null;
  junctionId: string | null;
  action: string;
  before?: unknown;
  after?: unknown;
}

const SELECT = `
  SELECT a.id, a.actor_id, u.username AS actor_username, a.actor_role,
         a.junction_id, a.action, a.before, a.after, a.created_at
    FROM audit_log a
    LEFT JOIN users u ON u.id = a.actor_id
`;

export const AuditModel = {
  async append(entry: AuditInput): Promise<void> {
    await pool.query(
      `INSERT INTO audit_log (actor_id, actor_role, junction_id, action, before, after)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        entry.actorId,
        entry.actorRole,
        entry.junctionId,
        entry.action,
        entry.before === undefined ? null : JSON.stringify(entry.before),
        entry.after === undefined ? null : JSON.stringify(entry.after),
      ]
    );
  },

  /**
   * Administrators see everything. A maintainer sees only rows for junctions in
   * their assigned subsystems — an empty list means no rows, not all rows.
   */
  async list(options: {
    junctionIds: string[] | null;
    limit: number;
    offset: number;
  }): Promise<AuditEntry[]> {
    const params: unknown[] = [];
    let where = '';

    if (options.junctionIds !== null) {
      params.push(options.junctionIds);
      where = 'WHERE a.junction_id = ANY($1::text[])';
    }

    params.push(options.limit, options.offset);
    const limitIdx = params.length - 1;
    const offsetIdx = params.length;

    const result = await pool.query(
      `${SELECT} ${where} ORDER BY a.created_at DESC, a.id DESC LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params
    );
    return result.rows;
  },
};
