import pool from '../config/db';

/**
 * The actions the assistant proposed and a person has not decided yet.
 *
 * A row is written by a write tool, read by the card, and closed by the
 * approving person. Nothing here applies anything: the service does that.
 */

export type ActionStatus = 'pending' | 'executed' | 'cancelled' | 'expired' | 'failed' | 'undone';

export interface AiActionRow {
  id: string;
  conversationId: string | null;
  userId: number;
  kind: string;
  level: number;
  params: Record<string, unknown>;
  preview: Record<string, unknown>;
  status: ActionStatus;
  createdAt: string;
  expiresAt: string;
  decidedBy: number | null;
  decidedAt: string | null;
  result: Record<string, unknown> | null;
  undo: Record<string, unknown> | null;
  undoneAt: string | null;
}

const COLUMNS = `id, conversation_id, user_id, kind, level, params, preview, status,
                 created_at, expires_at, decided_by, decided_at, result, undo, undone_at`;

function toRow(row: Record<string, unknown>): AiActionRow {
  const iso = (value: unknown): string | null =>
    value instanceof Date
      ? value.toISOString()
      : value === null || value === undefined
        ? null
        : String(value);
  const expiresAt = iso(row.expires_at) as string;
  const status = row.status as ActionStatus;
  return {
    id: String(row.id),
    conversationId: row.conversation_id === null ? null : String(row.conversation_id),
    userId: Number(row.user_id),
    kind: String(row.kind),
    level: Number(row.level),
    params: (row.params as Record<string, unknown>) ?? {},
    preview: (row.preview as Record<string, unknown>) ?? {},
    // A card nobody decided in time reads as expired, whether or not the sweep
    // has reached the row yet.
    status:
      status === 'pending' && new Date(expiresAt).getTime() <= Date.now() ? 'expired' : status,
    createdAt: iso(row.created_at) as string,
    expiresAt,
    decidedBy: row.decided_by === null ? null : Number(row.decided_by),
    decidedAt: iso(row.decided_at),
    result: (row.result as Record<string, unknown>) ?? null,
    undo: (row.undo as Record<string, unknown>) ?? null,
    undoneAt: iso(row.undone_at),
  };
}

export const AiActionModel = {
  async create(entry: {
    conversationId: string | null;
    userId: number;
    kind: string;
    level: number;
    params: Record<string, unknown>;
    preview: Record<string, unknown>;
  }): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO ai_action (conversation_id, user_id, kind, level, params, preview)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
       RETURNING id`,
      [
        entry.conversationId,
        entry.userId,
        entry.kind,
        entry.level,
        JSON.stringify(entry.params),
        JSON.stringify(entry.preview),
      ]
    );
    return String(result.rows[0].id);
  },

  async get(id: string): Promise<AiActionRow | null> {
    const result = await pool.query(`SELECT ${COLUMNS} FROM ai_action WHERE id = $1`, [id]);
    return result.rows[0] ? toRow(result.rows[0]) : null;
  },

  /** Every action a conversation proposed, so a reopened panel can restore the cards. */
  async listForConversation(conversationId: string): Promise<AiActionRow[]> {
    const result = await pool.query(
      `SELECT ${COLUMNS} FROM ai_action WHERE conversation_id = $1 ORDER BY id ASC`,
      [conversationId]
    );
    return result.rows.map(toRow);
  },

  async countPending(conversationId: string): Promise<number> {
    const result = await pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM ai_action
        WHERE conversation_id = $1 AND status = 'pending' AND expires_at > NOW()`,
      [conversationId]
    );
    return Number(result.rows[0]?.n ?? 0);
  },

  async updatePreview(id: string, params: unknown, preview: unknown): Promise<void> {
    await pool.query('UPDATE ai_action SET params = $2::jsonb, preview = $3::jsonb WHERE id = $1', [
      id,
      JSON.stringify(params),
      JSON.stringify(preview),
    ]);
  },

  /** Closes an action. Only a pending one is ever closed this way. */
  async decide(
    id: string,
    status: ActionStatus,
    extra: {
      decidedBy?: number | null;
      result?: unknown;
      undo?: unknown;
      undone?: boolean;
    } = {}
  ): Promise<boolean> {
    const result = await pool.query(
      `UPDATE ai_action
          SET status = $2,
              decided_by = COALESCE($3, decided_by),
              decided_at = COALESCE(decided_at, NOW()),
              result = COALESCE($4::jsonb, result),
              undo = COALESCE($5::jsonb, undo),
              undone_at = CASE WHEN $6 THEN NOW() ELSE undone_at END
        WHERE id = $1 AND status = 'pending'`,
      [
        id,
        status,
        extra.decidedBy ?? null,
        extra.result === undefined ? null : JSON.stringify(extra.result),
        extra.undo === undefined ? null : JSON.stringify(extra.undo),
        extra.undone ?? false,
      ]
    );
    return (result.rowCount ?? 0) > 0;
  },

  /** Marks an executed action as undone. */
  async markUndone(id: string): Promise<boolean> {
    const result = await pool.query(
      `UPDATE ai_action SET status = 'undone', undone_at = NOW()
        WHERE id = $1 AND status = 'executed'`,
      [id]
    );
    return (result.rowCount ?? 0) > 0;
  },

  /** Sweeps the ones nobody came back to. */
  async expireStale(): Promise<number> {
    const result = await pool.query(
      `UPDATE ai_action SET status = 'expired'
        WHERE status = 'pending' AND expires_at <= NOW()`
    );
    return result.rowCount ?? 0;
  },
};
