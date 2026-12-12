import { z } from 'zod';
import pool from '../../../config/db';
import { InboxModel } from '../../../models/inbox.model';
import { ExperimentRunner, seedFrom } from '../../../engine/experimentRunner';
import { simServer } from '../../../engine/simServer';
import { actionOf, mayPropose } from '../agentConfig';
import { actorName } from '../../timing/notify';
import { safetyCheck } from '../safety';
import { detectLanguage } from '../../i18n/language';
import { requireJunction } from './lookup';
import {
  ToolError,
  objectSchema,
  type ToolContext,
  type ToolDefinition,
  type ToolOutput,
} from './types';

/**
 * The three tools that write something.
 *
 * None of them touches the controller. The simulator runs in a sandbox, a
 * proposal is a row waiting for a person, and a work order is a draft. The
 * only way any of it reaches a junction is the inbox's approve path, which
 * runs the same checks a manual command does.
 */

/** Sandbox runs one conversation may spend. */
const EXPERIMENT_LIMIT = 3;

const OFFLINE_MODES = ['fixed', 'actuated', 'manual'] as const;

/** A junction in AI mode cannot be reproduced in the sandbox. */
function sandboxMode(live: string): (typeof OFFLINE_MODES)[number] {
  if ((OFFLINE_MODES as readonly string[]).includes(live)) {
    return live as (typeof OFFLINE_MODES)[number];
  }
  throw new ToolError(
    'This junction is in AI mode, which the sandbox cannot run. Compare fixed or actuated instead.'
  );
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Demand per approach, estimated from the vehicles served in the last 15 min. */
async function estimateDemand(junctionId: string, legs: number): Promise<number[]> {
  const result = await pool.query<{ per_sample: string }>(
    `SELECT COALESCE(SUM(served_delta), 0)::float / GREATEST(COUNT(*), 1) AS per_sample
       FROM metrics_snapshots
      WHERE junction_id = $1 AND recorded_at >= NOW() - INTERVAL '15 minutes'
        AND served_delta IS NOT NULL`,
    [junctionId]
  );
  const perLeg = Number(result.rows[0]?.per_sample ?? 0) / Math.max(1, legs);
  if (perLeg <= 0) return Array.from({ length: legs }, () => 20);
  return Array.from({ length: legs }, () => Math.max(1, Math.min(120, Math.round(perLeg * 150))));
}

const runExperiment: ToolDefinition = {
  name: 'run_experiment',
  description:
    'Runs the junction in a sandbox, as it is now and with the change you want to test, on the same traffic. Use it before proposing a change, so the proposal can quote what it would do. Nothing here touches the live junction.',
  schema: z
    .object({
      code: z.string().min(1).max(16),
      proposed: z
        .object({
          mode: z.enum(OFFLINE_MODES).optional(),
          thru: z.number().min(1).max(120).optional(),
          left: z.number().min(1).max(30).optional(),
          minGreen: z.number().min(3).max(120).optional(),
          maxGreen: z.number().min(3).max(120).optional(),
        })
        .strict(),
      durationS: z.number().int().min(60).max(1800).default(900),
    })
    .strict(),
  parameters: objectSchema(
    {
      code: { type: 'string', description: 'Junction code, for example T14.' },
      proposed: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['fixed', 'actuated', 'manual'] },
          thru: { type: 'number', description: 'Seconds of green for a through phase.' },
          left: { type: 'number', description: 'Seconds of green for a left-turn phase.' },
          minGreen: { type: 'number' },
          maxGreen: { type: 'number' },
        },
        additionalProperties: false,
      },
      durationS: { type: 'integer', minimum: 60, maximum: 1800, default: 900 },
    },
    ['code', 'proposed']
  ),
  readOnly: false,
  group: 'analytics',
  keywords: ['experiment', 'simulate', 'sandbox', 'test', 'compare'],
  allowed: (ctx) => ctx.role === 'ADMIN' || (ctx.permissions ?? []).includes('control'),
  async run(ctx, args): Promise<ToolOutput> {
    if (!ctx.config.capabilities.test) {
      throw new ToolError('Simulator tests are turned off in AI control.');
    }
    if (ctx.experimentRuns >= EXPERIMENT_LIMIT) {
      throw new ToolError(
        `This conversation has already run ${EXPERIMENT_LIMIT} sandbox tests; that is the limit.`
      );
    }

    const junction = await requireJunction(ctx, args.code);
    const snapshot = simServer.snapshot(junction.id);
    if (!snapshot) throw new ToolError(`${junction.code} is not running.`);

    const currentMode = sandboxMode(snapshot.mode);
    const proposedMode = args.proposed.mode ?? currentMode;
    const { mode: _mode, ...params } = args.proposed;
    if (Object.keys(params).length === 0 && proposedMode === currentMode) {
      throw new ToolError('Nothing to compare: the proposed side is the same as the current one.');
    }

    const durationS = args.durationS;
    const result = await ExperimentRunner.runVariant({
      junctionId: junction.id,
      name: `Assistant test: ${junction.code}`,
      seed: seedFrom(`${junction.id}:${JSON.stringify(args.proposed)}`),
      durationS,
      demand: await estimateDemand(junction.id, junction.legs),
      current: { mode: currentMode },
      proposed: { mode: proposedMode, params: Object.keys(params).length > 0 ? params : undefined },
      createdBy: ctx.userId,
    });

    const changePct =
      result.current.avgWait > 0
        ? ((result.proposed.avgWait - result.current.avgWait) / result.current.avgWait) * 100
        : 0;

    return {
      experimentId: result.experimentId,
      junction: junction.code,
      simulatedMinutes: Math.round(durationS / 60),
      now: {
        mode: result.current.mode,
        avgWaitS: round(result.current.avgWait),
        p95Queue: round(result.current.p95Queue, 1),
        served: result.current.served,
      },
      proposed: {
        mode: result.proposed.mode,
        params,
        avgWaitS: round(result.proposed.avgWait),
        p95Queue: round(result.proposed.p95Queue, 1),
        served: result.proposed.served,
      },
      avgWaitChangePct: round(changePct, 1),
      runsLeft: EXPERIMENT_LIMIT - ctx.experimentRuns - 1,
    };
  },
};

