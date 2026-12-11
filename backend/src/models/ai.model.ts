import pool from '../config/db';
import type { ModelMeta } from '../lib/ai/agentConfig';
import {
  DEFAULT_CAPABILITIES,
  DEFAULT_LIMITS,
  DEFAULT_POLICY,
  DEFAULT_PRIVACY,
  boundsFromLimits,
  type Action,
  type ActionPolicy,
  type Autonomy,
  type Capability,
  type ConfigPatch,
  type Limits,
  type Provider,
} from '../lib/ai/agentConfig';
import {
  decryptSecret,
  encryptSecret,
  keyHint,
  secretConfigured,
  SecretError,
} from '../lib/ai/secret';

/**
 * The agent's configuration and its decision trail.
 *
 * Security: the API key is stored AES-256-GCM encrypted and is never part of
 * any response shape — only `hasKey` and the last four characters leave the
 * server. Every value is a bound parameter.
 */

export interface AgentConfig {
  autonomy: Autonomy;
  actionPolicy: ActionPolicy;
  capabilities: Record<Capability, boolean>;
  limits: Limits;
  junctionScope: string[];
  privacy: { hist: boolean; alerts: boolean; names: boolean };
  warnPct: number;
  maxTokens: number;
  fallbackModel: string | null;
  provider: Provider;
  baseUrl: string;
  model: string;
  reviewIntervalS: number;
  dailyCapUsd: number;
  /** Whether the last connection test found the model able to call tools. */
  toolsSupported: boolean;
  /** What an operator entered for models the provider does not describe. */
  modelMeta: Record<string, ModelMeta>;
  updatedAt: string;
}

/** The same row plus the decrypted key. Only the reviewer and the chat may read it. */
export interface AgentConfigWithKey extends AgentConfig {
  apiKey: string | null;
}

export interface AiDecision {
  id: string;
  junction_id: string;
  decided_at: string;
  input_state: unknown;
  proposed: unknown;
  applied: unknown;
  accepted: boolean;
  reject_reason: string | null;
  reasoning: string | null;
  prompt_tokens: number | null;
  output_tokens: number | null;
  cost_usd: string;
  latency_ms: number | null;
}

export interface Spend {
  spent_usd: string;
  reviews: number;
}

export interface AppliedRow {
  id: string;
  junction_id: string;
  param: string;
  before: unknown;
  after: unknown;
  target: unknown;
  decision_id: string | null;
  applied_at: string;
}

const COLUMNS = `autonomy, action_policy, capabilities, limits, junction_scope, privacy,
                 warn_pct, max_tokens, fallback_model, provider, base_url, model,
                 review_interval_s, daily_cap_usd, tools_supported, model_meta, updated_at`;

interface ConfigRow {
  autonomy: Autonomy;
  action_policy: ActionPolicy;
  capabilities: Record<Capability, boolean>;
  limits: Limits;
  junction_scope: string[];
  privacy: { hist: boolean; alerts: boolean; names: boolean };
  warn_pct: number;
  max_tokens: number;
  fallback_model: string | null;
  provider: Provider;
  base_url: string;
  model: string;
  review_interval_s: number;
  daily_cap_usd: string;
  tools_supported: boolean;
  model_meta: Record<string, ModelMeta> | null;
  updated_at: Date;
}

function toConfig(row: ConfigRow): AgentConfig {
  return {
    autonomy: row.autonomy,
    actionPolicy: { ...DEFAULT_POLICY, ...row.action_policy },
    capabilities: { ...DEFAULT_CAPABILITIES, ...row.capabilities },
    limits: { ...DEFAULT_LIMITS, ...row.limits },
    junctionScope: row.junction_scope ?? [],
    privacy: { ...DEFAULT_PRIVACY, ...row.privacy },
    warnPct: Number(row.warn_pct),
    maxTokens: Number(row.max_tokens),
    fallbackModel: row.fallback_model ?? null,
    provider: row.provider,
    baseUrl: row.base_url,
    model: row.model,
    reviewIntervalS: Number(row.review_interval_s),
    dailyCapUsd: Number(row.daily_cap_usd),
    toolsSupported: row.tools_supported !== false,
    modelMeta: row.model_meta ?? {},
    updatedAt: row.updated_at.toISOString(),
  };
}

