import { flattenKeys } from '../text';
import { KEYS as ALERTS } from './alerts';
import { KEYS as ASSISTANT } from './assistant';
import { KEYS as CARDS } from './cards';
import { KEYS as INBOX } from './inbox';
import { KEYS as MAINTAINERS } from './maintainers';
import { KEYS as PHASE } from './phase';

/**
 * Every key the backend can emit.
 *
 * An emitter takes its keys from one of these modules and never writes a key
 * inline, so this list is what the API can send — and a test checks that the
 * console's message files hold all of it.
 */
export const SERVER_KEYS: string[] = flattenKeys({
  ALERTS,
  ASSISTANT,
  CARDS,
  INBOX,
  MAINTAINERS,
  PHASE,
});
