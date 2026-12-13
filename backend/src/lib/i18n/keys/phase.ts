import { flattenKeys } from '../text';

/**
 * The keys that name a phase. What the console builds the label from travels
 * with them: `legs` as the leg codes a phase serves and `turns` as the turns
 * it gives, so the reader's language supplies the words.
 */
export const KEYS = {
  /** A phase on its own. */
  phase: {
    label: 'server.phase.label',
  },
  /** The controller's line when a phase starts. */
  controller: {
    phaseLine: 'server.controller.phaseLine',
  },
} as const;

export const KEY_LIST = flattenKeys(KEYS);
