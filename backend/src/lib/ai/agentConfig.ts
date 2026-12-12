import { z } from 'zod';
import { TIMING_LIMITS } from '../../engine/sim/constants';

/**
 * The agent's configuration: what it may do, how far it may go, and what it
 * may see. Every field is validated here, and the server refuses anything the
 * Principles forbid regardless of what the browser sent.
 */

export const ACTIONS = ['timing', 'prefer', 'wo', 'mode', 'wave', 'rule'] as const;
export type Action = (typeof ACTIONS)[number];

export const POLICIES = ['off', 'suggest', 'auto'] as const;
export type Policy = (typeof POLICIES)[number];

/**
 * Mode switches, green-wave offsets and alert-rule changes are never
 * automatic. A person decides; the AI may only propose. Enforced on the
 * server, not in the UI.
 */
export const NEVER_AUTO: readonly Action[] = ['mode', 'wave', 'rule'];

export const CAPABILITIES = [
  'orb',
  'review',
  'incidents',
  'brief',
  'test',
  'wave',
  'chatActions',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const PROVIDERS = ['openai', 'openrouter', 'ollama', 'custom'] as const;
export type Provider = (typeof PROVIDERS)[number];

export const AUTONOMY = ['off', 'suggest', 'auto'] as const;
export type Autonomy = (typeof AUTONOMY)[number];

/** Bounds the configuration itself can never exceed. */
export const HARD_LIMITS = {
  minFloor: 3,
  maxCeil: 120,
  stepPct: 50,
  cooldownMin: 1,
} as const;

/** A left-turn green is never longer than this, whatever the config says. */
export const LEFT_HARD_MAX = 30;

export const DEFAULT_LIMITS = {
  minFloor: 5,
  maxCeil: 60,
  stepPct: 20,
  cooldownMin: 15,
  aiModeMax: 8,
} as const;

export const DEFAULT_POLICY: Record<Action, Policy> = {
  timing: 'suggest',
  prefer: 'suggest',
  wo: 'suggest',
  mode: 'off',
  wave: 'off',
  rule: 'off',
};

export const DEFAULT_CAPABILITIES: Record<Capability, boolean> = {
  orb: true,
  review: true,
  incidents: true,
  brief: true,
  test: true,
  wave: false,
  // Off means the assistant is offered no tool that can change anything.
  chatActions: true,
};

/** `hist` and `alerts` are locked on: without them the agent cannot explain anything. */
export const LOCKED_PRIVACY = ['hist', 'alerts'] as const;

export const DEFAULT_PRIVACY = { hist: true, alerts: true, names: true } as const;

export const limitsSchema = z
  .object({
    minFloor: z.number().min(HARD_LIMITS.minFloor).max(LEFT_HARD_MAX),
    maxCeil: z.number().min(HARD_LIMITS.minFloor).max(HARD_LIMITS.maxCeil),
    stepPct: z.number().min(1).max(HARD_LIMITS.stepPct),
    cooldownMin: z.number().int().min(HARD_LIMITS.cooldownMin).max(1440),
    aiModeMax: z.number().int().min(0).max(64),
  })
  .strict()
  .refine((l) => l.minFloor <= l.maxCeil, {
    message: 'minFloor must not exceed maxCeil',
    path: ['minFloor'],
  });

export type Limits = z.infer<typeof limitsSchema>;

export const policySchema = z
  .object({
    timing: z.enum(POLICIES),
    prefer: z.enum(POLICIES),
    wo: z.enum(POLICIES),
    mode: z.enum(POLICIES),
    wave: z.enum(POLICIES),
    rule: z.enum(POLICIES),
  })
  .strict()
  .superRefine((policy, ctx) => {
    for (const action of NEVER_AUTO) {
      if (policy[action] === 'auto') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [action],
          message: `${action} can never be automatic; a person has to decide`,
        });
      }
    }
  });

export type ActionPolicy = z.infer<typeof policySchema>;

export const capabilitiesSchema = z
  .object({
    orb: z.boolean(),
    review: z.boolean(),
    incidents: z.boolean(),
    brief: z.boolean(),
    test: z.boolean(),
    wave: z.boolean(),
    /** Optional, so an older client that does not send it leaves it alone. */
    chatActions: z.boolean().optional(),
  })
  .strict();

