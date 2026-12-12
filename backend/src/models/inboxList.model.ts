import pool from '../config/db';
import { InboxModel } from './inbox.model';
import { InboxNoticeModel } from './inboxNotice.model';
import { UserModel } from './user.model';
import { canAct, type Viewer } from '../lib/inbox/canAct';
import { text, type I18nText } from '../lib/i18n/text';
import { KEYS as ALERT_KEYS } from '../lib/i18n/keys/alerts';
import { KEYS as INBOX_KEYS } from '../lib/i18n/keys/inbox';

/**
 * The merged Agent inbox: suggestions, incidents, alerts, AI decisions and
 * briefings in one list, scoped to the caller.
 *
 * Security: every value is a bound parameter. The scope is a text array of the
 * junction ids the caller controls — an empty array means no rows at all, and
 * null means every junction.
 *
 * Every row keeps the English it was written with and carries, beside it, the
 * message key and parameters the console renders in the reader's language.
 */

export type ItemKind = 'suggestion' | 'incident' | 'alert' | 'decision' | 'briefing' | 'notice';

export type Folder =
  'need' | 'all' | 'suggestion' | 'incident' | 'alert' | 'decision' | 'briefing' | 'done';

export const FOLDERS: readonly Folder[] = [
  'need',
  'all',
  'suggestion',
  'incident',
  'alert',
  'decision',
  'briefing',
  'done',
];

export interface InboxItem {
  /** `kind:numericId`, which is also what the URL carries. */
  id: string;
  kind: ItemKind;
  title: string;
  /** The title as a message key and its parameters; null for an old row. */
  titleI18n: I18nText | null;
  /** The language a model wrote the title in, when a model wrote it. */
  analysisLanguage: string | null;
  preview: string;
  junctions: string[];
  time: string;
  unread: boolean;
  state: string | null;
  /** Still waiting for somebody to decide. */
  open: boolean;
  /** Waiting for this account to decide: open, and this account may act. */
  need: boolean;
  muted: boolean;
}

export interface MutedSummary {
  count: number;
  incidentId: string | null;
  incidentTitle: string | null;
  /** The incident's title as a message key, when it has one. */
  incidentTitleI18n: I18nText | null;
}

export interface ListResult {
  items: InboxItem[];
  nextCursor: number | null;
  muted: MutedSummary | null;
}

export interface FolderCounts {
  needsYou: number;
  total: Record<Folder, number>;
  unread: Record<Folder, number>;
  next: { id: string; title: string } | null;
}

/**
 * A suggestion is open while it is waiting for a decision. Snoozing sets an
 * expiry an hour out; once that passes the suggestion is waiting again, which
 * is why the snooze is a read-time rule rather than a job that has to run.
 */
const SUGGESTION_OPEN = "(status = 'pending' OR (status = 'snoozed' AND expires_at <= NOW()))";

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Scope for a column holding an array of junction ids.
 *
 * An item is in scope only when every junction it touches is one the caller
 * controls, and an item that touches no junction at all — a network-wide rule
 * change — is never in a maintainer's scope. Overlap would show a maintainer a
 * corridor plan for junctions they do not control.
 */
function scopeOverlap(params: unknown[], junctionIds: string[] | null, column: string): string {
  if (junctionIds === null) return '';
  return ` AND ${column} <@ $${params.push(junctionIds)}::text[] AND ${column} <> '{}'`;
}

