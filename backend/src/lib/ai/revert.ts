import { AiModel, type AppliedRow } from '../../models/ai.model';
import { simServer } from '../../engine/simServer';
import { executeCommand } from '../../routes/commands.routes';
import type { Role } from '../../models/user.model';

/**
 * Putting back what the AI layer applied.
 *
 * Both the undo of a suggestion and the undo of a single AI decision go
 * through here, and both put each parameter back through the same command path
 * an operator's change would take — so an undo is audited exactly like the
 * change it reverses.
 */
export async function revertApplied(
  rows: AppliedRow[],
  actor: { id: number; role: Role },
  via: string
): Promise<number> {
  for (const row of rows) {
    if (row.param === 'mode') {
      await executeCommand({
        actorId: actor.id,
        actorRole: actor.role,
        junctionId: row.junction_id,
        action: 'setMode',
        command: {
          kind: 'setMode',
          mode: String(row.before) as 'fixed' | 'actuated' | 'manual' | 'ai',
        },
        via,
      });
    } else if (row.param === 'thru' || row.param === 'left') {
      await executeCommand({
        actorId: actor.id,
        actorRole: actor.role,
        junctionId: row.junction_id,
        action: 'setTiming',
        command: { kind: 'setTiming', [row.param]: Number(row.before) },
        via,
      });
    } else if (
      row.param === 'minGreen' ||
      row.param === 'maxGreen' ||
      row.param === 'preferredPhase'
    ) {
      simServer.setControllerParam(
        row.junction_id,
        row.param,
        row.before === null ? null : Number(row.before)
      );
    }
  }
  return AiModel.markUndone(rows.map((row) => row.id));
}
