import type { Role } from '../../models/user.model';
import { isTimingOnly } from './timingOnly';

/**
 * What "Needs you" means.
 *
 * An item is waiting for this account only when this account could decide it:
 * an administrator decides anything still open, and a maintainer decides an
 * incident in their zones when they hold "Take control and operate", or a
 * timing suggestion in their zones when they hold "Edit timing plans".
 * Everything else they can see stays visible, as information.
 */

export interface Viewer {
  id: number;
  role: Role;
  /** Junctions this account may act on; null means every junction. */
  junctionIds: string[] | null;
  /** What a maintainer holds; an administrator holds none and passes anyway. */
  permissions: string[];
}

export interface ActionableItem {
  kind: string;
  /** Whether it is still waiting for somebody. */
  open: boolean;
  /** A suggestion's action, to tell a timing-only change from the rest. */
  action?: Record<string, unknown> | null;
  junctionIds: string[];
}

/** Why this account may not act on the item, or null when it may. */
export type CannotAct = 'administrator' | 'control' | 'timing' | 'closed';

export function whyNotAct(viewer: Viewer, item: ActionableItem): CannotAct | null {
  if (!item.open) return 'closed';
  if (viewer.role === 'ADMIN') return null;

  const ids = viewer.junctionIds ?? [];
  const inZones = item.junctionIds.length > 0 && item.junctionIds.every((id) => ids.includes(id));
  if (item.kind === 'incident') {
    return inZones && viewer.permissions.includes('control') ? null : 'control';
  }
  if (item.kind === 'suggestion') {
    return inZones && viewer.permissions.includes('timing') && isTimingOnly(item.action ?? {})
      ? null
      : 'timing';
  }
  return 'administrator';
}

export function canAct(viewer: Viewer, item: ActionableItem): boolean {
  return whyNotAct(viewer, item) === null;
}