const ACTION_KINDS = ['timing', 'prefer', 'mode', 'wave', 'rule', 'wo'] as const;

/** The risk a proposal carries, from what it would touch. */
function riskFor(kind: (typeof ACTION_KINDS)[number]): 'low' | 'medium' {
  return kind === 'timing' || kind === 'prefer' || kind === 'wave' ? 'medium' : 'low';
}

/**
 * Why this account may not put this kind of proposal in the inbox, or null.
 *
 * A maintainer needs the permission the proposal would use: mode for a mode
 * change (and manual for Manual), timing for a timing change or a phase
 * preference, control for a work order. A rule change touches the whole
 * network and a green wave spans junctions, so those stay an administrator's.
 */
function proposalRefusal(
  ctx: ToolContext,
  kind: string,
  action: Record<string, unknown>
): string | null {
  if (ctx.role === 'ADMIN') return null;
  const held = ctx.permissions ?? [];
  if (kind === 'rule' || kind === 'wave') {
    return `Only an administrator may propose a ${kind} change.`;
  }
  if (kind === 'timing' || kind === 'prefer') {
    return held.includes('timing') ? null : 'Proposing a timing change needs "Edit timing plans".';
  }
  if (kind === 'mode') {
    if (!held.includes('mode')) return 'Proposing a mode change needs the mode permission.';
    if (action.mode === 'manual' && !held.includes('manual')) {
      return 'Proposing Manual needs "Hold and advance phases in manual".';
    }
    return null;
  }
  if (kind === 'wo') {
    return held.includes('control')
      ? null
      : 'Proposing a work order needs "Take control and operate".';
  }
  return `There is no kind of proposal called "${kind}".`;
}

const proposeChange: ToolDefinition = {
  name: 'propose_change',
  description:
    'Puts a change in the Agent inbox for a person to approve. This never applies anything: it writes a pending suggestion and returns its id. Quote the evidence and the simulator result in "why".',
  schema: z
    .object({
      code: z.string().min(1).max(16).optional(),
      kind: z.enum(ACTION_KINDS),
      title: z.string().min(3).max(160),
      why: z.array(z.string().min(1).max(300)).min(1).max(6),
      action: z
        .record(z.string(), z.union([z.string(), z.number()]))
        .refine((action) => Object.keys(action).length > 0, {
          message: 'action must name at least one parameter',
        }),
    })
    .strict(),
  parameters: objectSchema(
    {
      code: {
        type: 'string',
        description: 'Junction code. Leave it out only for an alert-rule change.',
      },
      kind: {
        type: 'string',
        enum: ['timing', 'prefer', 'mode', 'wave', 'rule', 'wo'],
        description: 'What kind of change this is.',
      },
      title: { type: 'string', description: 'One line an operator can scan in the inbox.' },
      why: {
        type: 'array',
        items: { type: 'string' },
        description: 'The evidence, one string per fact, each carrying the number it is based on.',
      },
      action: {
        type: 'object',
        description:
          'The exact parameters an approval would apply, for example {"thru": 50} or {"mode": "actuated"}.',
        additionalProperties: { type: ['string', 'number'] },
      },
    },
    ['kind', 'title', 'why', 'action']
  ),
  readOnly: false,
  group: 'ai',
  keywords: ['propose', 'suggestion', 'suggest', 'change'],
  // Offered to a maintainer who holds a permission some proposal would use;
  // the kind is checked against the permissions when it is called.
  allowed: (ctx) =>
    ctx.role === 'ADMIN' ||
    (ctx.permissions ?? []).some((p) => ['mode', 'timing', 'control'].includes(p)),
  async run(ctx, args): Promise<ToolOutput> {
    const action = actionOf(args.kind);
    if (action && !mayPropose(ctx.config, action)) {
      throw new ToolError(
        `${args.kind} changes by the AI are switched off in AI control. Nothing was proposed.`
      );
    }
    const refusal = proposalRefusal(ctx, args.kind, args.action);
    if (refusal) throw new ToolError(refusal);
    if (args.kind === 'rule' ? args.code !== undefined : args.code === undefined) {
      throw new ToolError(
        args.kind === 'rule'
          ? 'An alert-rule change touches no junction; leave the code out.'
          : 'This kind of change needs the junction code.'
      );
    }

    const junction = args.code ? await requireJunction(ctx, args.code) : null;
    const safety = safetyCheck(args.action, ctx.config.limits);
    if (!safety.ok) {
      throw new ToolError(`The safety limits refuse this change: ${safety.text}`);
    }

    const junctionId = junction?.id ?? null;
    const key = `assistant:${junctionId ?? 'network'}:${args.kind}:${seedFrom(
      JSON.stringify(args.action)
    )}`;

    // An administrator reading the inbox sees who asked for it.
    const why = [...args.why];
    if (ctx.role !== 'ADMIN') {
      why.push(`Proposed via the assistant by ${await actorName(ctx.userId)}.`);
    }

    const suggestion = await InboxModel.upsertSuggestion({
      key,
      kind: args.kind,
      junctionIds: junctionId ? [junctionId] : [],
      title: args.title,
      why,
      // The model wrote this prose, so it cannot be keyed; the row says which
      // language it is in and the console tells the reader when that is not
      // the language they are reading in.
      analysisLanguage: detectLanguage(args.title, ...args.why),
      action: args.action,
      test: null,
      testReason: 'proposed in conversation; run a sandbox test to attach one',
      safety,
      confidence: 0.6,
      risk: riskFor(args.kind),
      source: 'assistant',
      expiresAt: null,
    });

    return {
      suggestionId: suggestion.id,
      status: suggestion.status,
      title: suggestion.title,
      junction: junction?.code ?? null,
      safety: safety.text,
      applied: false,
      note: 'Waiting in the Agent inbox for a person to approve. Nothing has changed.',
    };
  },
};

