import pool from '../../config/db';
import { InboxNoticeModel } from '../../models/inboxNotice.model';
import type { I18nText } from '../i18n/text';

/**
 * Telling the administrators what a maintainer did.
 *
 * It is information, not a to-do: the notice sits in each administrator's
 * inbox and never counts toward "Needs you".
 */

export interface AdminNotice {
  kind: string;
  title: string;
  titleI18n: I18nText;
  body: string;
  bodyI18n: I18nText;
  junctionIds?: string[];
}

/** Writes one notice for every active administrator. */
export async function notifyAdmins(notice: AdminNotice): Promise<number> {
  const admins = await pool.query<{ id: number }>(
    "SELECT id FROM users WHERE role = 'ADMIN' AND status = 'active'"
  );
  for (const row of admins.rows) {
    await InboxNoticeModel.create({ recipientId: row.id, ...notice });
  }
  return admins.rows.length;
}

/** Writes one notice for one account. */
export async function notifyUser(userId: number, notice: AdminNotice): Promise<void> {
  await InboxNoticeModel.create({ recipientId: userId, ...notice });
}

/**
 * Writes a notice for every maintainer whose zones cover these junctions,
 * except the account that did it: nobody is told about their own action.
 */
export async function notifyZoneMaintainers(
  notice: AdminNotice,
  junctionIds: string[],
  exceptUserId?: number
): Promise<number> {
  if (junctionIds.length === 0) return 0;
  const rows = await pool.query<{ user_id: number }>(
    `SELECT DISTINCT ms.user_id
       FROM maintainer_subsystem ms
       JOIN junction_subsystem js ON js.subsystem_id = ms.subsystem_id
       JOIN users u ON u.id = ms.user_id
      WHERE js.junction_id = ANY($1::text[])
        AND u.role = 'MAINTAINER' AND u.status = 'active'
        AND ($2::int IS NULL OR ms.user_id <> $2)`,
    [junctionIds, exceptUserId ?? null]
  );
  for (const row of rows.rows) {
    await InboxNoticeModel.create({ recipientId: row.user_id, ...notice });
  }
  return rows.rows.length;
}

/** The codes of these junctions, as a person reads them: "T14, T15". */
export async function junctionCodes(junctionIds: string[]): Promise<string> {
  if (junctionIds.length === 0) return '';
  const rows = await pool.query<{ code: string }>(
    'SELECT code FROM junction_def WHERE id = ANY($1::text[]) ORDER BY code',
    [junctionIds]
  );
  return rows.rows.map((row) => row.code).join(', ');
}
