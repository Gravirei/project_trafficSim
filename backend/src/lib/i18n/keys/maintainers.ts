import { flattenKeys } from '../text';

/**
 * Every message key the coverage warnings and the shift rules send.
 *
 * An emitter takes its keys from here and nowhere else, so what is sent cannot
 * drift from what the message files hold.
 */
export const KEYS = {
  coverage: {
    nobodyOnShift: 'server.maintainers.coverage.nobodyOnShift',
    backupOnlyNoPrimary: 'server.maintainers.coverage.backupOnlyNoPrimary',
    backupOnly: 'server.maintainers.coverage.backupOnly',
    noBackup: 'server.maintainers.coverage.noBackup',
    backupUnavailable: 'server.maintainers.coverage.backupUnavailable',
  },
  shift: {
    unknown: 'server.maintainers.shift.unknown',
    suspended: 'server.maintainers.shift.suspended',
    invited: 'server.maintainers.shift.invited',
    leave: 'server.maintainers.shift.leave',
    rest: 'server.maintainers.shift.rest',
  },
} as const;

export const KEY_LIST = flattenKeys(KEYS);
