import { InboxModel } from '../../models/inbox.model';
import { AuditModel } from '../../models/audit.model';
import { AppError } from '../errors';
import { text } from '../i18n/text';
import { KEYS } from '../i18n/keys/inbox';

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

  // The incident's own title is English prose inside these two lines, so they
  // are keyed with it as a parameter rather than left to the reader's language
  // alone.
  const title = `Work order: ${incident.title}`;
  const why = [`From incident “${incident.title}”`];
  const suggestion = await InboxModel.upsertSuggestion({
    key: `wo:${incident.id}`,
    kind: 'wo',
    junctionIds: incident.junction_ids,
    title,
    titleI18n: text(KEYS.workOrder.title, title, { incident: incident.title }),
    why,
    whyI18n: [text(KEYS.workOrder.why, why[0], { incident: incident.title })],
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
