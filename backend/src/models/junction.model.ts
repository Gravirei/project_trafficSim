import pool from '../config/db';

/**
 * JunctionDef — the per-site geometry + phase description.
 * Mirrors frontend/src/lib/sim/types.ts: JunctionDef.
 * The JSONB columns are stored verbatim; the runtime contract is
 * validated against the frontend shape in the audit engine (Phase 3).
 */
export interface JunctionPhase {
  name: string;
  short: string;
  dur: 'thru' | 'left';
  moves: [number, 'L' | 'T' | 'R' | '*'][];
}

export interface JunctionDef {
  id: string;
  code: string;
  name: string;
  shape: 'cross' | 'round' | 'y' | 't' | 'penta';
  legs: number;
  leg_angles: number[];
  leg_names: string[];
  leg_full: string[];
  map_pos: { lat: number; lng: number };
  geometry: Record<string, number | boolean>;
  phases: JunctionPhase[];
  move_w: Record<'L' | 'T' | 'R' | '*', number>;
  created_at: Date;
}

/** Raw row as returned by Postgres (JSONB columns come back as objects/arrays). */
interface JunctionDefRow {
  id: string;
  code: string;
  name: string;
  shape: JunctionDef['shape'];
  legs: number;
  leg_angles: number[];
  leg_names: string[];
  leg_full: string[];
  map_pos: { lat: number; lng: number };
  geometry: Record<string, number | boolean>;
  phases: JunctionPhase[];
  move_w: Record<'L' | 'T' | 'R' | '*', number>;
  created_at: Date;
}

/**
 * A street between two junctions, or a stub that leaves one junction and
 * reaches no other. Derived from OpenStreetMap by the junction seed.
 */
export interface JunctionLink {
  id: number;
  a_id: string;
  a_leg: number;
  b_id: string | null;
  b_leg: number | null;
  road: string | null;
  length_m: number | null;
  coords: [number, number][];
}

export const JunctionModel = {
  async getLinks(): Promise<JunctionLink[]> {
    const result = await pool.query<JunctionLink>('SELECT * FROM junction_link ORDER BY id');
    return result.rows;
  },

  async getAll(): Promise<JunctionDef[]> {
    const result = await pool.query<JunctionDefRow>('SELECT * FROM junction_def ORDER BY id');
    return result.rows;
  },

  async getById(id: string): Promise<JunctionDef | null> {
    const result = await pool.query<JunctionDefRow>('SELECT * FROM junction_def WHERE id = $1', [
      id,
    ]);
    return result.rows[0] || null;
  },

  /** The zone each junction belongs to, by junction id. */
  async zones(): Promise<Map<string, string>> {
    const result = await pool.query<{ junction_id: string; name: string }>(
      `SELECT js.junction_id, s.name
         FROM junction_subsystem js
         JOIN subsystems s ON s.id = js.subsystem_id`
    );
    return new Map(result.rows.map((row) => [row.junction_id, row.name]));
  },

  async upsert(def: Omit<JunctionDef, 'created_at'>): Promise<JunctionDef> {
    const result = await pool.query<JunctionDefRow>(
      `INSERT INTO junction_def
        (id, code, name, shape, legs, leg_angles, leg_names, leg_full, map_pos, geometry, phases, move_w)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (id) DO UPDATE SET
         code = EXCLUDED.code,
         name = EXCLUDED.name,
         shape = EXCLUDED.shape,
         legs = EXCLUDED.legs,
         leg_angles = EXCLUDED.leg_angles,
         leg_names = EXCLUDED.leg_names,
         leg_full = EXCLUDED.leg_full,
         map_pos = EXCLUDED.map_pos,
         geometry = EXCLUDED.geometry,
         phases = EXCLUDED.phases,
         move_w = EXCLUDED.move_w
       RETURNING *`,
      [
        def.id,
        def.code,
        def.name,
        def.shape,
        def.legs,
        def.leg_angles,
        def.leg_names,
        def.leg_full,
        def.map_pos,
        def.geometry,
        def.phases,
        def.move_w,
      ]
    );
    return result.rows[0];
  },

  async delete(id: string): Promise<boolean> {
    const result = await pool.query('DELETE FROM junction_def WHERE id = $1', [id]);
    return (result.rowCount ?? 0) > 0;
  },
};
