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
