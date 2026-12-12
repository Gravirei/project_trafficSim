import pool from '../config/db';
import type { I18nText } from '../lib/i18n/text';
import { canAct, type Viewer } from '../lib/inbox/canAct';

/**
 * The Agent inbox: incidents, suggestions, briefings and their read state.
 *
 * Security: every value is a bound parameter. `junction_ids` is a text array
 * the analysers fill from junction ids the database already holds, and the
 * routes scope every read to the junctions the caller may see.
 *
 * Every row keeps the English it was written with — the audit log, the work
 * order and the model read that — and, beside it, the message key with its
 * parameters that the console renders in the reader's language.
 */

export type ItemKind = 'suggestion' | 'incident' | 'alert' | 'decision' | 'briefing' | 'notice';

export interface IncidentRow {
  id: string;
  key: string;
  kind: string;
  title: string;
  /** The title as a message key and its parameters; null before V030. */
  title_i18n: I18nText | null;
  severity: string;
  rules: string[];
  junction_ids: string[];
  analysis: string;
  /** The analysis as a message key, when a template wrote it. */
  analysis_i18n: I18nText | null;
  /** The language a model wrote the prose in, when a model wrote it. */
  analysis_language: string | null;
  confidence: number;
  steps: unknown;
  status: string;
  opened_at: string;
  resolved_at: string | null;
  /** Who closed it, what was done, and when. */
  closed_by: number | null;
  closed_at: string | null;
  closed_note: string | null;
}

export interface SuggestionRow {
  id: string;
  key: string;
  kind: string;
  junction_ids: string[];
  title: string;
  /** The title as a message key and its parameters; null before V030. */
  title_i18n: I18nText | null;
  why: string[];
  /** The same lines as message keys; empty when a model wrote them. */
  why_i18n: I18nText[];
  /** The analysis as a message key, when a template wrote one. */
  analysis_i18n: I18nText | null;
  /** The language a model wrote the prose in, when a model wrote it. */
  analysis_language: string | null;
  action: Record<string, unknown>;
  test: unknown;
  test_reason: string | null;
  safety: { ok?: boolean; text?: string };
  confidence: number;
  risk: string;
  status: string;
  decided_by: number | null;
  decided_at: string | null;
  reason: string | null;
  source: string;
  created_at: string;
  expires_at: string | null;
}

