import { UserModel, type Role } from '../../models/user.model';
import { controllableJunctionIds } from '../access';

/**
 * Who may close an incident, or send a work order for it.
 *
 * An administrator may do either anywhere. A maintainer needs "Take control
 * and operate" and every junction of the incident inside their zones. An
 * incident that touches no junction at all — a network-wide pattern — is an
 * administrator's, because no zone owns it.
 */

export type IncidentRefusal = 'needs-control' | 'network-wide' | 'outside-zones';

export async function incidentActionRefusal(
  user: { id: number; role: Role },
  incident: { junction_ids: string[] }
): Promise<IncidentRefusal | null> {
  if (user.role === 'ADMIN') return null;

  const held = await UserModel.permissions(user.id);
  if (!held.includes('control')) return 'needs-control';
  if (incident.junction_ids.length === 0) return 'network-wide';

  const ids = await controllableJunctionIds(user.id, user.role);
  if (ids === null || !incident.junction_ids.every((id) => ids.includes(id))) {
    return 'outside-zones';
  }
  return null;
}

/** What the route says when the answer is a refusal. */
export function incidentRefusalText(refusal: IncidentRefusal): string {
  if (refusal === 'needs-control') {
    return 'Closing an incident needs "Take control and operate"';
  }
  if (refusal === 'network-wide') {
    return 'A network-wide incident is an administrator’s to close';
  }
  return 'That incident is outside your zones';
}