export const AiModel = {
  /** The row without the key, for any response. */
  async getPublicConfig(): Promise<AgentConfig | null> {
    const result = await pool.query<ConfigRow>(`SELECT ${COLUMNS} FROM ai_config WHERE id = 1`);
    return result.rows[0] ? toConfig(result.rows[0]) : null;
  },

  /**
   * The row with the decrypted key. A key that cannot be decrypted — because
   * `AI_KEY_SECRET` changed or is missing — reads as no key rather than
   * throwing, so the rest of the system keeps working without a model.
   */
  async getConfig(): Promise<AgentConfigWithKey | null> {
    const result = await pool.query<ConfigRow & { api_key_enc: string | null }>(
      `SELECT ${COLUMNS}, api_key_enc FROM ai_config WHERE id = 1`
    );
    const row = result.rows[0];
    if (!row) return null;

    let apiKey: string | null = null;
    if (row.api_key_enc) {
      try {
        apiKey = decryptSecret(row.api_key_enc);
      } catch (err) {
        if (!(err instanceof SecretError)) throw err;
      }
    }
    return { ...toConfig(row), apiKey };
  },

  /** Only whether a key is set, and its last four characters. */
  async keyStatus(): Promise<{
    hasKey: boolean;
    keyHint: string | null;
    secretConfigured: boolean;
  }> {
    const config = await this.getConfig();
    return {
      hasKey: Boolean(config?.apiKey),
      keyHint: config?.apiKey ? keyHint(config.apiKey) : null,
      secretConfigured: secretConfigured(),
    };
  },

  /**
   * Moves a pre-V019 plaintext key into the encrypted column. Idempotent: once
   * the legacy column is empty there is nothing to do.
   */
  async migrateLegacyKey(): Promise<boolean> {
    const legacy = await pool.query<{ api_key_legacy: string | null; api_key_enc: string | null }>(
      'SELECT api_key_legacy, api_key_enc FROM ai_config WHERE id = 1'
    );
    const row = legacy.rows[0];
    if (!row?.api_key_legacy) return false;
    if (!secretConfigured()) {
      // Leave the plain value alone rather than destroy a key that cannot be
      // encrypted yet; the next start retries.
      return false;
    }
    await pool.query(
      `UPDATE ai_config
          SET api_key_enc = COALESCE(api_key_enc, $1), api_key_legacy = NULL
        WHERE id = 1`,
      [encryptSecret(row.api_key_legacy)]
    );
    return true;
  },

  async updateConfig(patch: ConfigPatch): Promise<AgentConfig | null> {
    const sets: string[] = [];
    const values: unknown[] = [];
    const put = (column: string, value: unknown, cast = '') => {
      sets.push(`${column} = $${values.push(value)}${cast}`);
    };

    if (patch.autonomy !== undefined) put('autonomy', patch.autonomy);
    if (patch.actionPolicy !== undefined)
      put('action_policy', JSON.stringify(patch.actionPolicy), '::jsonb');
    if (patch.capabilities !== undefined) {
      // A patch that leaves a capability out keeps whatever it was set to.
      const current = await this.getPublicConfig();
      put(
        'capabilities',
        JSON.stringify({ ...current?.capabilities, ...patch.capabilities }),
        '::jsonb'
      );
    }
    if (patch.limits !== undefined) put('limits', JSON.stringify(patch.limits), '::jsonb');
    if (patch.junctionScope !== undefined) put('junction_scope', patch.junctionScope);
    if (patch.modelMeta !== undefined)
      put('model_meta', JSON.stringify(patch.modelMeta), '::jsonb');
    if (patch.privacy !== undefined) put('privacy', JSON.stringify(patch.privacy), '::jsonb');
    if (patch.warnPct !== undefined) put('warn_pct', patch.warnPct);
    if (patch.maxTokens !== undefined) put('max_tokens', patch.maxTokens);
    if (patch.fallbackModel !== undefined) put('fallback_model', patch.fallbackModel);
    if (patch.provider !== undefined) put('provider', patch.provider);
    if (patch.baseUrl !== undefined) put('base_url', patch.baseUrl);
    if (patch.model !== undefined) put('model', patch.model);
    if (patch.reviewIntervalS !== undefined) put('review_interval_s', patch.reviewIntervalS);
    if (patch.dailyCapUsd !== undefined) put('daily_cap_usd', patch.dailyCapUsd);
    if (patch.apiKey !== undefined) {
      if (patch.apiKey === null) put('api_key_enc', null);
      else put('api_key_enc', encryptSecret(patch.apiKey));
      // A new key supersedes whatever the old column still held.
      sets.push('api_key_legacy = NULL');
    }

    if (sets.length === 0) return this.getPublicConfig();
    sets.push('updated_at = NOW()');

    const result = await pool.query<ConfigRow>(
      `UPDATE ai_config SET ${sets.join(', ')} WHERE id = 1 RETURNING ${COLUMNS}`,
      values
    );
    return result.rows[0] ? toConfig(result.rows[0]) : null;
  },

  /**
   * Remembers what the last connection test found about tool calling. It is a
   * probe result rather than a setting, so it does not touch `updated_at`.
   */
  async setToolSupport(supported: boolean): Promise<void> {
    await pool.query('UPDATE ai_config SET tools_supported = $1 WHERE id = 1', [supported]);
  },

  async spendToday(): Promise<Spend> {
    const result = await pool.query<Spend>('SELECT spent_usd, reviews FROM ai_spend_today');
    return result.rows[0] ?? { spent_usd: '0', reviews: 0 };
  },

  /** Today's spend split by where each decision's cost came from. */
  async spendBySource(): Promise<Record<string, number>> {
    const result = await pool.query<{ cost_source: string | null; total: string }>(
      `SELECT cost_source, COALESCE(SUM(cost_usd), 0)::numeric(10,6)::text AS total
         FROM ai_decision
        WHERE decided_at >= date_trunc('day', NOW())
        GROUP BY cost_source`
    );
    const bySource: Record<string, number> = {};
    for (const row of result.rows) bySource[row.cost_source ?? 'unknown'] = Number(row.total);
    return bySource;
  },

  async recordDecision(entry: {
    /** Null for a decision about the network rather than one junction. */
    junctionId: string | null;
    inputState: unknown;
    proposed: unknown;
    applied: unknown;
    accepted: boolean;
    rejectReason?: string | null;
    reasoning?: string | null;
    promptTokens?: number | null;
    outputTokens?: number | null;
    costUsd: number;
    /** True when the cost was worked out rather than reported by the provider. */
    costEstimated?: boolean;
    /** Where the cost came from: the provider, a list price, the catalogue, or a guess. */
    costSource?: 'provider' | 'list_price' | 'catalogue' | 'estimate';
    latencyMs?: number | null;
    source?: 'review' | 'assistant' | 'briefing' | 'suggestion' | 'test';
    suggestionId?: string | null;
  }): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO ai_decision
         (junction_id, input_state, proposed, applied, accepted, reject_reason,
          reasoning, prompt_tokens, output_tokens, cost_usd, cost_estimated, cost_source,
          latency_ms, source, suggestion_id)
       VALUES ($1,$2::jsonb,$3::jsonb,$4::jsonb,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING id`,
      [
        entry.junctionId,
        JSON.stringify(entry.inputState),
        entry.proposed === undefined ? null : JSON.stringify(entry.proposed),
        entry.applied === undefined ? null : JSON.stringify(entry.applied),
        entry.accepted,
        entry.rejectReason ?? null,
        entry.reasoning ?? null,
        entry.promptTokens ?? null,
        entry.outputTokens ?? null,
        entry.costUsd,
        entry.costEstimated ?? false,
        entry.costSource ?? null,
        entry.latencyMs ?? null,
        entry.source ?? 'review',
        entry.suggestionId ?? null,
      ]
    );
    return result.rows[0].id;
  },

  /** Fills in what a decision actually applied, once the executor has run. */
  async setDecisionApplied(decisionId: string, applied: unknown): Promise<void> {
    await pool.query('UPDATE ai_decision SET applied = $2::jsonb WHERE id = $1', [
      decisionId,
      JSON.stringify(applied),
    ]);
  },

  /** Records one parameter the AI layer changed, so it can be put back. */
  async recordApplied(entry: {
    junctionId: string;
    param: string;
    before: unknown;
    after: unknown;
    target?: unknown;
    decisionId?: string | null;
    suggestionId?: string | null;
  }): Promise<void> {
    await pool.query(
      `INSERT INTO ai_applied (junction_id, param, before, after, target, decision_id, suggestion_id)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6, $7)`,
      [
        entry.junctionId,
        entry.param,
        entry.before === undefined ? null : JSON.stringify(entry.before),
        JSON.stringify(entry.after),
        entry.target === undefined ? null : JSON.stringify(entry.target),
        entry.decisionId ?? null,
        entry.suggestionId ?? null,
      ]
    );
  },

  /** What one suggestion applied and has not yet had undone. */
  async appliedForSuggestion(suggestionId: string): Promise<AppliedRow[]> {
    const result = await pool.query<AppliedRow>(
      `SELECT id, junction_id, param, before, after, target, decision_id, applied_at
         FROM ai_applied
        WHERE suggestion_id = $1 AND undone_at IS NULL
        ORDER BY applied_at DESC, id DESC`,
      [suggestionId]
    );
    return result.rows;
  },

  /** What one decision applied and has not yet had undone. */
  async appliedForDecision(decisionId: string): Promise<AppliedRow[]> {
    const result = await pool.query<AppliedRow>(
      `SELECT id, junction_id, param, before, after, target, decision_id, applied_at
         FROM ai_applied
        WHERE decision_id = $1 AND undone_at IS NULL
        ORDER BY applied_at DESC, id DESC`,
      [decisionId]
    );
    return result.rows;
  },

  /** Everything the AI has applied and not yet had undone. */
  async openApplied(): Promise<AppliedRow[]> {
    const result = await pool.query<AppliedRow>(
      `SELECT id, junction_id, param, before, after, target, decision_id, applied_at
         FROM ai_applied WHERE undone_at IS NULL
        ORDER BY applied_at DESC, id DESC`
    );
    return result.rows;
  },

  async markUndone(ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const result = await pool.query(
      'UPDATE ai_applied SET undone_at = NOW() WHERE id = ANY($1::bigint[]) AND undone_at IS NULL',
      [ids]
    );
    return result.rowCount ?? 0;
  },

  /** The most recent AI change to a junction, for the cooldown check. */
  async lastAppliedAt(junctionId: string): Promise<Date | null> {
    const result = await pool.query<{ at: Date }>(
      'SELECT MAX(applied_at) AS at FROM ai_applied WHERE junction_id = $1',
      [junctionId]
    );
    return result.rows[0]?.at ?? null;
  },

  async decisionsFor(junctionId: string, limit: number): Promise<AiDecision[]> {
    const result = await pool.query<AiDecision>(
      `SELECT id, junction_id, decided_at, input_state, proposed, applied, accepted,
              reject_reason, reasoning, prompt_tokens, output_tokens, cost_usd, latency_ms
         FROM ai_decision WHERE junction_id = $1
        ORDER BY decided_at DESC LIMIT $2`,
      [junctionId, limit]
    );
    return result.rows;
  },

  async recentDecisions(limit: number): Promise<AiDecision[]> {
    const result = await pool.query<AiDecision>(
      `SELECT id, junction_id, decided_at, input_state, proposed, applied, accepted,
              reject_reason, reasoning, prompt_tokens, output_tokens, cost_usd, latency_ms
         FROM ai_decision ORDER BY decided_at DESC LIMIT $1`,
      [limit]
    );
    return result.rows;
  },

  /**
   * Median windowed wait per hour at AI-mode junctions against adaptive
   * junctions with similar demand. Demand is approximated by vehicles served
   * per snapshot, which is what the stage-0 columns make available.
   */
  async performance(opts: { from: Date; to: Date; tolerance?: number }): Promise<{
    hours: string[];
    ai: Array<number | null>;
    adaptive: Array<number | null>;
    aiJunctions: string[];
    adaptiveJunctions: string[];
  }> {
    const tolerance = opts.tolerance ?? 0.3;

    const demand = await pool.query<{ junction_id: string; mode: string; per_sample: string }>(
      `SELECT junction_id,
              (ARRAY_AGG(mode ORDER BY recorded_at DESC))[1] AS mode,
              COALESCE(SUM(served_delta), 0)::float / GREATEST(COUNT(*), 1) AS per_sample
         FROM metrics_snapshots
        WHERE recorded_at >= $1 AND recorded_at <= $2 AND served_delta IS NOT NULL
        GROUP BY junction_id`,
      [opts.from, opts.to]
    );

    const aiJunctions = demand.rows.filter((r) => r.mode === 'ai').map((r) => r.junction_id);
    const aiDemand = demand.rows
      .filter((r) => r.mode === 'ai')
      .map((r) => Number(r.per_sample))
      .sort((a, b) => a - b);
    const median = aiDemand.length > 0 ? aiDemand[Math.floor(aiDemand.length / 2)] : 0;

    const adaptiveJunctions =
      aiDemand.length === 0
        ? []
        : demand.rows
            .filter(
              (r) =>
                r.mode === 'actuated' &&
                Math.abs(Number(r.per_sample) - median) <= Math.max(median * tolerance, 0.05)
            )
            .map((r) => r.junction_id);

    const empty = { hours: [] as string[], ai: [], adaptive: [], aiJunctions, adaptiveJunctions };
    if (aiJunctions.length === 0 || adaptiveJunctions.length === 0) return empty;

    const series = await pool.query<{ hour: Date; group: string; median_wait: string }>(
      `SELECT date_trunc('hour', recorded_at) AS hour,
              CASE WHEN junction_id = ANY($3::text[]) THEN 'ai' ELSE 'adaptive' END AS "group",
              percentile_cont(0.5) WITHIN GROUP (ORDER BY wait_interval) AS median_wait
         FROM metrics_snapshots
        WHERE recorded_at >= $1 AND recorded_at <= $2
          AND wait_interval IS NOT NULL
          AND junction_id = ANY($4::text[])
        GROUP BY 1, 2
        ORDER BY 1`,
      [opts.from, opts.to, aiJunctions, [...aiJunctions, ...adaptiveJunctions]]
    );

    const hours = [...new Set(series.rows.map((r) => r.hour.toISOString()))].sort();
    const at = (hour: string, group: string) => {
      const row = series.rows.find((r) => r.hour.toISOString() === hour && r.group === group);
      return row ? Number(row.median_wait) : null;
    };
    return {
      hours,
      ai: hours.map((h) => at(h, 'ai')),
      adaptive: hours.map((h) => at(h, 'adaptive')),
      aiJunctions,
      adaptiveJunctions,
    };
  },

  /** Configuration changes, from the audit log. */
  async configHistory(limit: number): Promise<
    Array<{
      id: string;
      at: string;
      actor: string | null;
      role: string | null;
      action: string;
      before: unknown;
      after: unknown;
    }>
  > {
    const result = await pool.query(
      `SELECT a.id, a.created_at, u.username AS actor, a.actor_role, a.action, a.before, a.after
         FROM audit_log a
         LEFT JOIN users u ON u.id = a.actor_id
        WHERE a.action LIKE 'ai.%'
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT $1`,
      [limit]
    );
    return result.rows.map((row) => ({
      id: String(row.id),
      at: (row.created_at as Date).toISOString(),
      actor: row.actor ?? null,
      role: row.actor_role ?? null,
      action: String(row.action),
      before: row.before,
      after: row.after,
    }));
  },
};

export type { Action };
export { boundsFromLimits };