export interface BriefingRow {
  /** The account it was written for; null is the network briefing. */
  recipient_id: number | null;
  id: string;
  window_from: string;
  window_to: string;
  body: string;
  created_at: string;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** A stored message key with its parameters, or null when the row has none. */
function keyed(value: unknown): I18nText | null {
  if (typeof value !== 'object' || value === null) return null;
  const entry = value as Partial<I18nText>;
  return typeof entry.key === 'string' && entry.key !== '' ? (entry as I18nText) : null;
}

function keyedList(value: unknown): I18nText[] {
  if (!Array.isArray(value)) return [];
  return value.map(keyed).filter((entry): entry is I18nText => entry !== null);
}

function language(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function toIncident(row: Record<string, unknown>): IncidentRow {
  return {
    id: String(row.id),
    key: String(row.key),
    kind: String(row.kind),
    title: String(row.title),
    title_i18n: keyed(row.title_i18n),
    severity: String(row.severity),
    rules: (row.rules as string[]) ?? [],
    junction_ids: (row.junction_ids as string[]) ?? [],
    analysis: String(row.analysis ?? ''),
    analysis_i18n: keyed(row.analysis_i18n),
    analysis_language: language(row.analysis_language),
    confidence: num(row.confidence),
    steps: row.steps ?? [],
    status: String(row.status),
    opened_at: (row.opened_at as Date).toISOString(),
    resolved_at: row.resolved_at ? (row.resolved_at as Date).toISOString() : null,
    closed_by: row.closed_by === null || row.closed_by === undefined ? null : num(row.closed_by),
    closed_at: row.closed_at ? (row.closed_at as Date).toISOString() : null,
    closed_note:
      row.closed_note === null || row.closed_note === undefined ? null : String(row.closed_note),
  };
}

function toSuggestion(row: Record<string, unknown>): SuggestionRow {
  return {
    id: String(row.id),
    key: String(row.key),
    kind: String(row.kind),
    junction_ids: (row.junction_ids as string[]) ?? [],
    title: String(row.title),
    title_i18n: keyed(row.title_i18n),
    why: (row.why as string[]) ?? [],
    why_i18n: keyedList(row.why_i18n),
    analysis_i18n: keyed(row.analysis_i18n),
    analysis_language: language(row.analysis_language),
    action: (row.action as Record<string, unknown>) ?? {},
    test: row.test ?? null,
    test_reason:
      row.test_reason === null || row.test_reason === undefined ? null : String(row.test_reason),
    safety: (row.safety as { ok?: boolean; text?: string }) ?? {},
    confidence: num(row.confidence),
    risk: String(row.risk),
    status: String(row.status),
    decided_by:
      row.decided_by === null || row.decided_by === undefined ? null : num(row.decided_by),
    decided_at: row.decided_at ? (row.decided_at as Date).toISOString() : null,
    reason: row.reason === null || row.reason === undefined ? null : String(row.reason),
    source: String(row.source),
    created_at: (row.created_at as Date).toISOString(),
    expires_at: row.expires_at ? (row.expires_at as Date).toISOString() : null,
  };
}

const INCIDENT_COLUMNS =
  'id, key, kind, title, title_i18n, severity, rules, junction_ids, analysis, analysis_i18n, analysis_language, confidence, steps, status, opened_at, resolved_at, closed_by, closed_at, closed_note';
const SUGGESTION_COLUMNS =
  'id, key, kind, junction_ids, title, title_i18n, why, why_i18n, analysis_i18n, analysis_language, action, test, test_reason, safety, confidence, risk, status, decided_by, decided_at, reason, source, created_at, expires_at';

export const InboxModel = {
  /**
   * Creates or updates the open incident with this key. A re-run must not add
   * a second copy of the same finding.
   */
  async upsertIncident(entry: {
    key: string;
    kind: string;
    title: string;
    /** The title as a message key and its parameters. */
    titleI18n?: I18nText | null;
    severity: string;
    rules: string[];
    junctionIds: string[];
    analysis: string;
    /** The analysis as a message key, when a template wrote it. */
    analysisI18n?: I18nText | null;
    /** The language a model wrote the prose in, when a model wrote it. */
    analysisLanguage?: string | null;
    confidence: number;
    steps?: unknown;
  }): Promise<IncidentRow> {
    const result = await pool.query(
      `INSERT INTO incident (key, kind, title, title_i18n, severity, rules, junction_ids, analysis,
                             analysis_i18n, analysis_language, confidence, steps)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9::jsonb,$10,$11,$12::jsonb)
       ON CONFLICT (key) WHERE status = 'open' DO UPDATE SET
         title = EXCLUDED.title, title_i18n = EXCLUDED.title_i18n,
         severity = EXCLUDED.severity, rules = EXCLUDED.rules,
         junction_ids = EXCLUDED.junction_ids, analysis = EXCLUDED.analysis,
         analysis_i18n = EXCLUDED.analysis_i18n, analysis_language = EXCLUDED.analysis_language,
         confidence = EXCLUDED.confidence, steps = EXCLUDED.steps
       RETURNING ${INCIDENT_COLUMNS}`,
      [
        entry.key,
        entry.kind,
        entry.title,
        entry.titleI18n ? JSON.stringify(entry.titleI18n) : null,
        entry.severity,
        entry.rules,
        entry.junctionIds,
        entry.analysis,
        entry.analysisI18n ? JSON.stringify(entry.analysisI18n) : null,
        entry.analysisLanguage ?? null,
        entry.confidence,
        JSON.stringify(entry.steps ?? []),
      ]
    );
    return toIncident(result.rows[0]);
  },

  /** Puts a set of alerts into an incident, muting them while it is open. */
  async linkAlerts(incidentId: string, alertIds: string[], muted: boolean): Promise<number> {
    if (alertIds.length === 0) return 0;
    const result = await pool.query(
      'UPDATE alerts SET incident_id = $1, muted = $2 WHERE id = ANY($3::bigint[])',
      [incidentId, muted, alertIds]
    );
    return result.rowCount ?? 0;
  },

  async listIncidents(junctionIds: string[] | null, limit: number): Promise<IncidentRow[]> {
    const params: unknown[] = [];
    const where =
      junctionIds === null ? '' : `WHERE junction_ids && $${params.push(junctionIds)}::text[]`;
    params.push(limit);
    const result = await pool.query(
      `SELECT ${INCIDENT_COLUMNS} FROM incident ${where} ORDER BY opened_at DESC LIMIT $${params.length}`,
      params
    );
    return result.rows.map(toIncident);
  },

  async getIncident(id: string): Promise<IncidentRow | null> {
    const result = await pool.query(`SELECT ${INCIDENT_COLUMNS} FROM incident WHERE id = $1`, [id]);
    return result.rows[0] ? toIncident(result.rows[0]) : null;
  },

  /** Closes the open incident with this key, if there is one. */
  async closeIncidentByKey(key: string): Promise<void> {
    const open = await pool.query<{ id: string }>(
      "SELECT id FROM incident WHERE key = $1 AND status <> 'closed'",
      [key]
    );
    for (const row of open.rows) await this.closeIncident(row.id);
  },

  /** Closes an incident, keeping what was done and who closed it. */
  async closeIncident(
    id: string,
    close: { by?: number | null; note?: string | null } = {}
  ): Promise<IncidentRow | null> {
    const result = await pool.query(
      `UPDATE incident
          SET status = 'closed', resolved_at = NOW(),
              closed_by = $2, closed_at = NOW(), closed_note = $3
        WHERE id = $1 AND status <> 'closed'
        RETURNING ${INCIDENT_COLUMNS}`,
      [id, close.by ?? null, close.note ?? null]
    );
    if (!result.rows[0]) return this.getIncident(id);
    // The alerts stop being muted once the incident they belong to is closed.
    await pool.query('UPDATE alerts SET muted = FALSE WHERE incident_id = $1', [id]);
    return toIncident(result.rows[0]);
  },

  /**
   * Creates or updates the pending suggestion with this key, so an analyser
   * that runs every few minutes does not fill the inbox with copies.
   */
  async upsertSuggestion(entry: {
    key: string;
    kind: string;
    junctionIds: string[];
    title: string;
    /** The title as a message key and its parameters. */
    titleI18n?: I18nText | null;
    why: string[];
    /** The same lines as message keys, one per line, when templates wrote them. */
    whyI18n?: I18nText[];
    action: Record<string, unknown>;
    test?: unknown;
    testReason?: string | null;
    safety: { ok: boolean; text: string };
    confidence: number;
    risk: string;
    source: string;
    /** The language a model wrote the prose in, when a model wrote it. */
    analysisLanguage?: string | null;
    expiresAt?: Date | null;
  }): Promise<SuggestionRow> {
    const result = await pool.query(
      `INSERT INTO suggestion
         (key, kind, junction_ids, title, title_i18n, why, why_i18n, action, test, test_reason,
          safety, confidence, risk, source, analysis_language, expires_at)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,$10,$11::jsonb,$12,$13,$14,$15,$16)
       ON CONFLICT (key) WHERE status IN ('pending','snoozed') DO UPDATE SET
         title = EXCLUDED.title, title_i18n = EXCLUDED.title_i18n,
         why = EXCLUDED.why, why_i18n = EXCLUDED.why_i18n, action = EXCLUDED.action,
         test = EXCLUDED.test, test_reason = EXCLUDED.test_reason,
         safety = EXCLUDED.safety, confidence = EXCLUDED.confidence, risk = EXCLUDED.risk,
         analysis_language = EXCLUDED.analysis_language, expires_at = EXCLUDED.expires_at
       RETURNING ${SUGGESTION_COLUMNS}`,
      [
        entry.key,
        entry.kind,
        entry.junctionIds,
        entry.title,
        entry.titleI18n ? JSON.stringify(entry.titleI18n) : null,
        JSON.stringify(entry.why),
        JSON.stringify(entry.whyI18n ?? []),
        JSON.stringify(entry.action),
        entry.test === undefined ? null : JSON.stringify(entry.test),
        entry.testReason ?? null,
        JSON.stringify(entry.safety),
        entry.confidence,
        entry.risk,
        entry.source,
        entry.analysisLanguage ?? null,
        entry.expiresAt ?? null,
      ]
    );
    return toSuggestion(result.rows[0]);
  },

  async listSuggestions(
    junctionIds: string[] | null,
    limit: number,
    statuses?: string[]
  ): Promise<SuggestionRow[]> {
    const params: unknown[] = [];
    const clauses: string[] = [];
    if (junctionIds !== null) clauses.push(`junction_ids && $${params.push(junctionIds)}::text[]`);
    if (statuses && statuses.length > 0)
      clauses.push(`status = ANY($${params.push(statuses)}::text[])`);
    params.push(limit);
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const result = await pool.query(
      `SELECT ${SUGGESTION_COLUMNS} FROM suggestion ${where} ORDER BY created_at DESC LIMIT $${params.length}`,
      params
    );
    return result.rows.map(toSuggestion);
  },

  async getSuggestion(id: string): Promise<SuggestionRow | null> {
    const result = await pool.query(`SELECT ${SUGGESTION_COLUMNS} FROM suggestion WHERE id = $1`, [
      id,
    ]);
    return result.rows[0] ? toSuggestion(result.rows[0]) : null;
  },

  /** How many suggestions are waiting for a decision in the caller's scope. */
  async countPending(junctionIds: string[] | null): Promise<number> {
    const params: unknown[] = [];
    const scope =
      junctionIds === null ? '' : `AND junction_ids && $${params.push(junctionIds)}::text[]`;
    const result = await pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM suggestion WHERE status = 'pending' ${scope}`,
      params
    );
    return Number(result.rows[0]?.n ?? 0);
  },

  /** The newest suggestion waiting for a decision, for the bot's nudge. */
  /**
   * The newest waiting suggestion this account could decide, so a nudge links
   * to something the person can actually resolve.
   */
  async newestActionable(viewer: Viewer): Promise<{ id: string; title: string } | null> {
    const params: unknown[] = [];
    const scope =
      viewer.junctionIds === null
        ? ''
        : `AND junction_ids && $${params.push(viewer.junctionIds)}::text[]`;
    const result = await pool.query<{
      id: string;
      title: string;
      action: Record<string, unknown> | null;
      junction_ids: string[];
    }>(
      `SELECT id, title, action, junction_ids FROM suggestion WHERE status = 'pending' ${scope}
        ORDER BY created_at DESC LIMIT 50`,
      params
    );
    for (const row of result.rows) {
      const acts = canAct(viewer, {
        kind: 'suggestion',
        open: true,
        action: row.action ?? {},
        junctionIds: row.junction_ids ?? [],
      });
      if (acts) return { id: String(row.id), title: String(row.title) };
    }
    return null;
  },

  async decideSuggestion(
    id: string,
    status: string,
    decidedBy: number | null,
    reason: string | null
  ): Promise<SuggestionRow | null> {
    const result = await pool.query(
      `UPDATE suggestion SET status = $2, decided_by = $3, decided_at = NOW(), reason = $4
        WHERE id = $1 RETURNING ${SUGGESTION_COLUMNS}`,
      [id, status, decidedBy, reason]
    );
    return result.rows[0] ? toSuggestion(result.rows[0]) : null;
  },

  /**
   * Hides a suggestion for an hour. The hour is an expiry rather than a job:
   * once it has passed the suggestion reads as waiting again, so nothing has
   * to run on a timer for the inbox to be correct.
   */
  async snoozeSuggestion(
    id: string,
    decidedBy: number,
    minutes = 60
  ): Promise<SuggestionRow | null> {
    const result = await pool.query(
      `UPDATE suggestion
          SET status = 'snoozed', decided_by = $2, decided_at = NOW(),
              expires_at = NOW() + ($3 || ' minutes')::interval
        WHERE id = $1 RETURNING ${SUGGESTION_COLUMNS}`,
      [id, decidedBy, minutes]
    );
    return result.rows[0] ? toSuggestion(result.rows[0]) : null;
  },

  /**
   * Writes a briefing. With no recipient it is the network briefing, which
   * administrators read; with one it is that account's own.
   */
  async createBriefing(
    windowFrom: Date,
    windowTo: Date,
    body: string,
    recipientId: number | null = null
  ): Promise<BriefingRow> {
    const result = await pool.query(
      `INSERT INTO briefing (window_from, window_to, body, recipient_id) VALUES ($1,$2,$3,$4)
       RETURNING id, window_from, window_to, body, created_at`,
      [windowFrom, windowTo, body, recipientId]
    );
    const row = result.rows[0];
    return {
      id: String(row.id),
      recipient_id: row.recipient_id === null ? null : num(row.recipient_id),
      window_from: (row.window_from as Date).toISOString(),
      window_to: (row.window_to as Date).toISOString(),
      body: String(row.body),
      created_at: (row.created_at as Date).toISOString(),
    };
  },

  async listBriefings(limit: number): Promise<BriefingRow[]> {
    const result = await pool.query(
      `SELECT id, window_from, window_to, body, created_at, recipient_id
         FROM briefing ORDER BY created_at DESC LIMIT $1`,
      [limit]
    );
    return result.rows.map((row) => ({
      id: String(row.id),
      recipient_id: row.recipient_id === null ? null : num(row.recipient_id),
      window_from: (row.window_from as Date).toISOString(),
      window_to: (row.window_to as Date).toISOString(),
      body: String(row.body),
      created_at: (row.created_at as Date).toISOString(),
    }));
  },

  async getBriefing(id: string): Promise<BriefingRow | null> {
    const result = await pool.query(
      'SELECT id, window_from, window_to, body, created_at, recipient_id FROM briefing WHERE id = $1',
      [id]
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: String(row.id),
      window_from: (row.window_from as Date).toISOString(),
      window_to: (row.window_to as Date).toISOString(),
      body: String(row.body),
      created_at: (row.created_at as Date).toISOString(),
      recipient_id: row.recipient_id === null ? null : num(row.recipient_id),
    };
  },

  async markRead(userId: number, kind: ItemKind, itemId: string): Promise<void> {
    await pool.query(
      `INSERT INTO inbox_read (user_id, item_kind, item_id) VALUES ($1,$2,$3)
       ON CONFLICT (user_id, item_kind, item_id) DO NOTHING`,
      [userId, kind, itemId]
    );
  },

  /** Which items this account has already read, as `kind:id` strings. */
  async readSet(userId: number): Promise<Set<string>> {
    const result = await pool.query<{ item_kind: string; item_id: string }>(
      'SELECT item_kind, item_id FROM inbox_read WHERE user_id = $1',
      [userId]
    );
    return new Set(result.rows.map((row) => `${row.item_kind}:${row.item_id}`));
  },
};
