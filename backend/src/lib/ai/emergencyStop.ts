import { AiModel } from '../../models/ai.model';
import { PhaseDurationModel } from '../../models/phaseDuration.model';
import { AuditModel } from '../../models/audit.model';
import { simServer } from '../../engine/simServer';
import { DEFAULT_DURATIONS } from '../../engine/sim/constants';
import { logger } from '../../config/logger';
import { revertApplied } from './revert';

/**
 * The emergency stop.
 *
 * It turns autonomy off and puts every parameter the AI layer changed back to
 * the controller's own values: the junction's configured phase durations and
 * the controller-wide green bounds. Junctions keep running adaptively — the
 * stop removes the AI's influence, it does not stop the signals.
 */

export interface StopResult {
  /** How many AI-applied parameters were reverted. */
  reverted: number;
  junctions: string[];
}

export async function emergencyStop(actor: {
  id: number | null;
  role: string | null;
}): Promise<StopResult> {
  const open = await AiModel.openApplied();
  const junctions = [...new Set(open.map((row) => row.junction_id))];
  // A stop can be triggered by the system as well as by a person; the audit
  // entry keeps the real actor, and the revert runs as an administrator so it
  // is never refused for want of a junction assignment.
  const revertAs = { id: actor.id ?? 0, role: 'ADMIN' as const };

  // Every applied parameter goes back the way it came: timings to the
  // junction's configured durations, green bounds to the controller defaults,
  // and a mode change to the mode it replaced.
  const reverted = await revertApplied(open, revertAs, 'emergency-stop');
  for (const junctionId of junctions) {
    if (!simServer.has(junctionId)) continue;
    const durations = await PhaseDurationModel.getByJunctionId(junctionId);
    simServer.apply(junctionId, {
      kind: 'setTiming',
      thru: durations?.thru ?? DEFAULT_DURATIONS.thru,
      left: durations?.left ?? DEFAULT_DURATIONS.left,
    });
    simServer.resetGreenBounds(junctionId);
  }

  await AiModel.updateConfig({ autonomy: 'off' });

  await AuditModel.append({
    actorId: actor.id,
    actorRole: actor.role,
    junctionId: null,
    action: 'ai.stop',
    before: { openApplied: open.length },
    after: { reverted, junctions, autonomy: 'off' },
  });

  logger.warn({ reverted, junctions }, 'AI emergency stop');
  return { reverted, junctions };
}
