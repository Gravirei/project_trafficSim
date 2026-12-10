/**
 * One function decides what a maintainer's status is, so the header, the cards,
 * the coverage map and the schedule cannot disagree with each other.
 *
 * The order matters: a suspended account is suspended whatever else is true,
 * and an account that has not accepted its invite is not yet on the roster.
 */

export type MaintainerStatus = 'on' | 'off' | 'leave' | 'invited' | 'suspended';

export const STATUS_LABEL: Record<MaintainerStatus, string> = {
  on: 'On shift',
  off: 'Off shift',
  leave: 'On leave',
  invited: 'Invited',
  suspended: 'Suspended',
};

export interface StatusInput {
  suspended: boolean;
  /** An invite that has not been used and has not expired. */
  openInvite: boolean;
  /** Leave covering today, in Dhaka time. */
  onLeave: boolean;
  /** A shift covering this very moment. */
  onShift: boolean;
}

export function derivedStatus(input: StatusInput): MaintainerStatus {
  if (input.suspended) return 'suspended';
  if (input.openInvite) return 'invited';
  if (input.onLeave) return 'leave';
  if (input.onShift) return 'on';
  return 'off';
}

/** Whether this person can be counted on to cover a zone right now. */
export function isAvailable(status: MaintainerStatus): boolean {
  return status === 'on' || status === 'off';
}