export const privacySchema = z
  .object({ hist: z.boolean(), alerts: z.boolean(), names: z.boolean() })
  .strict()
  .superRefine((privacy, ctx) => {
    for (const key of LOCKED_PRIVACY) {
      if (!privacy[key]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} cannot be turned off: without it the agent cannot explain anything`,
        });
      }
    }
  });

export const junctionIdSchema = z.string().regex(/^[a-z0-9_-]{1,32}$/);

/** A 24-hour time, zero padded, so string order is chronological order. */
const clockSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** The list price an operator entered for a model the provider does not price. */
export const modelPriceSchema = z
  .object({
    inputPerM: z.number().min(0).max(100_000),
    cachedInputPerM: z.number().min(0).max(100_000).optional(),
    outputPerM: z.number().min(0).max(100_000),
    offPeak: z
      .object({
        /** Multiplier applied outside the peak windows, e.g. 0.5 for half price. */
        factor: z.number().gt(0).max(1),
        /** The peak windows, in UTC, as [from, to) pairs. */
        windowsUtc: z.array(z.tuple([clockSchema, clockSchema])).max(8),
        /** True when the weekend is off-peak all day. */
        weekdaysOnly: z.boolean().default(false),
      })
      .strict()
      .optional(),
  })
  .strict();

export const modelMetaSchema = z
  .object({
    contextLength: z.number().int().min(1000).max(10_000_000).optional(),
    maxOutput: z.number().int().min(1).max(10_000_000).optional(),
    price: modelPriceSchema.optional(),
    source: z.string().max(400).optional(),
  })
  .strict();

export type ModelPrice = z.infer<typeof modelPriceSchema>;
export type ModelMeta = z.infer<typeof modelMetaSchema>;

/** What is known about each model id, for the providers that say nothing. */
export const modelMetaMapSchema = z.record(z.string().min(1).max(160), modelMetaSchema);

/** The whole patch a `PUT /api/ai/config` accepts. Every field is optional. */
export const configPatchSchema = z
  .object({
    autonomy: z.enum(AUTONOMY).optional(),
    actionPolicy: policySchema.optional(),
    capabilities: capabilitiesSchema.optional(),
    limits: limitsSchema.optional(),
    junctionScope: z.array(junctionIdSchema).max(64).optional(),
    modelMeta: modelMetaMapSchema.optional(),
    privacy: privacySchema.optional(),
    warnPct: z.number().int().min(1).max(100).optional(),
    // Reasoning models spend tokens before they answer, so the ceiling has to
    // leave room for that as well as for the answer.
    maxTokens: z.number().int().min(64).max(32_768).optional(),
    fallbackModel: z.string().min(1).max(80).nullable().optional(),
    provider: z.enum(PROVIDERS).optional(),
    baseUrl: z.string().url().max(200).optional(),
    model: z.string().min(1).max(80).optional(),
    apiKey: z.string().min(8).max(400).nullable().optional(),
    reviewIntervalS: z.number().int().min(60).max(86_400).optional(),
    dailyCapUsd: z.number().positive().max(1000).optional(),
  })
  .strict();

export type ConfigPatch = z.infer<typeof configPatchSchema>;

/**
 * The controller bounds the safety check enforces, derived from the operator's
 * limits. The left-turn range keeps its own hard ceiling however wide the
 * configured one is.
 */
export function boundsFromLimits(limits: Limits): {
  minGreenFloor: number;
  maxGreenCeiling: number;
  thruRange: [number, number];
  leftRange: [number, number];
} {
  const leftMax = Math.min(limits.maxCeil, LEFT_HARD_MAX, TIMING_LIMITS.left.max);
  return {
    minGreenFloor: limits.minFloor,
    maxGreenCeiling: limits.maxCeil,
    // The AI's own ceiling is tighter than the controller's, but its floor can
    // never be lower: a value the controller would refuse is not a proposal.
    thruRange: [
      Math.max(limits.minFloor, TIMING_LIMITS.thru.min),
      Math.min(limits.maxCeil, TIMING_LIMITS.thru.max),
    ],
    leftRange: [Math.max(Math.min(limits.minFloor, leftMax), TIMING_LIMITS.left.min), leftMax],
  };
}

/**
 * Splits a change into equal steps, none larger than `stepPct` of the value it
 * is applied to, spread `cooldownMin` apart.
 *
 * The approved demo's example — 45 → 50 → 55 at 20% per step — falls out of
 * this: one step would be 10 s, which is 22% of 45, so it becomes two equal
 * steps of 5 s.
 *
 * The binding constraint is the smallest value any step starts from, which is
 * not always the current one: walking down from 100 to 10 the last step starts
 * near 10, so the steps have to be much smaller than walking up from 10.
 *
 * A value of zero has no percentage to take, so the whole change is one step;
 * the safety bounds still decide whether the target is allowed at all.
 */
export function planSteps(current: number, target: number, stepPct: number): number[] {
  const delta = target - current;
  if (delta === 0) return [];
  if (current === 0 || target === 0) return [target];

  const limit = stepPct / 100;
  const fits = (count: number): boolean => {
    const step = delta / count;
    let smallest = Math.abs(current);
    for (let i = 1; i < count; i++) smallest = Math.min(smallest, Math.abs(current + step * i));
    return Math.abs(step) <= smallest * limit + 1e-9;
  };

  let count = 1;
  while (count < 1000 && !fits(count)) count++;
  return Array.from({ length: count }, (_, i) => current + (delta * (i + 1)) / count);
}

/**
 * Whether a model can actually be called. Ollama and the local mock run
 * without a key; every hosted provider needs one.
 */
export function modelUsable(config: { provider: Provider; apiKey: string | null }): boolean {
  return config.provider === 'ollama' || Boolean(config.apiKey);
}

/**
 * Which AI action each suggestion in the inbox belongs to, and which each chat
 * card belongs to. One table, so no path has to remember which policy governs
 * which kind.
 */
export const SUGGESTION_KINDS: Record<Action, string[]> = {
  timing: ['timing'],
  prefer: ['prefer'],
  mode: ['mode'],
  wave: ['wave'],
  rule: ['rule'],
  wo: ['wo'],
};

export const CARD_KINDS: Record<Action, string[]> = {
  timing: ['set_timing', 'respond_to_limit_request', 'undo_timing_change'],
  prefer: [],
  mode: ['set_mode'],
  wave: [],
  rule: [],
  wo: ['create_work_order'],
};

const KIND_ACTION: Record<string, Action> = {};
for (const action of ACTIONS) {
  for (const kind of [...SUGGESTION_KINDS[action], ...CARD_KINDS[action]]) {
    KIND_ACTION[kind] = action;
  }
}

/** The action a suggestion or card kind belongs to, or null when none governs it. */
export function actionOf(kind: string): Action | null {
  return KIND_ACTION[kind] ?? null;
}

/** The part of the configuration the scope and the policy checks read. */
export interface AgentConfigLike {
  autonomy: Autonomy;
  actionPolicy: ActionPolicy;
  junctionScope: string[];
  limits: Limits;
}

/**
 * Whether the junctions an item touches are inside the AI's scope. An empty
 * scope means every junction; otherwise every junction has to be in it, so a
 * corridor is in scope only when all of it is. An item that touches no
 * junction at all — an alert-rule change — is always in scope.
 */
export function inAiScope(config: { junctionScope: string[] }, junctionIds: string[]): boolean {
  if (config.junctionScope.length === 0) return true;
  return junctionIds.every((id) => config.junctionScope.includes(id));
}

/**
 * Whether the AI may propose an action at all: autonomy on, and that action
 * not switched to Off in AI control.
 *
 * Every path that can propose or apply an AI action asks here — the analysers,
 * the reviewer, the chat's cards and proposals, and an approval in the inbox —
 * so switching something off closes all of them at once.
 */
export function mayPropose(
  config: { autonomy: Autonomy; actionPolicy: ActionPolicy },
  action: Action
): boolean {
  if (config.autonomy === 'off') return false;
  return config.actionPolicy[action] !== 'off';
}

/** Whether an action may be applied without a person, given the configuration. */
export function mayApplyAutomatically(
  autonomy: Autonomy,
  policy: ActionPolicy,
  action: Action
): boolean {
  if (autonomy !== 'auto') return false;
  if (NEVER_AUTO.includes(action)) return false;
  return policy[action] === 'auto';
}
