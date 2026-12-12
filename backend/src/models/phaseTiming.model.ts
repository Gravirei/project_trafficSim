import pool from '../config/db';

export interface PhaseTiming {
  junction_id: string;
  phase_idx: number;
  green: number;
  min_green: number;
  max_green: number;
  /** The range the AI tunes inside, or null when it has never been given one. */
  ai_min_green: number | null;
  ai_max_green: number | null;
  ai_set_at: Date | null;
  updated_at: Date;
}

export type PhaseTimingPatch = Partial<
  Pick<PhaseTiming, 'green' | 'min_green' | 'max_green' | 'ai_min_green' | 'ai_max_green'>
>;

const SELECT =
  'junction_id, phase_idx, green, min_green, max_green, ai_min_green, ai_max_green, ai_set_at, updated_at';

/**
 * Every timing column is NUMERIC, and `pg` returns NUMERIC as a string. The
 * controller adds and compares these values, so a string here turns `14 + 3`
 * into concatenation and silently rewrites the plan. Coerce at the boundary.
 */
function toTiming(row: Record<string, unknown>): PhaseTiming {
  const number = (value: unknown): number => Number(value);
  const optional = (value: unknown): number | null => (value === null ? null : Number(value));
  return {
    junction_id: String(row.junction_id),
    phase_idx: Number(row.phase_idx),
    green: number(row.green),
    min_green: number(row.min_green),
    max_green: number(row.max_green),
    ai_min_green: optional(row.ai_min_green),
    ai_max_green: optional(row.ai_max_green),
    ai_set_at: (row.ai_set_at as Date | null) ?? null,
    updated_at: row.updated_at as Date,
  };
}

export const PhaseTimingModel = {
  /** One junction's plan, in phase order. */
  async list(junctionId: string): Promise<PhaseTiming[]> {
    const result = await pool.query<Record<string, unknown>>(
      `SELECT ${SELECT} FROM phase_timing WHERE junction_id = $1 ORDER BY phase_idx`,
      [junctionId]
    );
    return result.rows.map(toTiming);
  },

  /** Every junction's plan, for the simulator's start-up. */
  async listAll(): Promise<PhaseTiming[]> {
    const result = await pool.query<Record<string, unknown>>(
      `SELECT ${SELECT} FROM phase_timing ORDER BY junction_id, phase_idx`
    );
    return result.rows.map(toTiming);
  },

  /**
   * Writes the fields named for one phase, leaving the rest of the row alone.
   * A missing row is an error rather than a default: the migration seeds every
   * phase of every junction, and a plan with a hole in it is a bug.
   */
  async update(
    junctionId: string,
    phaseIdx: number,
    patch: PhaseTimingPatch
  ): Promise<PhaseTiming> {
    const fields: string[] = [];
    const values: unknown[] = [junctionId, phaseIdx];
    for (const key of [
      'green',
      'min_green',
      'max_green',
      'ai_min_green',
      'ai_max_green',
    ] as const) {
      if (patch[key] === undefined) continue;
      fields.push(`${key} = $${values.push(patch[key])}`);
    }
    fields.push('updated_at = NOW()');

    const result = await pool.query<Record<string, unknown>>(
      `UPDATE phase_timing SET ${fields.join(', ')}
        WHERE junction_id = $1 AND phase_idx = $2
        RETURNING ${SELECT}`,
      values
    );
    if (!result.rows[0]) {
      throw new Error(`phase_timing has no row for junction ${junctionId}, phase ${phaseIdx + 1}`);
    }
    return toTiming(result.rows[0]);
  },

  /**
   * Sets the green of every phase of one kind.
   *
   * A legacy `thru` or `left` patch means "every phase of that kind", so this
   * is what expands it; nothing reads the two per-kind columns any more.
   */
  async setGreenForKind(
    junctionId: string,
    phaseKinds: readonly string[],
    kind: 'thru' | 'left',
    green: number
  ): Promise<PhaseTiming[]> {
    const rows = await this.list(junctionId);
    for (const row of rows) {
      if (phaseKinds[row.phase_idx] !== kind) continue;
      await this.update(junctionId, row.phase_idx, { green });
    }
    return this.list(junctionId);
  },
};

/** The same query shape a pool client and the pool itself both offer. */
type Query = (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;

/**
 * Re-seeds one junction's plan after its phases were rebuilt.
 *
 * A phase that keeps its index and its kind keeps its green and its range;
 * one that does not starts at the default for its new kind. What changed comes
 * back so the caller can write it to the audit log — a timing is never
 * silently lost.
 */
export async function reseedForPhases(
  query: Query,
  junctionId: string,
  before: readonly string[],
  after: readonly string[]
): Promise<Array<{ phase: number; from: string; to: string }>> {
  const stored = await query(
    'SELECT phase_idx, green, min_green, max_green FROM phase_timing WHERE junction_id = $1 ORDER BY phase_idx',
    [junctionId]
  );
  const kept = new Map(
    (
      stored.rows as Array<{
        phase_idx: number;
        green: string;
        min_green: string;
        max_green: string;
      }>
    ).map((row) => [row.phase_idx, row])
  );

  await query('DELETE FROM phase_timing WHERE junction_id = $1', [junctionId]);

  const changes: Array<{ phase: number; from: string; to: string }> = [];
  for (const [index, kind] of after.entries()) {
    const old = kept.get(index);
    const same = old !== undefined && before[index] === kind;
    const green = same ? Number(old.green) : kind === 'left' ? 7 : 14;
    const minGreen = same ? Number(old.min_green) : 5;
    const maxGreen = same ? Number(old.max_green) : 60;
    await query(
      `INSERT INTO phase_timing (junction_id, phase_idx, green, min_green, max_green)
       VALUES ($1, $2, $3, $4, $5)`,
      [junctionId, index, green, minGreen, maxGreen]
    );
    if (!same) {
      changes.push({
        phase: index + 1,
        from: old ? `${before[index]} ${old.green} s` : 'nothing',
        to: `${kind} ${green} s`,
      });
    }
  }

  // A phase the rebuild dropped takes its timing with it, so it is reported too.
  for (const [index, old] of kept) {
    if (index < after.length) continue;
    changes.push({
      phase: index + 1,
      from: `${before[index]} ${old.green} s`,
      to: 'nothing',
    });
  }
  return changes.sort((a, b) => a.phase - b.phase);
}