/** Scope for a column holding one junction id. */
function scopeAny(params: unknown[], junctionIds: string[] | null, column: string): string {
  if (junctionIds === null) return '';
  return ` AND ${column} = ANY($${params.push(junctionIds)}::text[])`;
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function truncate(text: string, length = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat;
}

/**
 * An alert's stored title or detail as a message key with its parameters. A
 * row written before the keys, or backfilled without parameters, keeps its
 * English: the console falls back to it when a placeholder has no parameter.
 */
function alertText(key: unknown, params: unknown, english: string): I18nText | null {
  if (typeof key !== 'string' || key === '') return null;
  const values = (params as Record<string, string | number> | null) ?? undefined;
  return text(key, english, values);
}

interface Draft {
  id: string;
  kind: ItemKind;
  title: string;
  titleI18n: I18nText | null;
  analysisLanguage: string | null;
  preview: string;
  junctionIds: string[];
  time: string;
  state: string | null;
  open: boolean;
  need: boolean;
  muted: boolean;
}

/**
 * Collects the newest items of every kind. The per-kind caps keep the merge
 * bounded; folder totals are counted in SQL instead, so a folder holding
 * thousands of muted alerts still reports the right number.
 */
async function collect(viewer: Viewer, read: Set<string>): Promise<InboxItem[]> {
  const junctionIds = viewer.junctionIds;
  const userId = viewer.id;
  const drafts: Draft[] = [];

  // Notices are addressed to one account, so the scope is the reader.
  for (const row of await InboxNoticeModel.list(userId)) {
    const unread = row.readAt === null && !read.has(`notice:${row.id}`);
    drafts.push({
      id: `n:${row.id}`,
      kind: 'notice',
      title: row.title,
      titleI18n: row.titleI18n,
      analysisLanguage: null,
      preview: truncate(row.body),
      junctionIds: row.junctionIds,
      time: row.createdAt,
      state: row.readAt === null ? 'unread' : 'read',
      open: false,
      need: false,
      muted: false,
    });
    if (unread) drafts[drafts.length - 1].state = 'unread';
  }

  const suggestionParams: unknown[] = [];
  const suggestions = await pool.query<Record<string, unknown>>(
    `SELECT id, junction_ids, title, title_i18n, why, action, status, analysis_language, created_at
       FROM suggestion
      WHERE NOT (status = 'snoozed' AND expires_at > NOW())
        ${scopeOverlap(suggestionParams, junctionIds, 'junction_ids')}
      ORDER BY created_at DESC LIMIT 200`,
    suggestionParams
  );
  for (const row of suggestions.rows) {
    const id = String(row.id);
    const status = String(row.status);
    const waiting = status === 'pending' || status === 'snoozed';
    const acts = canAct(viewer, {
      kind: 'suggestion',
      open: waiting,
      action: (row.action as Record<string, unknown> | null) ?? {},
      junctionIds: (row.junction_ids as string[]) ?? [],
    });
    const why = (row.why as string[]) ?? [];
    drafts.push({
      id: `s:${id}`,
      kind: 'suggestion',
      title: String(row.title),
      titleI18n: (row.title_i18n as I18nText | null) ?? null,
      analysisLanguage: (row.analysis_language as string | null) ?? null,
      preview: truncate(why[0] ?? JSON.stringify(row.action ?? {})),
      junctionIds: (row.junction_ids as string[]) ?? [],
      time: iso(row.created_at),
      state: waiting ? 'needs-approval' : status,
      open: waiting,
      need: acts,
      muted: false,
    });
  }

  const incidentParams: unknown[] = [];
  const incidents = await pool.query<Record<string, unknown>>(
    `SELECT id, title, title_i18n, analysis, junction_ids, status, analysis_language, opened_at
       FROM incident
      WHERE true ${scopeOverlap(incidentParams, junctionIds, 'junction_ids')}
      ORDER BY opened_at DESC LIMIT 100`,
    incidentParams
  );
  for (const row of incidents.rows) {
    const id = String(row.id);
    const status = String(row.status);
    const acts = canAct(viewer, {
      kind: 'incident',
      open: status === 'open',
      junctionIds: (row.junction_ids as string[]) ?? [],
    });
    drafts.push({
      id: `i:${id}`,
      kind: 'incident',
      title: String(row.title),
      titleI18n: (row.title_i18n as I18nText | null) ?? null,
      analysisLanguage: (row.analysis_language as string | null) ?? null,
      preview: truncate(String(row.analysis ?? '')),
      junctionIds: (row.junction_ids as string[]) ?? [],
      time: iso(row.opened_at),
      state: status === 'open' ? null : status,
      open: status === 'open',
      need: acts,
      muted: false,
    });
  }

  const alertParams: unknown[] = [];
  const alerts = await pool.query<Record<string, unknown>>(
    `SELECT id, junction_id, rule, title, title_key, params, state, muted, opened_at
       FROM alerts
      WHERE true ${scopeAny(alertParams, junctionIds, 'junction_id')}
      ORDER BY opened_at DESC LIMIT 200`,
    alertParams
  );
  for (const row of alerts.rows) {
    const id = String(row.id);
    const state = String(row.state);
    drafts.push({
      id: `a:${id}`,
      kind: 'alert',
      title: String(row.title),
      titleI18n: alertText(row.title_key, row.params, String(row.title)),
      analysisLanguage: null,
      preview: `${String(row.rule).replace(/_/g, ' ')} · ${state}`,
      junctionIds: [String(row.junction_id)],
      time: iso(row.opened_at),
      state,
      open: false,
      need: false,
      muted: row.muted === true,
    });
  }

  const decisionParams: unknown[] = [];
  const decisions = await pool.query<Record<string, unknown>>(
    `SELECT id, junction_id, proposed, applied, accepted, reject_reason, reasoning, decided_at
       FROM ai_decision
      WHERE true ${scopeAny(decisionParams, junctionIds, 'junction_id')}
      ORDER BY decided_at DESC LIMIT 100`,
    decisionParams
  );
  for (const row of decisions.rows) {
    const id = String(row.id);
    const applied = (row.applied as Record<string, unknown> | null) ?? {};
    const hasApplied = Object.keys(applied).length > 0;
    const changes = Object.entries(applied)
      .map(([key, value]) => `${key} → ${String(value)}`)
      .join(', ');
    const reason = String(row.reject_reason ?? 'no reason recorded');
    const title = hasApplied
      ? `Applied: ${changes}`
      : row.accepted
        ? 'Proposed only — nothing was applied'
        : `Refused: ${reason}`;
    drafts.push({
      id: `d:${id}`,
      kind: 'decision',
      title,
      titleI18n: hasApplied
        ? text(INBOX_KEYS.decision.applied, title, { changes })
        : row.accepted
          ? text(INBOX_KEYS.decision.proposedOnly, title)
          : text(INBOX_KEYS.decision.refused, title, { reason }),
      analysisLanguage: null,
      preview: truncate(String(row.reasoning ?? row.reject_reason ?? '')),
      junctionIds: row.junction_id === null ? [] : [String(row.junction_id)],
      time: iso(row.decided_at),
      state: hasApplied ? 'applied' : 'not-applied',
      open: false,
      need: false,
      muted: false,
    });
  }

  // A briefing with no recipient is the network one, which administrators
  // read; a maintainer reads the one written for them.
  const briefings = await pool.query<Record<string, unknown>>(
    `SELECT id, window_from, window_to, body, created_at FROM briefing
      WHERE recipient_id = $1 OR (recipient_id IS NULL AND $2)
      ORDER BY created_at DESC LIMIT 30`,
    [userId, viewer.role === 'ADMIN']
  );
  for (const row of briefings.rows) {
    const id = String(row.id);
    const from = iso(row.window_from).slice(11, 16);
    const to = iso(row.window_to).slice(11, 16);
    const title = `Shift briefing · ${from}–${to}`;
    drafts.push({
      id: `b:${id}`,
      kind: 'briefing',
      title,
      titleI18n: text(INBOX_KEYS.briefing.title, title, { from, to }),
      analysisLanguage: null,
      preview: truncate(String(row.body ?? '')),
      junctionIds: [],
      time: iso(row.created_at),
      state: null,
      open: false,
      need: false,
      muted: false,
    });
  }

  const ids = [...new Set(drafts.flatMap((draft) => draft.junctionIds))];
  const codes = new Map<string, string>();
  if (ids.length > 0) {
    const rows = await pool.query<{ id: string; code: string }>(
      'SELECT id, code FROM junction_def WHERE id = ANY($1::text[])',
      [ids]
    );
    for (const row of rows.rows) codes.set(row.id, row.code);
  }

  return drafts
    .map((draft) => {
      const [kind, numericId] = draft.id.split(':');
      return {
        id: draft.id,
        kind: draft.kind,
        title: draft.title,
        titleI18n: draft.titleI18n,
        analysisLanguage: draft.analysisLanguage,
        preview: draft.preview,
        junctions: draft.junctionIds.map((id) => codes.get(id) ?? id),
        time: draft.time,
        unread: !read.has(`${kind}:${numericId}`),
        state: draft.state,
        open: draft.open,
        need: draft.need,
        muted: draft.muted,
      };
    })
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
}

/** Whether an item has left the inbox's open state. */
function isDone(item: InboxItem): boolean {
  if (item.kind === 'suggestion' || item.kind === 'incident') return !item.open;
  return false;
}

function inFolder(item: InboxItem, folder: Folder): boolean {
  const done = isDone(item);
  switch (folder) {
    case 'need':
      return item.need;
    case 'all':
      return item.kind === 'notice' || !done || item.kind === 'alert';
    case 'suggestion':
      return item.kind === 'suggestion' && !done;
    case 'incident':
      return item.kind === 'incident' && !done;
    case 'alert':
      return item.kind === 'alert';
    case 'decision':
      return item.kind === 'decision';
    case 'briefing':
      return item.kind === 'briefing';
    case 'done':
      return done && item.kind !== 'alert' && item.kind !== 'notice';
  }
}

export const InboxListModel = {
  async list(opts: {
    /** The account reading the inbox: its scope, its permissions, its notices. */
    viewer: Viewer;
    folder: Folder;
    query: string;
    cursor: number;
    limit: number;
    read: Set<string>;
  }): Promise<ListResult> {
    const items = await collect(opts.viewer, opts.read);
    const junctionIds = opts.viewer.junctionIds;
    const needle = opts.query.trim().toLowerCase();
    const matches = items.filter(
      (item) =>
        inFolder(item, opts.folder) &&
        (!needle ||
          `${item.title} ${item.preview} ${item.junctions.join(' ')}`
            .toLowerCase()
            .includes(needle))
    );

    // Muted alerts are folded away everywhere except the alerts folder itself.
    const visible = opts.folder === 'alert' ? matches : matches.filter((item) => !item.muted);

    let muted: MutedSummary | null = null;
    if (opts.folder !== 'alert' && matches.some((item) => item.muted)) {
      const params: unknown[] = [];
      const summary = await pool.query<{
        n: string;
        incident_id: string | null;
        title: string | null;
        title_i18n: I18nText | null;
      }>(
        `SELECT COUNT(*)::text AS n, a.incident_id, i.title, i.title_i18n
           FROM alerts a LEFT JOIN incident i ON i.id = a.incident_id
          WHERE a.muted ${scopeAny(params, junctionIds, 'a.junction_id')}
          GROUP BY a.incident_id, i.title, i.title_i18n
          ORDER BY COUNT(*) DESC LIMIT 1`,
        params
      );
      const top = summary.rows[0];
      muted = {
        count: Number(top?.n ?? 0),
        incidentId: top?.incident_id ? `i:${top.incident_id}` : null,
        incidentTitle: top?.title ?? null,
        incidentTitleI18n: top?.title_i18n ?? null,
      };
    }

    const page = visible.slice(opts.cursor, opts.cursor + opts.limit);
    const nextCursor = opts.cursor + opts.limit < visible.length ? opts.cursor + opts.limit : null;
    return { items: page, nextCursor, muted };
  },

  /** Folder totals and unread counts, counted in SQL so they stay exact. */
  async counts(viewer: Viewer): Promise<FolderCounts> {
    const junctionIds = viewer.junctionIds;
    const userId = viewer.id;
    const unreadSql = (kind: ItemKind) =>
      `NOT EXISTS (SELECT 1 FROM inbox_read r
                    WHERE r.user_id = $1 AND r.item_kind = '${kind}' AND r.item_id = t.id)`;

    // `$1` is the account; the scope parameters follow it.
    const openParams: unknown[] = [userId];
    const suggestionParams: unknown[] = [userId];
    const suggestions = await pool.query<Record<string, unknown>>(
      `SELECT COUNT(*) FILTER (WHERE ${SUGGESTION_OPEN})::int AS open,
              COUNT(*) FILTER (WHERE NOT (${SUGGESTION_OPEN}))::int AS done,
              COUNT(*) FILTER (WHERE ${SUGGESTION_OPEN} AND ${unreadSql('suggestion')})::int AS unread
         FROM suggestion t WHERE true ${scopeOverlap(suggestionParams, junctionIds, 'junction_ids')}`,
      suggestionParams
    );

    const incidentParams: unknown[] = [userId];
    const incidents = await pool.query<Record<string, unknown>>(
      `SELECT COUNT(*) FILTER (WHERE status = 'open')::int AS open,
              COUNT(*) FILTER (WHERE status <> 'open')::int AS done,
              COUNT(*) FILTER (WHERE status = 'open' AND ${unreadSql('incident')})::int AS unread
         FROM incident t WHERE true ${scopeOverlap(incidentParams, junctionIds, 'junction_ids')}`,
      incidentParams
    );

    const alertParams: unknown[] = [userId];
    const alerts = await pool.query<Record<string, unknown>>(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE muted)::int AS muted,
              COUNT(*) FILTER (WHERE NOT muted AND ${unreadSql('alert')})::int AS unread
         FROM alerts t WHERE true ${scopeAny(alertParams, junctionIds, 'junction_id')}`,
      alertParams
    );

    const decisionParams: unknown[] = [userId];
    const decisions = await pool.query<Record<string, unknown>>(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE ${unreadSql('decision')})::int AS unread
         FROM ai_decision t WHERE true ${scopeAny(decisionParams, junctionIds, 'junction_id')}`,
      decisionParams
    );

    const briefings = await pool.query<Record<string, unknown>>(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE ${unreadSql('briefing')})::int AS unread
         FROM briefing t
        WHERE recipient_id = $1 OR (recipient_id IS NULL AND $2)`,
      [userId, viewer.role === 'ADMIN']
    );

    const noticeUnread = await InboxNoticeModel.countUnread(userId);

    // "Needs you" is what this account could decide, not everything open.
    const openRows = await pool.query<{
      kind: string;
      action: Record<string, unknown> | null;
      junction_ids: string[];
      unread: boolean;
    }>(
      `SELECT 'suggestion' AS kind, action, junction_ids,
              NOT EXISTS (SELECT 1 FROM inbox_read r
                           WHERE r.user_id = $1 AND r.item_kind = 'suggestion' AND r.item_id = t.id) AS unread
         FROM suggestion t WHERE ${SUGGESTION_OPEN} ${scopeOverlap(openParams, junctionIds, 'junction_ids')}
       UNION ALL
       SELECT 'incident', NULL, junction_ids,
              NOT EXISTS (SELECT 1 FROM inbox_read r
                           WHERE r.user_id = $1 AND r.item_kind = 'incident' AND r.item_id = t.id)
         FROM incident t WHERE status = 'open' ${scopeOverlap(openParams, junctionIds, 'junction_ids')}`,
      openParams
    );
    const mine = openRows.rows.filter((row) =>
      canAct(viewer, {
        kind: row.kind,
        open: true,
        action: row.action,
        junctionIds: row.junction_ids ?? [],
      })
    );
    const needsYou = mine.length;
    const unreadNeed = mine.filter((row) => row.unread).length;

    const s = suggestions.rows[0] ?? {};
    const i = incidents.rows[0] ?? {};
    const a = alerts.rows[0] ?? {};
    const d = decisions.rows[0] ?? {};
    const b = briefings.rows[0] ?? {};

    const openSuggestions = num(s.open);
    const openIncidents = num(i.open);
    const alertTotal = num(a.total);
    const unmutedAlerts = alertTotal - num(a.muted);
    const decisionTotal = num(d.total);
    const briefingTotal = num(b.total);

    return {
      needsYou,
      total: {
        need: needsYou,
        all:
          openSuggestions +
          openIncidents +
          unmutedAlerts +
          decisionTotal +
          briefingTotal +
          noticeUnread,
        suggestion: openSuggestions,
        incident: openIncidents,
        alert: alertTotal,
        decision: decisionTotal,
        briefing: briefingTotal,
        done: num(s.done) + num(i.done),
      },
      unread: {
        need: unreadNeed,
        all:
          num(s.unread) +
          num(i.unread) +
          num(a.unread) +
          num(d.unread) +
          num(b.unread) +
          noticeUnread,
        suggestion: num(s.unread),
        incident: num(i.unread),
        alert: num(a.unread),
        decision: num(d.unread),
        briefing: num(b.unread),
        done: 0,
      },
      next: await InboxModel.newestActionable(viewer),
    };
  },

  /** Marks a page as read, for "Mark all read". */
  async markManyRead(userId: number, ids: Array<{ kind: ItemKind; id: string }>): Promise<number> {
    if (ids.length === 0) return 0;
    const values: unknown[] = [];
    const rows = ids
      .map((entry, index) => {
        values.push(userId, entry.kind, entry.id);
        const base = index * 3;
        return `($${base + 1}, $${base + 2}, $${base + 3})`;
      })
      .join(',');
    const result = await pool.query(
      `INSERT INTO inbox_read (user_id, item_kind, item_id) VALUES ${rows}
       ON CONFLICT (user_id, item_kind, item_id) DO NOTHING`,
      values
    );
    return result.rowCount ?? 0;
  },

  /** The alerts behind an incident, bucketed for its chart. */
  async incidentSeries(incidentId: string): Promise<{
    bucket: 'minute' | 'hour';
    labels: string[];
    rules: Array<{ rule: string; counts: number[] }>;
  }> {
    const span = await pool.query<{ from: Date | null; to: Date | null }>(
      'SELECT MIN(opened_at) AS from, MAX(opened_at) AS to FROM alerts WHERE incident_id = $1',
      [incidentId]
    );
    const from = span.rows[0]?.from;
    const to = span.rows[0]?.to;
    if (!from || !to) return { bucket: 'hour', labels: [], rules: [] };

    // A short incident is read per minute; a long one per hour.
    const bucket = to.getTime() - from.getTime() <= 2 * 3_600_000 ? 'minute' : 'hour';
    const result = await pool.query<{ bucket: Date; rule: string; n: number }>(
      `SELECT date_trunc('${bucket}', opened_at) AS bucket, rule, COUNT(*)::int AS n
         FROM alerts WHERE incident_id = $1
        GROUP BY 1, 2 ORDER BY 1`,
      [incidentId]
    );

    const labels = [...new Set(result.rows.map((row) => row.bucket.toISOString()))].sort();
    const rules = [...new Set(result.rows.map((row) => row.rule))].sort();
    return {
      bucket,
      labels,
      rules: rules.map((rule) => ({
        rule,
        counts: labels.map((label) =>
          result.rows
            .filter((row) => row.rule === rule && row.bucket.toISOString() === label)
            .reduce((sum, row) => sum + row.n, 0)
        ),
      })),
    };
  },
};

/** What the reading pane needs for one item. */
export interface ItemDetail {
  id: string;
  kind: ItemKind;
  title: string;
  /** The title as a message key and its parameters; null for an old row. */
  titleI18n: I18nText | null;
  /** The language a model wrote the prose in, when a model wrote it. */
  analysisLanguage: string | null;
  junctions: string[];
  time: string;
  state: string | null;
  need: boolean;
  unread: boolean;
  data: Record<string, unknown>;
}

export const InboxDetailModel = {
  async get(kind: ItemKind, numericId: string, viewer: Viewer): Promise<ItemDetail | null> {
    const junctionIds = viewer.junctionIds;
    const userId = viewer.id;
    const read = await InboxModel.readSet(userId);
    const codes = async (ids: string[]): Promise<string[]> => {
      if (ids.length === 0) return [];
      const rows = await pool.query<{ id: string; code: string }>(
        'SELECT id, code FROM junction_def WHERE id = ANY($1::text[])',
        [ids]
      );
      const map = new Map(rows.rows.map((row) => [row.id, row.code]));
      return ids.map((id) => map.get(id) ?? id);
    };
    const inScope = (ids: string[]): boolean =>
      junctionIds === null || (ids.length > 0 && ids.every((id) => junctionIds.includes(id)));

    if (kind === 'suggestion') {
      const row = await InboxModel.getSuggestion(numericId);
      if (!row || !inScope(row.junction_ids)) return null;
      const canUndo =
        row.status === 'applied' &&
        row.decided_at !== null &&
        Date.now() - Date.parse(row.decided_at) <= 24 * 3_600_000;
      return {
        id: `s:${row.id}`,
        kind,
        title: row.title,
        titleI18n: row.title_i18n,
        analysisLanguage: row.analysis_language,
        junctions: await codes(row.junction_ids),
        time: row.created_at,
        state: row.status === 'pending' ? 'needs-approval' : row.status,
        need: canAct(viewer, {
          kind: 'suggestion',
          open: row.status === 'pending' || row.status === 'snoozed',
          action: row.action,
          junctionIds: row.junction_ids,
        }),
        unread: !read.has(`suggestion:${row.id}`),
        data: {
          suggestionKind: row.kind,
          why: row.why,
          whyI18n: row.why_i18n,
          action: row.action,
          test: row.test,
          testReason: row.test_reason,
          safety: row.safety,
          risk: row.risk,
          confidence: row.confidence,
          source: row.source,
          status: row.status,
          reason: row.reason,
          decidedAt: row.decided_at,
          canUndo,
        },
      };
    }

    if (kind === 'incident') {
      const row = await InboxModel.getIncident(numericId);
      if (!row || !inScope(row.junction_ids)) return null;
      const series = await InboxListModel.incidentSeries(row.id);
      const alertCount = await pool.query<{ n: string }>(
        'SELECT COUNT(*)::text AS n FROM alerts WHERE incident_id = $1',
        [row.id]
      );
      const closedBy =
        row.closed_by === null ? null : await UserModel.findById(Number(row.closed_by));
      return {
        id: `i:${row.id}`,
        kind,
        title: row.title,
        titleI18n: row.title_i18n,
        analysisLanguage: row.analysis_language,
        junctions: await codes(row.junction_ids),
        time: row.opened_at,
        state: row.status === 'open' ? null : row.status,
        need: canAct(viewer, {
          kind: 'incident',
          open: row.status === 'open',
          junctionIds: row.junction_ids,
        }),
        unread: !read.has(`incident:${row.id}`),
        data: {
          incidentKind: row.kind,
          severity: row.severity,
          rules: row.rules,
          analysis: row.analysis,
          analysisI18n: row.analysis_i18n,
          confidence: row.confidence,
          steps: row.steps,
          status: row.status,
          resolvedAt: row.resolved_at,
          closedAt: row.closed_at,
          closedNote: row.closed_note,
          closedBy: closedBy ? (closedBy.full_name ?? closedBy.username) : null,
          alertCount: Number(alertCount.rows[0]?.n ?? 0),
          series,
          draftWorkOrder: draftWorkOrder(row.title, row.rules, row.analysis, row.steps),
        },
      };
    }

    if (kind === 'notice') {
      const row = await InboxNoticeModel.get(numericId, userId);
      if (!row) return null;
      return {
        id: `n:${row.id}`,
        kind,
        title: row.title,
        titleI18n: row.titleI18n,
        analysisLanguage: null,
        junctions: await codes(row.junctionIds),
        time: row.createdAt,
        state: row.readAt === null ? 'unread' : 'read',
        need: false,
        unread: row.readAt === null,
        data: { body: row.body, bodyI18n: row.bodyI18n, noticeKind: row.kind },
      };
    }

    if (kind === 'alert') {
      const row = await pool.query<Record<string, unknown>>(
        `SELECT a.id, a.junction_id, a.rule, a.severity, a.title, a.detail, a.title_key, a.detail_key,
                a.params, a.state,
                a.opened_at, a.resolved_at, a.acknowledged_at, a.ack_note, a.muted,
                a.incident_id, i.title AS incident_title, j.code AS code, j.name AS junction_name
           FROM alerts a
           LEFT JOIN incident i ON i.id = a.incident_id
           LEFT JOIN junction_def j ON j.id = a.junction_id
          WHERE a.id = $1`,
        [numericId]
      );
      const alert = row.rows[0];
      if (!alert) return null;
      const junctionId = String(alert.junction_id);
      if (junctionIds !== null && !junctionIds.includes(junctionId)) return null;

      const mutedCount = alert.muted
        ? await pool.query<{ n: string }>(
            'SELECT COUNT(*)::text AS n FROM alerts WHERE muted AND rule = $1',
            [String(alert.rule)]
          )
        : null;
      const triage = triageNote(alert);
      const title = String(alert.title);

      return {
        id: `a:${String(alert.id)}`,
        kind,
        title,
        titleI18n: alertText(alert.title_key, alert.params, title),
        analysisLanguage: null,
        junctions: [String(alert.code ?? junctionId)],
        time: iso(alert.opened_at),
        state: String(alert.state),
        need: false,
        unread: !read.has(`alert:${String(alert.id)}`),
        data: {
          rule: alert.rule,
          severity: alert.severity,
          detail: alert.detail,
          // The alert's own columns, as the engine wrote them.
          title_key: alert.title_key ?? null,
          detail_key: alert.detail_key ?? null,
          params: alert.params ?? {},
          junctionId,
          junctionName: alert.junction_name,
          muted: alert.muted === true,
          acknowledgedAt: alert.acknowledged_at,
          ackNote: alert.ack_note,
          resolvedAt: alert.resolved_at,
          incidentId: alert.incident_id ? `i:${String(alert.incident_id)}` : null,
          incidentTitle: alert.incident_title ?? null,
          mutedCount: mutedCount ? Number(mutedCount.rows[0]?.n ?? 0) : 0,
          triage: triage.note,
          triageI18n: triage.i18n,
        },
      };
    }

    if (kind === 'decision') {
      const row = await pool.query<Record<string, unknown>>(
        `SELECT d.id, d.junction_id, d.decided_at, d.input_state, d.proposed, d.applied,
                d.accepted, d.reject_reason, d.reasoning, d.prompt_tokens, d.output_tokens,
                d.cost_usd, d.latency_ms, d.source, d.suggestion_id, j.code AS code
           FROM ai_decision d LEFT JOIN junction_def j ON j.id = d.junction_id
          WHERE d.id = $1`,
        [numericId]
      );
      const decision = row.rows[0];
      if (!decision) return null;
      const junctionId = decision.junction_id === null ? null : String(decision.junction_id);
      if (junctionId !== null && junctionIds !== null && !junctionIds.includes(junctionId))
        return null;

      const applied = await pool.query<Record<string, unknown>>(
        `SELECT id, param, before, after FROM ai_applied
          WHERE decision_id = $1 AND undone_at IS NULL ORDER BY applied_at`,
        [numericId]
      );

      return {
        id: `d:${String(decision.id)}`,
        kind,
        title: 'AI decision',
        titleI18n: text(INBOX_KEYS.decision.title, 'AI decision'),
        analysisLanguage: null,
        junctions: decision.code ? [String(decision.code)] : [],
        time: iso(decision.decided_at),
        state: applied.rows.length > 0 ? 'applied' : 'not-applied',
        need: false,
        unread: !read.has(`decision:${String(decision.id)}`),
        data: {
          junctionId,
          input: decision.input_state,
          proposed: decision.proposed,
          applied: decision.applied,
          accepted: decision.accepted,
          rejectReason: decision.reject_reason,
          reasoning: decision.reasoning,
          source: decision.source,
          tokens: num(decision.prompt_tokens) + num(decision.output_tokens),
          costUsd: num(decision.cost_usd),
          latencyMs: num(decision.latency_ms),
          openApplied: applied.rows.map((entry) => ({
            id: String(entry.id),
            param: String(entry.param),
            before: entry.before,
            after: entry.after,
          })),
        },
      };
    }

    const briefing = await InboxModel.getBriefing(numericId);
    if (!briefing) return null;
    const mine = briefing.recipient_id === viewer.id;
    const network = briefing.recipient_id === null && viewer.role === 'ADMIN';
    if (!mine && !network) return null;
    const from = briefing.window_from.slice(11, 16);
    const to = briefing.window_to.slice(11, 16);
    const title = `Shift briefing · ${from}–${to}`;
    return {
      id: `b:${briefing.id}`,
      kind: 'briefing',
      title,
      titleI18n: text(INBOX_KEYS.briefing.title, title, { from, to }),
      analysisLanguage: null,
      junctions: [],
      time: briefing.created_at,
      state: null,
      need: false,
      unread: !read.has(`briefing:${briefing.id}`),
      data: { body: briefing.body, windowFrom: briefing.window_from, windowTo: briefing.window_to },
    };
  },
};

/** The agent's note on an alert, from what it knows about it. */
function triageNote(alert: Record<string, unknown>): { note: string; i18n: I18nText } {
  const muted = alert.muted === true;
  const incidentTitle = alert.incident_title ? String(alert.incident_title) : null;

  if (muted && incidentTitle) {
    const note = `Muted and grouped under “${incidentTitle}”. The agent muted it because the same rule fires across the network and clears on its own; it is part of that pattern rather than a fault of its own.`;
    return { note, i18n: text(ALERT_KEYS.triage.muted, note, { incident: incidentTitle }) };
  }
  if (incidentTitle) {
    const note = `Linked to “${incidentTitle}”. The incident is what the agent thinks is happening at this junction.`;
    return { note, i18n: text(ALERT_KEYS.triage.linked, note, { incident: incidentTitle }) };
  }
  if (alert.state === 'resolved') {
    const note = 'Resolved without anyone acting. No action suggested.';
    return { note, i18n: text(ALERT_KEYS.triage.resolved, note) };
  }
  const note =
    'No incident groups this alert and the agent has proposed nothing for it. Acknowledge it if you have looked.';
  return { note, i18n: text(ALERT_KEYS.triage.none, note) };
}

/** A work-order draft a person can edit before sending. */
function draftWorkOrder(title: string, rules: string[], analysis: string, steps: unknown): string {
  const lines = [title, ''];
  if (rules.length > 0) lines.push(`Rules involved: ${rules.join(', ')}`);
  lines.push('', analysis);
  if (Array.isArray(steps) && steps.length > 0) {
    lines.push('', 'Suggested:');
    for (const step of steps) lines.push(`- ${String(step)}`);
  }
  return lines.join('\n');
}
