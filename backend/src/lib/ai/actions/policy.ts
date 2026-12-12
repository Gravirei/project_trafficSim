import { actionOf, inAiScope, mayPropose, type Action } from '../agentConfig';
import { text } from '../../i18n/text';
import { KEYS } from '../../i18n/keys/cards';
import type { ActionContext, Check } from './types';

/**
 * The one refusal a card shows when its action is switched off in AI control,
 * or when autonomy as a whole is off.
 *
 * Every card that can change something asks here, so an action set to Off is
 * refused in the same words wherever the person meets it.
 */

const OFF_TEXT: Record<Action, { key: string; english: string }> = {
  timing: {
    key: KEYS.check.timingOff,
    english: 'Timing changes by the AI are switched off in AI control.',
  },
  mode: {
    key: KEYS.check.modeOff,
    english: 'Mode changes by the AI are switched off in AI control.',
  },
  wo: {
    key: KEYS.check.workOrderOff,
    english: 'Work orders by the AI are switched off in AI control.',
  },
  prefer: {
    key: KEYS.check.preferOff,
    english: 'Phase preferences by the AI are switched off in AI control.',
  },
  wave: {
    key: KEYS.check.waveOff,
    english: 'Green waves by the AI are switched off in AI control.',
  },
  rule: {
    key: KEYS.check.ruleOff,
    english: 'Alert-rule changes by the AI are switched off in AI control.',
  },
};

/** What a tool says to the model when its kind is switched off. */
export function policyRefusalText(kind: string): string | null {
  const action = actionOf(kind);
  return action ? OFF_TEXT[action].english : null;
}

/**
 * The bad check that closes a card which would change a junction outside the
 * AI's scope. What the assistant reads is not limited by the scope; only what
 * it changes is.
 */
export function scopeRefusal(ctx: ActionContext, junctionIds: string[]): Check | null {
  if (inAiScope(ctx.config, junctionIds)) return null;
  return {
    level: 'bad',
    text: text(KEYS.check.aiOutsideScope, 'This junction is outside the AI scope'),
  };
}

/** The bad check that closes a card, or null when the action may be proposed. */
export function policyRefusal(ctx: ActionContext, kind: string): Check | null {
  const action = actionOf(kind);
  if (!action || mayPropose(ctx.config, action)) return null;
  const off = OFF_TEXT[action];
  return { level: 'bad', text: text(off.key, off.english) };
}
