import pool from '../config/db';

export interface Subsystem {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  created_at: Date;
}

export interface SubsystemSummary extends Subsystem {
  junction_ids: string[];
  maintainer_count: number;
}

const SUMMARY_QUERY = `
  SELECT s.*,
         COALESCE(
           (SELECT array_agg(js.junction_id ORDER BY js.junction_id)
              FROM junction_subsystem js WHERE js.subsystem_id = s.id),
           ARRAY[]::text[]
         ) AS junction_ids,
         (SELECT count(*) FROM maintainer_subsystem ms WHERE ms.subsystem_id = s.id)
           AS maintainer_count
    FROM subsystems s
`;

export const SubsystemModel = {
  async list(): Promise<SubsystemSummary[]> {
    const result = await pool.query(`${SUMMARY_QUERY} ORDER BY COALESCE(s.sort, 999), s.name`);
    return result.rows;
  },

  async findById(id: number): Promise<Subsystem | null> {
    const result = await pool.query('SELECT * FROM subsystems WHERE id = $1', [id]);
    return result.rows[0] ?? null;
  },

  async create(slug: string, name: string, description: string | null): Promise<Subsystem> {
    const result = await pool.query(
      'INSERT INTO subsystems (slug, name, description) VALUES ($1, $2, $3) RETURNING *',
      [slug, name, description]
    );
    return result.rows[0];
  },

  async update(id: number, name: string, description: string | null): Promise<Subsystem | null> {
    const result = await pool.query(
      'UPDATE subsystems SET name = $1, description = $2 WHERE id = $3 RETURNING *',
      [name, description, id]
    );
    return result.rows[0] ?? null;
  },

  /** Moves a junction into a subsystem, replacing any existing placement. */
  async assignJunction(junctionId: string, subsystemId: number): Promise<void> {
    await pool.query(
      `INSERT INTO junction_subsystem (junction_id, subsystem_id)
       VALUES ($1, $2)
       ON CONFLICT (junction_id) DO UPDATE SET subsystem_id = EXCLUDED.subsystem_id`,
      [junctionId, subsystemId]
    );
  },

  async subsystemIdForJunction(junctionId: string): Promise<number | null> {
    const result = await pool.query(
      'SELECT subsystem_id FROM junction_subsystem WHERE junction_id = $1',
      [junctionId]
    );
    return result.rows[0]?.subsystem_id ?? null;
  },
};
