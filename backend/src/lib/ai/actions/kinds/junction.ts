import { z } from 'zod';
import pool from '../../../../config/db';
import { AiModel } from '../../../../models/ai.model';
import { junctionPhaseKinds, readJunctionPlanById } from '../../../../engine/sim/plan';
import { InboxModel } from '../../../../models/inbox.model';
import { alertEngine } from '../../../../engine/alertEngine';
import { simServer } from '../../../../engine/simServer';
import { TIMING_LIMITS } from '../../../../engine/sim/constants';
import { executeCommand, aiModeRefusal } from '../../../commands/service';
import { draftWorkOrder } from '../../../inbox/workOrder';
import { emergencyStop } from '../../emergencyStop';
import { cooldownRemaining, planSteps } from '../../safety';
import { findJunctionByCode } from '../../tools/lookup';
import { objectSchema } from '../../tools/types';
import { text } from '../../../i18n/text';
import { KEYS } from '../../../i18n/keys/cards';
import {
  auditMeta,
  fingerprint,
  type ActionActor,
  type ActionContext,
  type ActionDefinition,
  type ActionPreview,
  type Check,
  type DiffRow,
  type PreviewText,
} from '../types';

/**
 * The actions that touch a junction, an alert, an incident or the AI layer.
 *
 * A maintainer is offered only what their permissions allow: acknowledging an
 * alert is always on, a mode switch needs the mode permission, and timings stay
 * administrator work.
 */

const MODE_NAME: Record<string, string> = {
  fixed: 'Fixed',
  actuated: 'Adaptive',
  manual: 'Manual',
  ai: 'AI',
};

const adminOnly = (actor: ActionActor): boolean => actor.role === 'ADMIN';

/** A control mode as a card shows it: the name, or the id if we do not know it. */
function modeValue(mode: string): PreviewText {
  return text(KEYS.value.mode, MODE_NAME[mode] ?? mode, { mode });
}

/** A number of seconds as a card shows it. */
function secondsValue(seconds: number): PreviewText {
  return text(KEYS.value.seconds, `${seconds} s`, { seconds });
}

/**
 * The AI guard speaks English. A card shows the same refusal in the reader's
 * language, so the two sentences it can return are recognised and re-sent as
 * keyed texts; anything else is shown as it came.
 */
function aiRefusalCheck(refusal: string): PreviewText {
  if (refusal === 'This junction is outside the AI scope') {
    return text(KEYS.check.aiOutsideScope, refusal);
  }
  const max = /^Only (\d+) junctions may run in AI mode$/.exec(refusal);
  if (max) return text(KEYS.check.aiModeMax, refusal, { max: Number(max[1]) });
  return refusal;
}

async function junctionFor(ctx: ActionContext, code: string) {
  const junction = await findJunctionByCode(code);
  if (!junction) return null;
  if (ctx.junctionIds !== null && !ctx.junctionIds.includes(junction.id)) return null;
  return junction;
}

function minutesAgo(at: Date | string | null): number | null {
  if (!at) return null;
  return Math.round((Date.now() - new Date(at).getTime()) / 60_000);
}

/* --------------------------------------------------------------- set mode */

const setModeSchema = z
  .object({
    code: z.string().min(1).max(16),
    mode: z.enum(['fixed', 'actuated', 'manual', 'ai']),
  })
  .strict();

