import type { ValidatedCommand } from '../simCommand';

/**
 * What a maintainer needs in order to do something to a junction.
 *
 * `admin` is not a permission a maintainer can hold: demand is administrator
 * work, and the permission table has no row for it.
 */
export type Permission = 'control' | 'mode' | 'manual' | 'preempt' | 'timing' | 'admin';

export const PERMISSIONS: Array<Exclude<Permission, 'admin'>> = [
  'control',
  'mode',
  'manual',
  'preempt',
  'timing',
];

export const PERMISSION_LABEL: Record<Permission, string> = {
  control: 'Take control and operate',
  mode: 'Switch control mode',
  manual: 'Hold and advance phases in manual',
  preempt: 'Pre-empt for an emergency vehicle',
  timing: 'Edit timing plans',
  admin: 'Change demand',
};

/** The templates an admin can apply instead of ticking boxes. */
export const TEMPLATES: Record<string, Array<Exclude<Permission, 'admin'>>> = {
  trainee: [],
  technician: ['control', 'mode', 'preempt'],
  senior: ['control', 'mode', 'manual', 'preempt'],
};

/**
 * What a command needs. A command can need more than one permission.
 *
 * Entering manual needs both `mode` and `manual`: an account that may put a
 * junction into manual must also be able to take it out again, and holding
 * phases by hand is a different skill from switching modes. `timing` is
 * granted per person — no template carries it — so an admin decides who may
 * change a plan.
 */
export function permissionsFor(
  command: Pick<ValidatedCommand, 'kind'> & { mode?: string }
): Permission[] {
  switch (command.kind) {
    case 'setMode':
      return command.mode === 'manual' ? ['mode', 'manual'] : ['mode'];
    case 'preempt':
      return ['preempt'];
    case 'forcePhase':
    case 'advancePhase':
      return ['manual'];
    case 'setTiming':
      return ['timing'];
    case 'setDemand':
      return ['admin'];
    default:
      // Taking control, a pedestrian call and a reset are ordinary operation.
      return ['control'];
  }
}

/**
 * Why this account may not do something, or null when it may. An administrator
 * passes every check.
 */
export function refusalFor(role: string, held: string[], needed: Permission): string | null {
  if (role === 'ADMIN') return null;
  if (needed === 'admin') return 'Changing demand is an administrator action';
  return held.includes(needed) ? null : `You do not have the "${needed}" permission`;
}

/** The same check, for a command: every permission it needs has to be held. */
export function permissionRefusal(
  role: string,
  held: string[],
  command: Pick<ValidatedCommand, 'kind'> & { mode?: string }
): string | null {
  for (const needed of permissionsFor(command)) {
    const refusal = refusalFor(role, held, needed);
    if (refusal) return refusal;
  }
  return null;
}
