import pool from '../config/db';
import type { I18nText } from '../lib/i18n/text';

/**
 * A notice: something that happened, for one account to read.
 *
 * It is information, never a to-do: nothing here is waiting for a decision, so
 * a notice never counts toward "Needs you" and never nudges anybody.
 */

export interface NoticeRow {
  id: string;
  recipientId: number;
  kind: string;
  title: string;
  titleI18n: I18nText | null;
  body: string;
  bodyI18n: I18nText | null;
  junctionIds: string[];
  createdAt: string;
  readAt: string | null;
}

const COLUMNS =
  'id, recipient_id, kind, title, title_i18n, body, body_i18n, junction_ids, created_at, read_at';

function keyed(value: unknown): I18nText | null {
  if (typeof value !== 'object' || value === null) return null;
  const entry = value as Partial<I18nText>;
  return typeof entry.key === 'string' && entry.key !== '' ? (entry as I18nText) : null;
}

function toNotice(row: Record<string, unknown>): NoticeRow {
  return {
    id: String(row.id),
    recipientId: Number(row.recipient_id),
    kind: String(row.kind),
    title: String(row.title),
    titleI18n: keyed(row.title_i18n),
    body: String(row.body ?? ''),
    bodyI18n: keyed(row.body_i18n),
    junctionIds: (row.junction_ids as string[]) ?? [],
    createdAt: (row.created_at as Date).toISOString(),
    readAt: row.read_at ? (row.read_at as Date).toISOString() : null,
  };
}

export const InboxNoticeModel = {
  async create(entry: {
    recipientId: number;
    kind: string;
    title: string;
    titleI18n?: I18nText | null;
    body?: string;
    bodyI18n?: I18nText | null;
    junctionIds?: string[];
  }): Promise<NoticeRow> {
    const result = await pool.query(
      `INSERT INTO inbox_notice (recipient_id, kind, title, title_i18n, body, body_i18n, junction_ids)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNS}`,
      [
        entry.recipientId,
        entry.kind,
        entry.title,
        entry.titleI18n ? JSON.stringify(entry.titleI18n) : null,
        entry.body ?? '',
        entry.bodyI18n ? JSON.stringify(entry.bodyI18n) : null,
        entry.junctionIds ?? [],
      ]
    );
    return toNotice(result.rows[0]);
  },

  /** The newest notices for one account. */
  async list(recipientId: number, limit = 100): Promise<NoticeRow[]> {
    const result = await pool.query(
      `SELECT ${COLUMNS} FROM inbox_notice
        WHERE recipient_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [recipientId, limit]
    );
    return result.rows.map(toNotice);
  },

  async get(id: string, recipientId: number): Promise<NoticeRow | null> {
    const result = await pool.query(
      `SELECT ${COLUMNS} FROM inbox_notice WHERE id = $1 AND recipient_id = $2`,
      [id, recipientId]
    );
    return result.rows[0] ? toNotice(result.rows[0]) : null;
  },

  async countUnread(recipientId: number): Promise<number> {
    const result = await pool.query<{ n: string }>(
      'SELECT COUNT(*)::text AS n FROM inbox_notice WHERE recipient_id = $1 AND read_at IS NULL',
      [recipientId]
    );
    return Number(result.rows[0]?.n ?? 0);
  },

  async markRead(id: string, recipientId: number): Promise<void> {
    await pool.query(
      'UPDATE inbox_notice SET read_at = NOW() WHERE id = $1 AND recipient_id = $2 AND read_at IS NULL',
      [id, recipientId]
    );
  },
};