const setModeAction: ActionDefinition<typeof setModeSchema> = {
  kind: 'set_mode',
  level: 2,
  description:
    'Switches a junction to another control mode: fixed, actuated (adaptive), manual or ai. The person approving has to type the junction code.',
  schema: setModeSchema,
  parameters: objectSchema(
    {
      code: { type: 'string', description: 'Junction code, for example T14.' },
      mode: { type: 'string', enum: ['fixed', 'actuated', 'manual', 'ai'] },
    },
    ['code', 'mode']
  ),
  keywords: ['mode', 'switch', 'adaptive', 'fixed', 'actuated', 'manual', 'back to'],
  allowed: (actor) => actor.role === 'ADMIN' || actor.permissions.includes('mode'),

  async preview(ctx, params): Promise<ActionPreview> {
    const junction = await junctionFor(ctx, params.code);
    if (!junction) {
      return {
        title: text(KEYS.title.setMode, `Switch ${params.code} to ${MODE_NAME[params.mode]}`, {
          code: params.code,
          mode: params.mode,
        }),
        verb: text(KEYS.verb.switchMode, 'Switch mode'),
        typed: params.code.toUpperCase(),
        rows: [],
        checks: [
          {
            level: 'bad',
            text: text(KEYS.check.noJunction, `No junction "${params.code}" is available to you.`, {
              code: params.code,
            }),
          },
        ],
        undoable: false,
        fingerprint: fingerprint(params),
      };
    }

    const snapshot = simServer.snapshot(junction.id);
    const current = snapshot?.mode ?? 'fixed';
    const checks: Check[] = [];
    const last = await pool.query<{ action: string; at: Date; actor: string | null }>(
      `SELECT a.action, a.created_at AS at, u.username AS actor
         FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
        WHERE a.junction_id = $1 AND a.action = 'command.setMode'
        ORDER BY a.created_at DESC LIMIT 1`,
      [junction.id]
    );
    const change = last.rows[0];
    const since = minutesAgo(change?.at ?? null);

    checks.push({
      level: 'ok',
      text: text(
        KEYS.check.normalPath,
        'Goes through the normal command path: the current green finishes, then yellow and all-red.'
      ),
    });
    if (change && since !== null && since < 180 && current !== params.mode) {
      const who = change.actor ?? 'anonymous';
      checks.push({
        level: 'warn',
        text: text(
          KEYS.check.recentChange,
          `${change.actor ?? 'Someone'} set ${MODE_NAME[current] ?? current} mode ${
            since <= 0 ? 'just now' : `${since} min ago`
          }. Your switch is noted in the audit log so they see why.`,
          {
            who,
            mode: current,
            ago: since <= 0 ? 'just' : 'other',
            minutes: since <= 0 ? 0 : since,
          }
        ),
      });
    }
    if (params.mode === 'ai') {
      const refusal = await aiModeRefusal(junction.id, 'ai');
      if (refusal) checks.push({ level: 'bad', text: aiRefusalCheck(refusal) });
    }
    if (current === params.mode) {
      checks.push({
        level: 'warn',
        text: text(KEYS.check.alreadyThatMode, `${junction.code} is already in that mode.`, {
          code: junction.code,
        }),
      });
    }

    return {
      title: text(KEYS.title.setMode, `Switch ${junction.code} to ${MODE_NAME[params.mode]}`, {
        code: junction.code,
        mode: params.mode,
      }),
      verb: text(KEYS.verb.switchMode, 'Switch mode'),
      typed: junction.code,
      junction: junction.code,
      rows: [
        {
          label: text(KEYS.row.junctionMode, `${junction.code} mode`, { code: junction.code }),
          before: modeValue(current),
          after: modeValue(params.mode),
        },
      ],
      checks,
      undoable: current !== params.mode,
      doneNote: text(KEYS.done.recorded, 'Recorded in the audit log.'),
      fingerprint: fingerprint({ junction: junction.id, mode: current }),
    };
  },

  async execute(ctx, params) {
    const junction = await junctionFor(ctx, params.code);
    if (!junction) throw new Error(`No junction "${params.code}" is available to you.`);
    const before = simServer.snapshot(junction.id)?.mode ?? null;

    const refusal = params.mode === 'ai' ? await aiModeRefusal(junction.id, 'ai') : null;
    if (refusal) throw new Error(refusal);

    const result = await executeCommand({
      actorId: ctx.actor.id,
      actorRole: ctx.actor.role,
      junctionId: junction.id,
      action: 'setMode',
      command: { kind: 'setMode', mode: params.mode },
      ...auditMeta(ctx),
    });
    if (!result.ok) throw new Error(result.reason);

    return {
      result: { junction: junction.code, mode: params.mode },
      undo: before && before !== params.mode ? { code: junction.code, mode: before } : undefined,
    };
  },

  async undo(ctx, undo) {
    if (typeof undo.code !== 'string' || typeof undo.mode !== 'string') return;
    const junction = await junctionFor(ctx, undo.code);
    if (!junction) return;
    await executeCommand({
      actorId: ctx.actor.id,
      actorRole: ctx.actor.role,
      junctionId: junction.id,
      action: 'setMode',
      command: { kind: 'setMode', mode: undo.mode as 'fixed' | 'actuated' | 'manual' | 'ai' },
      ...auditMeta(ctx),
    });
  },
};

