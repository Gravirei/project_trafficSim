import pool from '../../../config/db';
import { normaliseCode, ToolError, type JunctionRef, type ToolContext } from './types';

/**
 * Resolving the junction codes the model writes into the junctions they mean.
 *
 * A code is the only junction name the model is ever shown, so this is the one
 * place a name becomes a row — and the one place the caller's scope is applied
 * to it. A junction outside the caller's scope answers exactly as an unknown
 * one does, so the chat cannot be used to find out which junctions exist.
 */

export async function findJunctionByCode(code: string): Promise<JunctionRef | null> {
  const wanted = normaliseCode(code);
  if (!wanted) return null;
  const result = await pool.query<JunctionRef>(
    `SELECT id, code, name, legs FROM junction_def
      WHERE upper(regexp_replace(code, '[^A-Za-z0-9]', '', 'g')) = $1
      LIMIT 1`,
    [wanted]
  );
  return result.rows[0] ?? null;
}

/** The junction a code means, or a refusal the model can read and correct. */
export async function requireJunction(ctx: ToolContext, code: string): Promise<JunctionRef> {
  const junction = await findJunctionByCode(code);
  if (!junction || (ctx.junctionIds !== null && !ctx.junctionIds.includes(junction.id))) {
    throw new ToolError(`No junction "${code}" is available to you.`);
  }
  return junction;
}

/** Every junction the caller may see, as ids. Null means "all of them". */
export async function visibleJunctionIds(ctx: ToolContext): Promise<string[] | null> {
  if (ctx.junctionIds !== null) return ctx.junctionIds;
  const result = await pool.query<{ id: string }>('SELECT id FROM junction_def ORDER BY id');
  return result.rows.map((row) => row.id);
}