const draftWorkOrder: ToolDefinition = {
  name: 'draft_work_order',
  description:
    'Writes a draft work order for a field team and leaves it in the inbox. It creates no work order anywhere else; a person reads it, edits it and sends it.',
  schema: z
    .object({
      code: z.string().min(1).max(16),
      assigneeTeam: z.string().min(2).max(80),
      title: z.string().min(3).max(160),
      text: z.string().min(10).max(2000),
      why: z.array(z.string().min(1).max(300)).max(6).default([]),
    })
    .strict(),
  parameters: objectSchema(
    {
      code: { type: 'string', description: 'Junction code, for example T14.' },
      assigneeTeam: { type: 'string', description: 'The field team the draft is addressed to.' },
      title: { type: 'string' },
      text: { type: 'string', description: 'The body of the draft work order.' },
      why: { type: 'array', items: { type: 'string' }, description: 'The evidence behind it.' },
    },
    ['code', 'assigneeTeam', 'title', 'text']
  ),
  readOnly: false,
  group: 'ai',
  keywords: ['work order', 'draft', 'field team'],
  allowed: (ctx) => ctx.role === 'ADMIN' || (ctx.permissions ?? []).includes('control'),
  async run(ctx, args): Promise<ToolOutput> {
    if (!mayPropose(ctx.config, 'wo')) {
      throw new ToolError(
        'Work orders by the AI are switched off in AI control. No draft was written.'
      );
    }

    const junction = await requireJunction(ctx, args.code);
    const suggestion = await InboxModel.upsertSuggestion({
      key: `assistant:wo:${junction.id}:${seedFrom(`${args.assigneeTeam}:${args.text}`)}`,
      kind: 'wo',
      junctionIds: [junction.id],
      title: args.title,
      why: args.why.length > 0 ? args.why : ['Drafted in conversation'],
      // The model wrote this prose, so it cannot be keyed.
      analysisLanguage: detectLanguage(args.title, args.text, ...args.why),
      action: { assigneeTeam: args.assigneeTeam, text: args.text },
      test: null,
      testReason: 'a work order is not a signal change, so there is nothing to simulate',
      safety: {
        ok: true,
        text: 'A draft work order changes no signal timing; it is text for a person to send.',
      },
      confidence: 0.6,
      risk: 'low',
      source: 'assistant',
      expiresAt: null,
    });

    return {
      suggestionId: suggestion.id,
      status: suggestion.status,
      junction: junction.code,
      assigneeTeam: args.assigneeTeam,
      draft: args.text,
      note: 'A draft, waiting in the Agent inbox. No work order has been created.',
    };
  },
};

export const ACT_TOOLS: ToolDefinition[] = [runExperiment, proposeChange, draftWorkOrder];

/** What a proposal tool created, so the assistant can emit a proposal card. */
export function proposalFrom(output: ToolOutput): { id: string; title: string } | null {
  const id = output.suggestionId;
  if (typeof id !== 'string' && typeof id !== 'number') return null;
  return {
    id: String(id),
    title: typeof output.title === 'string' ? output.title : 'Proposal',
  };
}