/* ------------------------------------------------------------- set timing */

const phasePatchSchema = z
  .object({
    idx: z.number().int().min(0).max(15),
    green: z.number().min(TIMING_LIMITS.range.min).max(TIMING_LIMITS.thru.max).optional(),
    minGreen: z.number().min(TIMING_LIMITS.range.min).max(TIMING_LIMITS.range.max).optional(),
    maxGreen: z.number().min(TIMING_LIMITS.range.min).max(TIMING_LIMITS.range.max).optional(),
  })
  .strict();

const setTimingSchema = z
  .object({
    code: z.string().min(1).max(16),
    yellow: z.number().min(TIMING_LIMITS.yellow.min).max(TIMING_LIMITS.yellow.max).optional(),
    allred: z.number().min(TIMING_LIMITS.allred.min).max(TIMING_LIMITS.allred.max).optional(),
    /** The phases this change names; every other phase keeps its values. */
    phases: z.array(phasePatchSchema).max(8).optional(),
  })
  .strict();

type PhasePatch = z.infer<typeof phasePatchSchema>;

const TIMING_FIELDS = ['green', 'minGreen', 'maxGreen'] as const;
type TimingField = (typeof TIMING_FIELDS)[number];

const FIELD_NAME: Record<TimingField, string> = {
  green: 'Fixed green',
  minGreen: 'Shortest green',
  maxGreen: 'Longest green',
};

/** The first step of a change, which is all an approval applies at once. */
function firstStep(from: number, target: number, stepPct: number): { now: number; more: number } {
  const steps = planSteps(from, target, stepPct);
  if (steps.length === 0) return { now: from, more: 0 };
  return { now: Math.round(steps[0] * 10) / 10, more: steps.length - 1 };
}

