import pool from '../config/db';

/**
 * The Agent inbox: incidents, suggestions, briefings and their read state.
 *
 * Security: every value is a bound parameter. `junction_ids` is a text array
 * the analysers fill from junction ids the database already holds, and the
 * routes scope every read to the junctions the caller may see.
 */

export type ItemKind = 'suggestion' | 'incident' | 'alert' | 'decision' | 'briefing';

export interface IncidentRow {
  id: string;
  key: string;
  kind: string;
  title: string;
  severity: string;
  rules: string[];
  junction_ids: string[];
  analysis: string;
  confidence: number;
  steps: unknown;
  status: string;
  opened_at: string;
  resolved_at: string | null;
}

export interface SuggestionRow {
  id: string;
  key: string;
  kind: string;
  junction_ids: string[];
  title: string;
  why: string[];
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

function toIncident(row: Record<string, unknown>): IncidentRow {
  return {
    id: String(row.id),
    key: String(row.key),
    kind: String(row.kind),
    title: String(row.title),
    severity: String(row.severity),
    rules: (row.rules as string[]) ?? [],
    junction_ids: (row.junction_ids as string[]) ?? [],
    analysis: String(row.analysis ?? ''),
    confidence: num(row.confidence),
    steps: row.steps ?? [],
    status: String(row.status),
    opened_at: (row.opened_at as Date).toISOString(),
    resolved_at: row.resolved_at ? (row.resolved_at as Date).toISOString() : null,
  };
}

function toSuggestion(row: Record<string, unknown>): SuggestionRow {
  return {
    id: String(row.id),
    key: String(row.key),
    kind: String(row.kind),
    junction_ids: (row.junction_ids as string[]) ?? [],
    title: String(row.title),
    why: (row.why as string[]) ?? [],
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
  'id, key, kind, title, severity, rules, junction_ids, analysis, confidence, steps, status, opened_at, resolved_at';
const SUGGESTION_COLUMNS =
  'id, key, kind, junction_ids, title, why, action, test, test_reason, safety, confidence, risk, status, decided_by, decided_at, reason, source, created_at, expires_at';

export const InboxModel = {
  /**
   * Creates or updates the open incident with this key. A re-run must not add
   * a second copy of the same finding.
   */
  async upsertIncident(entry: {
    key: string;
    kind: string;
    title: string;
    severity: string;
    rules: string[];
    junctionIds: string[];
    analysis: string;
    confidence: number;
    steps?: unknown;
  }): Promise<IncidentRow> {
    const result = await pool.query(
      `INSERT INTO incident (key, kind, title, severity, rules, junction_ids, analysis, confidence, steps)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
       ON CONFLICT (key) WHERE status = 'open' DO UPDATE SET
         title = EXCLUDED.title, severity = EXCLUDED.severity, rules = EXCLUDED.rules,
         junction_ids = EXCLUDED.junction_ids, analysis = EXCLUDED.analysis,
         confidence = EXCLUDED.confidence, steps = EXCLUDED.steps
       RETURNING ${INCIDENT_COLUMNS}`,
      [
        entry.key,
        entry.kind,
        entry.title,
        entry.severity,
        entry.rules,
        entry.junctionIds,
        entry.analysis,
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

  async closeIncident(id: string): Promise<IncidentRow | null> {
    const result = await pool.query(
      `UPDATE incident SET status = 'closed', resolved_at = NOW()
        WHERE id = $1 AND status <> 'closed'
        RETURNING ${INCIDENT_COLUMNS}`,
      [id]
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
    why: string[];
    action: Record<string, unknown>;
    test?: unknown;
    testReason?: string | null;
    safety: { ok: boolean; text: string };
    confidence: number;
    risk: string;
    source: string;
    expiresAt?: Date | null;
  }): Promise<SuggestionRow> {
    const result = await pool.query(
      `INSERT INTO suggestion
         (key, kind, junction_ids, title, why, action, test, test_reason, safety,
          confidence, risk, source, expires_at)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9::jsonb,$10,$11,$12,$13)
       ON CONFLICT (key) WHERE status IN ('pending','snoozed') DO UPDATE SET
         title = EXCLUDED.title, why = EXCLUDED.why, action = EXCLUDED.action,
         test = EXCLUDED.test, test_reason = EXCLUDED.test_reason,
         safety = EXCLUDED.safety, confidence = EXCLUDED.confidence, risk = EXCLUDED.risk,
         expires_at = EXCLUDED.expires_at
       RETURNING ${SUGGESTION_COLUMNS}`,
      [
        entry.key,
        entry.kind,
        entry.junctionIds,
        entry.title,
        JSON.stringify(entry.why),
        JSON.stringify(entry.action),
        entry.test === undefined ? null : JSON.stringify(entry.test),
        entry.testReason ?? null,
        JSON.stringify(entry.safety),
        entry.confidence,
        entry.risk,
        entry.source,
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
  async newestPending(junctionIds: string[] | null): Promise<{ id: string; title: string } | null> {
    const params: unknown[] = [];
    const scope =
      junctionIds === null ? '' : `AND junction_ids && $${params.push(junctionIds)}::text[]`;
    const result = await pool.query<{ id: string; title: string }>(
      `SELECT id, title FROM suggestion WHERE status = 'pending' ${scope}
        ORDER BY created_at DESC LIMIT 1`,
      params
    );
    const row = result.rows[0];
    return row ? { id: String(row.id), title: String(row.title) } : null;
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

  async createBriefing(windowFrom: Date, windowTo: Date, body: string): Promise<BriefingRow> {
    const result = await pool.query(
      `INSERT INTO briefing (window_from, window_to, body) VALUES ($1,$2,$3)
       RETURNING id, window_from, window_to, body, created_at`,
      [windowFrom, windowTo, body]
    );
    const row = result.rows[0];
    return {
      id: String(row.id),
      window_from: (row.window_from as Date).toISOString(),
      window_to: (row.window_to as Date).toISOString(),
      body: String(row.body),
      created_at: (row.created_at as Date).toISOString(),
    };
  },

  async listBriefings(limit: number): Promise<BriefingRow[]> {
    const result = await pool.query(
      'SELECT id, window_from, window_to, body, created_at FROM briefing ORDER BY created_at DESC LIMIT $1',
      [limit]
    );
    return result.rows.map((row) => ({
      id: String(row.id),
      window_from: (row.window_from as Date).toISOString(),
      window_to: (row.window_to as Date).toISOString(),
      body: String(row.body),
      created_at: (row.created_at as Date).toISOString(),
    }));
  },

  async getBriefing(id: string): Promise<BriefingRow | null> {
    const result = await pool.query(
      'SELECT id, window_from, window_to, body, created_at FROM briefing WHERE id = $1',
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
