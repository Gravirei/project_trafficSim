import pool from '../../config/db';
import {
  ACTIONS,
  SUGGESTION_KINDS,
  type Action,
  type ActionPolicy,
  type Autonomy,
} from './agentConfig';

/**
 * What a switch in AI control does to the suggestions already waiting.
 *
 * An action switched to Off is not only refused from now on: whatever it had
 * already put in front of a person leaves "Needs you", because nobody could
 * approve it any more.
 */

export interface PolicySnapshot {
  autonomy: Autonomy;
  actionPolicy: ActionPolicy;
}

/** The actions a configuration change has just switched off. */
export function actionsSwitchedOff(before: PolicySnapshot, after: PolicySnapshot): Action[] {
  if (after.autonomy === 'off') return before.autonomy === 'off' ? [] : [...ACTIONS];
  // Coming back from autonomy Off changes nothing: nothing was switched off.
  if (before.autonomy === 'off') return [];
  return ACTIONS.filter(
    (action) => after.actionPolicy[action] === 'off' && before.actionPolicy[action] !== 'off'
  );
}

/** Marks every waiting suggestion of those actions as expired. */
export async function expireSuggestions(
  actions: Action[]
): Promise<{ kinds: string[]; count: number }> {
  const kinds = actions.flatMap((action) => SUGGESTION_KINDS[action]);
  if (kinds.length === 0) return { kinds: [], count: 0 };

  const result = await pool.query(
    `UPDATE suggestion
        SET status = 'expired', reason = 'switched off in AI control', decided_at = NOW()
      WHERE kind = ANY($1::text[]) AND status IN ('pending', 'snoozed')
      RETURNING id`,
    [kinds]
  );
  return { kinds, count: result.rowCount ?? 0 };
}