const setTimingAction: ActionDefinition<typeof setTimingSchema> = {
  kind: 'set_timing',
  level: 1,
  description:
    'Changes a junction’s timing plan within the safety limits: each phase’s fixed green, and the shortest and longest green adaptive control may give it. Yellow and all-red are per junction. A large change is applied in steps, the first now and the rest after the cooldown.',
  schema: setTimingSchema,
  parameters: objectSchema(
    {
      code: { type: 'string', description: 'Junction code, for example T14.' },
      yellow: { type: 'number', description: 'Seconds of yellow after every green, 3–6.' },
      allred: { type: 'number', description: 'Seconds of all-red before the next phase, 1–4.' },
      phases: {
        type: 'array',
        description: 'The phases this change names, by index.',
        items: {
          type: 'object',
          properties: {
            idx: { type: 'number', description: 'Phase index, starting at 0.' },
            green: { type: 'number', description: 'Fixed-mode green in seconds.' },
            minGreen: { type: 'number', description: 'Shortest green adaptive control may give.' },
            maxGreen: { type: 'number', description: 'Longest green adaptive control may give.' },
          },
          required: ['idx'],
        },
      },
    },
    ['code']
  ),
  keywords: ['timing', 'green', 'phase', 'seconds', 'max green', 'min green', 'cycle', 'plan'],
  allowed: adminOnly,

  async preview(ctx, params): Promise<ActionPreview> {
    const junction = await junctionFor(ctx, params.code);
    if (!junction) {
      return {
        title: text(KEYS.title.setTiming, `Change ${params.code}'s timing`, { code: params.code }),
        verb: text(KEYS.verb.approve, 'Approve'),
        rows: [],
        checks: [
          {
            level: 'bad',
            text: text(KEYS.check.noJunction, `No junction "${params.code}" is available to you.`, {
              code: params.code,
            }),
          },
        ],
        undoable: false,
        fingerprint: fingerprint(params),
      };
    }

    const limits = ctx.config.limits;
    const live = simServer.plan(junction.id);
    const plan = live ?? (await readJunctionPlanById(junction.id));
    const kinds = await junctionPhaseKinds(junction.id);

    const rows: DiffRow[] = [];
    const checks: Check[] = [];
    let stepped = false;

    for (const phase of params.phases ?? []) {
      const kind = kinds[phase.idx];
      if (!kind) {
        checks.push({
          level: 'bad',
          text: text(KEYS.check.noPhase, `${junction.code} has no phase ${phase.idx + 1}.`, {
            code: junction.code,
            phase: phase.idx + 1,
          }),
        });
        continue;
      }
      for (const field of TIMING_FIELDS) {
        const target = phase[field];
        if (target === undefined) continue;
        const from =
          field === 'green'
            ? plan.greens[phase.idx]
            : field === 'minGreen'
              ? plan.minGreens[phase.idx]
              : plan.maxGreens[phase.idx];
        const range =
          field === 'green'
            ? [TIMING_LIMITS[kind].min, TIMING_LIMITS[kind].max]
            : [TIMING_LIMITS.range.min, TIMING_LIMITS.range.max];
        const name = `${FIELD_NAME[field]}, P${phase.idx + 1}`;
        const label = text(KEYS.row.timing, name, { param: `${field}:${phase.idx}` });

        if (target < range[0] || target > range[1]) {
          checks.push({
            level: 'bad',
            text: text(
              KEYS.check.outsideLimits,
              `${name} ${target} s is outside the safety limits (${range[0]}–${range[1]} s).`,
              { param: field, seconds: target, min: range[0], max: range[1] }
            ),
          });
          rows.push({ label, before: secondsValue(from), after: secondsValue(target) });
          continue;
        }

        const step = firstStep(from, target, limits.stepPct);
        if (step.more > 0) stepped = true;
        rows.push({
          label,
          before: secondsValue(from),
          after:
            step.more > 0
              ? text(
                  KEYS.value.secondsSteps,
                  `${step.now} s now, then ${step.more} more step${step.more === 1 ? '' : 's'}`,
                  { seconds: step.now, count: step.more }
                )
              : secondsValue(target),
        });
      }

      const min = phase.minGreen ?? plan.minGreens[phase.idx];
      const max = phase.maxGreen ?? plan.maxGreens[phase.idx];
      if (min >= max) {
        checks.push({
          level: 'bad',
          text: text(
            KEYS.check.shortestLonger,
            `P${phase.idx + 1}: the shortest green cannot be longer than the longest.`
          ),
        });
      }
    }

    for (const field of ['yellow', 'allred'] as const) {
      const target = params[field];
      if (target === undefined) continue;
      const from = plan[field];
      const range = TIMING_LIMITS[field];
      const name = field === 'yellow' ? 'Yellow' : 'All-red';
      const label = text(KEYS.row.timing, name, { param: field });
      if (target < range.min || target > range.max) {
        checks.push({
          level: 'bad',
          text: text(
            KEYS.check.outsideLimits,
            `${name} ${target} s is outside the safety limits (${range.min}–${range.max} s).`,
            { param: field, seconds: target, min: range.min, max: range.max }
          ),
        });
      }
      rows.push({ label, before: secondsValue(from), after: secondsValue(target) });
    }

    if (rows.length === 0) {
      checks.push({
        level: 'warn',
        text: text(KEYS.check.nothingChanges, 'Nothing would change.'),
      });
    }
    if (stepped) {
      checks.push({
        level: 'warn',
        text: text(
          KEYS.check.largeChange,
          `The change is larger than ${limits.stepPct}% of the current value, so only the first step is applied now.`,
          { percent: limits.stepPct }
        ),
      });
    }

    const wait = cooldownRemaining(await AiModel.lastAppliedAt(junction.id), limits.cooldownMin);
    if (wait > 0) {
      const minutes = Math.ceil(wait);
      checks.push({
        level: 'bad',
        text: text(
          KEYS.check.cooldown,
          `${junction.code} was changed ${minutes} min ago; the cooldown is ${limits.cooldownMin} min.`,
          { code: junction.code, minutes, cooldown: limits.cooldownMin }
        ),
      });
    }
    if (checks.length === 0) {
      checks.push({
        level: 'ok',
        text: text(KEYS.check.insideLimits, 'Inside the safety limits.'),
      });
    }

    return {
      title: text(KEYS.title.setTiming, `Change ${junction.code}'s timing`, {
        code: junction.code,
      }),
      verb: text(KEYS.verb.approve, 'Approve'),
      junction: junction.code,
      rows,
      checks,
      undoable: true,
      doneNote: text(KEYS.done.recorded, 'Recorded in the audit log.'),
      fingerprint: fingerprint({ junction: junction.id, plan }),
    };
  },

  async execute(ctx, params) {
    const junction = await junctionFor(ctx, params.code);
    if (!junction) throw new Error(`No junction "${params.code}" is available to you.`);

    const limits = ctx.config.limits;
    const plan = simServer.plan(junction.id) ?? (await readJunctionPlanById(junction.id));

    const wait = cooldownRemaining(await AiModel.lastAppliedAt(junction.id), limits.cooldownMin);
    if (wait > 0)
      throw new Error(`${junction.code} is still in its ${limits.cooldownMin} min cooldown.`);

    // Only the first step of each change is applied now.
    const phases: PhasePatch[] = [];
    for (const phase of params.phases ?? []) {
      const step: PhasePatch = { idx: phase.idx };
      for (const field of TIMING_FIELDS) {
        const target = phase[field];
        if (target === undefined) continue;
        const from =
          field === 'green'
            ? plan.greens[phase.idx]
            : field === 'minGreen'
              ? plan.minGreens[phase.idx]
              : plan.maxGreens[phase.idx];
        const first = firstStep(from, target, limits.stepPct);
        if (first.now !== from) step[field] = first.now;
      }
      if (Object.keys(step).length > 1) phases.push(step);
    }

    const before = {
      yellow: plan.yellow,
      allred: plan.allred,
      phases: (params.phases ?? []).map((phase) => ({
        idx: phase.idx,
        green: plan.greens[phase.idx],
        minGreen: plan.minGreens[phase.idx],
        maxGreen: plan.maxGreens[phase.idx],
      })),
    };

    if (phases.length === 0 && params.yellow === undefined && params.allred === undefined) {
      return {
        result: { junction: junction.code, applied: {} },
        undo: { code: junction.code, before },
      };
    }

    const result = await executeCommand({
      actorId: ctx.actor.id,
      actorRole: ctx.actor.role,
      junctionId: junction.id,
      action: 'setTiming',
      command: {
        kind: 'setTiming',
        ...(params.yellow !== undefined ? { yellow: params.yellow } : {}),
        ...(params.allred !== undefined ? { allred: params.allred } : {}),
        ...(phases.length > 0 ? { phases } : {}),
      },
      ...auditMeta(ctx),
    });
    if (!result.ok) throw new Error(result.reason);

    return {
      result: {
        junction: junction.code,
        applied: { phases, yellow: params.yellow, allred: params.allred },
      },
      undo: { code: junction.code, before },
    };
  },

  async undo(ctx, undo) {
    if (typeof undo.code !== 'string') return;
    const junction = await junctionFor(ctx, undo.code);
    if (!junction) return;
    const before = undo.before as
      | {
          yellow?: number;
          allred?: number;
          phases?: Array<{ idx: number; green?: number; minGreen?: number; maxGreen?: number }>;
        }
      | undefined;
    if (!before) return;

    await executeCommand({
      actorId: ctx.actor.id,
      actorRole: ctx.actor.role,
      junctionId: junction.id,
      action: 'setTiming',
      command: {
        kind: 'setTiming',
        ...(before.yellow !== undefined ? { yellow: before.yellow } : {}),
        ...(before.allred !== undefined ? { allred: before.allred } : {}),
        ...(before.phases ? { phases: before.phases } : {}),
      },
      ...auditMeta(ctx),
    });
  },
};

