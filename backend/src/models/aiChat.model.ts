import pool from '../config/db';

/**
 * The assistant's conversations, one per account.
 *
 * Security: a conversation is only ever read through `get`, which filters on
 * the owner, so one account can never open another's history. Every value is
 * a bound parameter.
 */

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  tool_calls: Array<{ name: string; args: Record<string, unknown>; ok: boolean }>;
  proposals: string[];
  created_at: string;
}

export interface ConversationRow {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

/** Conversations older than this are dropped when a new one is started. */
const RETENTION_DAYS = 30;

const MESSAGE_COLUMNS = 'id, role, content, tool_calls, proposals, created_at';

function toMessage(row: Record<string, unknown>): StoredMessage {
  return {
    id: String(row.id),
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: String(row.content ?? ''),
    tool_calls: (row.tool_calls as StoredMessage['tool_calls']) ?? [],
    proposals: ((row.proposals as string[]) ?? []).map(String),
    created_at: (row.created_at as Date).toISOString(),
  };
}

export const AiChatModel = {
  async create(userId: number, title: string): Promise<string> {
    await this.prune();
    const result = await pool.query<{ id: string }>(
      'INSERT INTO ai_conversation (user_id, title) VALUES ($1, $2) RETURNING id',
      [userId, title.slice(0, 120)]
    );
    return String(result.rows[0].id);
  },

  async touch(id: string): Promise<void> {
    await pool.query('UPDATE ai_conversation SET updated_at = NOW() WHERE id = $1', [id]);
  },

  async listFor(userId: number, limit: number): Promise<ConversationRow[]> {
    const result = await pool.query(
      `SELECT id, title, created_at, updated_at
         FROM ai_conversation
        WHERE user_id = $1
        ORDER BY updated_at DESC
        LIMIT $2`,
      [userId, limit]
    );
    return result.rows.map((row) => ({
      id: String(row.id),
      title: String(row.title ?? ''),
      created_at: (row.created_at as Date).toISOString(),
      updated_at: (row.updated_at as Date).toISOString(),
    }));
  },

  /** A conversation, or null when it does not exist or belongs to someone else. */
  async get(id: string, userId: number): Promise<ConversationRow | null> {
    const result = await pool.query(
      `SELECT id, title, created_at, updated_at
         FROM ai_conversation
        WHERE id = $1 AND user_id = $2`,
      [id, userId]
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: String(row.id),
      title: String(row.title ?? ''),
      created_at: (row.created_at as Date).toISOString(),
      updated_at: (row.updated_at as Date).toISOString(),
    };
  },

  async messages(conversationId: string, limit: number): Promise<StoredMessage[]> {
    const result = await pool.query(
      `SELECT ${MESSAGE_COLUMNS} FROM (
         SELECT ${MESSAGE_COLUMNS} FROM ai_message
          WHERE conversation_id = $1
          ORDER BY id DESC
          LIMIT $2
       ) recent ORDER BY id ASC`,
      [conversationId, limit]
    );
    return result.rows.map(toMessage);
  },

  async addMessage(
    conversationId: string,
    role: 'user' | 'assistant',
    content: string,
    toolCalls: StoredMessage['tool_calls'] = [],
    proposals: string[] = []
  ): Promise<StoredMessage> {
    const result = await pool.query(
      `INSERT INTO ai_message (conversation_id, role, content, tool_calls, proposals)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)
       RETURNING ${MESSAGE_COLUMNS}`,
      [conversationId, role, content, JSON.stringify(toolCalls), JSON.stringify(proposals)]
    );
    await this.touch(conversationId);
    return toMessage(result.rows[0]);
  },

  /** How many times a tool has already been called in this conversation. */
  async countToolCalls(conversationId: string, name: string): Promise<number> {
    const result = await pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n
         FROM ai_message m,
              jsonb_array_elements(m.tool_calls) AS call
        WHERE m.conversation_id = $1 AND call->>'name' = $2`,
      [conversationId, name]
    );
    return Number(result.rows[0]?.n ?? 0);
  },

  /** The tools this conversation has already called, so they can be offered again. */
  async toolNames(conversationId: string): Promise<string[]> {
    const result = await pool.query<{ name: string }>(
      `SELECT DISTINCT call->>'name' AS name
         FROM ai_message m, jsonb_array_elements(m.tool_calls) AS call
        WHERE m.conversation_id = $1 AND call->>'name' IS NOT NULL`,
      [conversationId]
    );
    return result.rows.map((row) => row.name);
  },

  /** Drops conversations older than the retention window. */
  async prune(days: number = RETENTION_DAYS): Promise<number> {
    const result = await pool.query(
      `DELETE FROM ai_conversation
        WHERE updated_at < NOW() - ($1 || ' days')::interval`,
      [days]
    );
    return result.rowCount ?? 0;
  },
};
