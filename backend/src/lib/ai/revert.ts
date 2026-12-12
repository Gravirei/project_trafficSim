import { AiModel, type AppliedRow } from '../../models/ai.model';
import { simServer } from '../../engine/simServer';
import { executeCommand } from '../commands/service';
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
    } else if (row.param === 'preferredPhase') {
      await simServer.setControllerParam(
        row.junction_id,
        'preferredPhase',
        row.before === null ? null : Number(row.before)
      );
    } else if (row.param.startsWith('aiMin:') || row.param.startsWith('aiMax:')) {
      // An applied AI range is named by the phase it belongs to.
      const [kind, idx] = row.param.split(':');
      await simServer.setControllerParam(
        row.junction_id,
        kind as 'aiMin' | 'aiMax',
        row.before === null ? null : Number(row.before),
        Number(idx)
      );
    }
  }
  return AiModel.markUndone(rows.map((row) => row.id));
}