/* ------------------------------------------------------------ acknowledge */

const acknowledgeSchema = z
  .object({
    alertId: z.coerce.number().int().positive(),
    note: z.string().max(500).nullable().default(null),
  })
  .strict();

const acknowledgeAction: ActionDefinition<typeof acknowledgeSchema> = {
  kind: 'acknowledge_alert',
  level: 1,
  description: 'Acknowledges an alert at a junction the caller covers, with an optional note.',
  schema: acknowledgeSchema,
  parameters: objectSchema(
    {
      alertId: { type: 'integer', description: 'The alert id, from list_alerts.' },
      note: { type: 'string', description: 'What was found, in a few words.' },
    },
    ['alertId']
  ),
  keywords: ['acknowledge', 'ack', 'alert', 'dismiss', 'seen'],
  allowed: () => true,

  async preview(ctx, params): Promise<ActionPreview> {
    const alert = await alertEngine.findById(String(params.alertId));
    const inScope =
      alert && (ctx.junctionIds === null || ctx.junctionIds.includes(alert.junction_id));
    if (!alert || !inScope) {
      return {
        title: text(KEYS.title.acknowledge, 'Acknowledge an alert'),
        verb: text(KEYS.verb.acknowledge, 'Acknowledge'),
        rows: [],
        checks: [
          {
            level: 'bad',
            text: text(KEYS.check.alertUnavailable, 'That alert is not available to you.'),
          },
        ],
        undoable: false,
        fingerprint: fingerprint(params),
      };
    }

    const checks: Check[] = [];
    if (alert.state !== 'open') {
      checks.push({
        level: 'bad',
        text: text(KEYS.check.alertAlready, `That alert is already ${alert.state}.`, {
          state: alert.state,
        }),
      });
    } else {
      checks.push({
        level: 'ok',
        text: text(
          KEYS.check.alertKept,
          'It stops asking for attention; the alert itself is kept.'
        ),
      });
    }
    if (alert.muted || alert.incident_id) {
      checks.push({
        level: 'warn',
        text: text(
          KEYS.check.partOfIncident,
          'This alert is part of a wider incident, so acknowledging it does not close that.'
        ),
      });
    }

    return {
      title: text(KEYS.title.acknowledge, 'Acknowledge an alert'),
      verb: text(KEYS.verb.acknowledge, 'Acknowledge'),
      rows: [
        {
          label: text(KEYS.row.alert, 'Alert'),
          before: alert.title,
          after: text(KEYS.value.acknowledged, 'Acknowledged'),
        },
        ...(params.note
          ? [{ label: text(KEYS.row.note, 'Note'), before: '—', after: params.note }]
          : []),
      ],
      checks,
      undoable: false,
      doneNote: text(KEYS.done.recorded, 'Recorded in the audit log.'),
      fingerprint: fingerprint({ alert: alert.id, state: alert.state }),
    };
  },

  async execute(ctx, params) {
    const alert = await alertEngine.findById(String(params.alertId));
    const inScope =
      alert && (ctx.junctionIds === null || ctx.junctionIds.includes(alert.junction_id));
    if (!alert || !inScope) throw new Error('That alert is not available to you.');

    const result = await alertEngine.acknowledge(String(params.alertId), ctx.actor.id, params.note);
    if (!result.ok) throw new Error(result.reason);
    return { result: { alertId: alert.id } };
  },
};

