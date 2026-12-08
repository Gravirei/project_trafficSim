import pool from '../config/db';

export interface AiConfig {
  enabled: boolean;
  base_url: string;
  model: string;
  review_interval_s: number;
  daily_cap_usd: number;
  /** Present only on the row, never on any response shape. */
  api_key: string | null;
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

const PUBLIC_COLUMNS = 'enabled, base_url, model, review_interval_s, daily_cap_usd';

export const AiModel = {
  /** Reads the full row including the key. Only the reviewer may call this. */
  async getConfig(): Promise<AiConfig | null> {
    const result = await pool.query<AiConfig>(
      `SELECT ${PUBLIC_COLUMNS}, api_key FROM ai_config WHERE id = 1`
    );
    return result.rows[0] ?? null;
  },

  /** The same row without the key, for any response. */
  async getPublicConfig(): Promise<Omit<AiConfig, 'api_key'> | null> {
    const result = await pool.query<Omit<AiConfig, 'api_key'>>(
      `SELECT ${PUBLIC_COLUMNS} FROM ai_config WHERE id = 1`
    );
    return result.rows[0] ?? null;
  },

  async updateConfig(patch: {
    enabled?: boolean;
    baseUrl?: string;
    model?: string;
    apiKey?: string | null;
    reviewIntervalS?: number;
    dailyCapUsd?: number;
  }): Promise<Omit<AiConfig, 'api_key'> | null> {
    const result = await pool.query<Omit<AiConfig, 'api_key'>>(
      `UPDATE ai_config
          SET enabled = COALESCE($1, enabled),
              base_url = COALESCE($2, base_url),
              model = COALESCE($3, model),
              api_key = CASE WHEN $4::boolean THEN $5 ELSE api_key END,
              review_interval_s = COALESCE($6, review_interval_s),
              daily_cap_usd = COALESCE($7, daily_cap_usd),
              updated_at = NOW()
        WHERE id = 1
        RETURNING ${PUBLIC_COLUMNS}`,
      [
        patch.enabled ?? null,
        patch.baseUrl ?? null,
        patch.model ?? null,
        patch.apiKey !== undefined,
        patch.apiKey ?? null,
        patch.reviewIntervalS ?? null,
        patch.dailyCapUsd ?? null,
      ]
    );
    return result.rows[0] ?? null;
  },

  async spendToday(): Promise<Spend> {
    const result = await pool.query<Spend>('SELECT spent_usd, reviews FROM ai_spend_today');
    return result.rows[0] ?? { spent_usd: '0', reviews: 0 };
  },

  async recordDecision(entry: {
    junctionId: string;
    inputState: unknown;
    proposed: unknown;
    applied: unknown;
    accepted: boolean;
    rejectReason?: string | null;
    reasoning?: string | null;
    promptTokens?: number | null;
    outputTokens?: number | null;
    costUsd: number;
    latencyMs?: number | null;
  }): Promise<void> {
    await pool.query(
      `INSERT INTO ai_decision
         (junction_id, input_state, proposed, applied, accepted, reject_reason,
          reasoning, prompt_tokens, output_tokens, cost_usd, latency_ms)
       VALUES ($1,$2::jsonb,$3::jsonb,$4::jsonb,$5,$6,$7,$8,$9,$10,$11)`,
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
        entry.latencyMs ?? null,
      ]
    );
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
};
