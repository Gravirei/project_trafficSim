import { InboxModel } from '../../models/inbox.model';
import { AuditModel } from '../../models/audit.model';
import { AppError } from '../errors';

/**
 * Turning an incident's draft into a work order in the inbox.
 *
 * It creates no work order anywhere else: a person sends it. The inbox route
 * and the assistant's action both come through here.
 */

export interface WorkOrderInput {
  assigneeTeam: string;
  text: string;
}

export async function draftWorkOrder(
  actor: { id: number; role: string },
  incidentId: string,
  input: WorkOrderInput,
  meta: { via?: string; aiActionId?: string } = {}
) {
  const incident = await InboxModel.getIncident(incidentId);
  if (!incident) throw new AppError(404, 'Incident not found', 'NOT_FOUND');

  const suggestion = await InboxModel.upsertSuggestion({
    key: `wo:${incident.id}`,
    kind: 'wo',
    junctionIds: incident.junction_ids,
    title: `Work order: ${incident.title}`,
    why: [`From incident “${incident.title}”`],
    action: { assigneeTeam: input.assigneeTeam, text: input.text },
    test: null,
    testReason: 'a work order is not a signal change, so there is nothing to simulate',
    safety: {
      ok: true,
      text: 'A draft work order changes no signal timing; it is text for a person to send.',
    },
    confidence: 1,
    risk: 'low',
    source: 'incident',
    expiresAt: null,
  });

  await AuditModel.append({
    actorId: actor.id,
    actorRole: actor.role,
    junctionId: incident.junction_ids[0] ?? null,
    action: 'ai.workorder.drafted',
    after: {
      incidentId: incident.id,
      suggestionId: suggestion.id,
      assigneeTeam: input.assigneeTeam,
      ...meta,
    },
  });

  return suggestion;
}