/* ----------------------------------------------------------- work order */

const workOrderSchema = z
  .object({
    incidentId: z.coerce.number().int().positive(),
    assigneeTeam: z.string().trim().min(2).max(80),
    text: z.string().trim().min(10).max(2000),
  })
  .strict();

const workOrderAction: ActionDefinition<typeof workOrderSchema> = {
  kind: 'create_work_order',
  level: 1,
  description:
    'Writes a work order for a field team from an incident. It lands in the Agent inbox as a draft; a person sends it.',
  schema: workOrderSchema,
  parameters: objectSchema(
    {
      incidentId: { type: 'integer', description: 'The incident id, from list_incidents.' },
      assigneeTeam: { type: 'string', description: 'The field team the order is addressed to.' },
      text: { type: 'string', description: 'The body of the work order.' },
    },
    ['incidentId', 'assigneeTeam', 'text']
  ),
  keywords: ['work order', 'workorder', 'field', 'team', 'draft', 'incident'],
  allowed: adminOnly,

  async preview(_ctx, params): Promise<ActionPreview> {
    const incident = await InboxModel.getIncident(String(params.incidentId));
    if (!incident) {
      return {
        title: text(KEYS.title.workOrder, 'Draft a work order'),
        verb: text(KEYS.verb.createWorkOrder, 'Create work order'),
        rows: [],
        checks: [
          { level: 'bad', text: text(KEYS.check.incidentGone, 'That incident no longer exists.') },
        ],
        undoable: false,
        fingerprint: fingerprint(params),
      };
    }
    return {
      title: text(KEYS.title.workOrder, 'Draft a work order'),
      verb: text(KEYS.verb.createWorkOrder, 'Create work order'),
      rows: [
        {
          label: text(KEYS.row.incident, 'Incident'),
          before: incident.title,
          after: text(KEYS.value.workOrderDrafted, 'Work order drafted'),
        },
        { label: text(KEYS.row.team, 'Team'), before: '—', after: params.assigneeTeam },
      ],
      checks: [
        {
          level: 'ok',
          text: text(
            KEYS.check.inboxDraft,
            'It goes to the Agent inbox as a draft. Nothing is sent to the field team.'
          ),
        },
      ],
      undoable: false,
      doneNote: text(KEYS.done.waitingInbox, 'Waiting in the Agent inbox.'),
      fingerprint: fingerprint({ incident: incident.id, ...params }),
    };
  },

  async execute(ctx, params) {
    const suggestion = await draftWorkOrder(
      ctx.actor,
      String(params.incidentId),
      { assigneeTeam: params.assigneeTeam, text: params.text },
      auditMeta(ctx)
    );
    return { result: { suggestionId: suggestion.id } };
  },
};

