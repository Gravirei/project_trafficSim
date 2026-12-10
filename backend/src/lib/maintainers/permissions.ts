import type { ValidatedCommand } from '../simCommand';

/**
 * What a maintainer needs in order to do something to a junction.
 *
 * `admin` is not a permission a maintainer can hold: timing and demand are
 * administrator work, and the permission table has no row for them.
 */
export type Permission = 'control' | 'mode' | 'manual' | 'preempt' | 'admin';

export const PERMISSIONS: Array<Exclude<Permission, 'admin'>> = [
  'control',
  'mode',
  'manual',
  'preempt',
];

export const PERMISSION_LABEL: Record<Permission, string> = {
  control: 'Take control and operate',
  mode: 'Switch control mode',
  manual: 'Hold and advance phases in manual',
  preempt: 'Pre-empt for an emergency vehicle',
  admin: 'Change timings and demand',
};

/** The templates an admin can apply instead of ticking boxes. */
export const TEMPLATES: Record<string, Array<Exclude<Permission, 'admin'>>> = {
  trainee: [],
  technician: ['control', 'mode', 'preempt'],
  senior: ['control', 'mode', 'manual', 'preempt'],
};

/** What a command needs. */
export function permissionFor(command: Pick<ValidatedCommand, 'kind'>): Permission {
  switch (command.kind) {
    case 'setMode':
      return 'mode';
    case 'preempt':
      return 'preempt';
    case 'forcePhase':
    case 'advancePhase':
      return 'manual';
    case 'setTiming':
    case 'setDemand':
      return 'admin';
    default:
      // Taking control, a pedestrian call and a reset are ordinary operation.
      return 'control';
  }
}

/**
 * Why this account may not do something, or null when it may. An administrator
 * passes every check.
 */
export function refusalFor(role: string, held: string[], needed: Permission): string | null {
  if (role === 'ADMIN') return null;
  if (needed === 'admin') return 'Changing timings is an administrator action';
  return held.includes(needed) ? null : `You do not have the "${needed}" permission`;
}

/** The same check, for a command. */
export function permissionRefusal(
  role: string,
  held: string[],
  command: Pick<ValidatedCommand, 'kind'>
): string | null {
  return refusalFor(role, held, permissionFor(command));
}