/* --------------------------------------------------------- emergency stop */

const stopSchema = z.object({}).strict();

const emergencyStopAction: ActionDefinition<typeof stopSchema> = {
  kind: 'emergency_stop',
  level: 2,
  description:
    'The emergency stop: turns the AI’s autonomy off and puts every parameter the AI changed back. Junctions keep running adaptively.',
  schema: stopSchema,
  parameters: objectSchema({}),
  keywords: ['emergency', 'stop', 'halt', 'kill switch', 'revert'],
  allowed: adminOnly,

  async preview(): Promise<ActionPreview> {
    const open = await AiModel.openApplied();
    const junctions = [...new Set(open.map((row) => row.junction_id))];
    const count = junctions.length;
    return {
      title: text(KEYS.title.stop, 'Emergency stop'),
      verb: text(KEYS.verb.stopAi, 'Stop the AI'),
      typed: 'stop',
      rows: [
        {
          label: text(KEYS.row.autonomy, 'Autonomy'),
          before: text(KEYS.value.on, 'On'),
          after: text(KEYS.value.off, 'Off'),
        },
        {
          label: text(KEYS.row.aiChanges, 'AI changes'),
          before: String(open.length),
          after: text(KEYS.value.reverted, 'Reverted'),
        },
      ],
      checks: [
        {
          level: 'ok',
          text: text(
            KEYS.check.everythingReverts,
            `Every AI-applied parameter goes back, across ${count} junction${count === 1 ? '' : 's'}.`,
            { count }
          ),
        },
        {
          level: 'warn',
          text: text(
            KEYS.check.junctionsKeepRunning,
            'Junctions keep running adaptively: the stop removes the AI’s influence, it does not stop the signals.'
          ),
        },
      ],
      undoable: false,
      doneNote: text(KEYS.done.recorded, 'Recorded in the audit log.'),
      fingerprint: fingerprint({ open: open.length, junctions }),
    };
  },

  async execute(ctx) {
    const result = await emergencyStop({ id: ctx.actor.id, role: ctx.actor.role });
    return { result: { reverted: result.reverted, junctions: result.junctions } };
  },
};

export const JUNCTION_ACTIONS: ActionDefinition[] = [
  setModeAction,
  setTimingAction,
  acknowledgeAction,
  workOrderAction,
  emergencyStopAction,
];
