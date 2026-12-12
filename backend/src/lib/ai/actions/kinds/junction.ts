import { z } from 'zod';
import pool from '../../../../config/db';
import { AiModel } from '../../../../models/ai.model';
import { InboxModel } from '../../../../models/inbox.model';
import { alertEngine } from '../../../../engine/alertEngine';
import { simServer } from '../../../../engine/simServer';
import { executeCommand, aiModeRefusal } from '../../../commands/service';
import { draftWorkOrder } from '../../../inbox/workOrder';
import { emergencyStop } from '../../emergencyStop';
import { findJunctionByCode } from '../../tools/lookup';
import { objectSchema } from '../../tools/types';
import { text } from '../../../i18n/text';
import { KEYS } from '../../../i18n/keys/cards';
import { policyRefusal, scopeRefusal } from '../policy';
import { incidentActionRefusal, incidentRefusalText } from '../../../inbox/incidentAccess';
import {
  auditMeta,
  fingerprint,
  type ActionActor,
  type ActionContext,
  type ActionDefinition,
  type ActionPreview,
  type Check,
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
    const title = text(KEYS.title.setMode, `Switch ${params.code} to ${MODE_NAME[params.mode]}`, {
      code: params.code,
      mode: params.mode,
    });
    const refusal = (checks: Check[]): ActionPreview => ({
      title,
      verb: text(KEYS.verb.switchMode, 'Switch mode'),
      typed: params.code.toUpperCase(),
      rows: [],
      checks,
      undoable: false,
      fingerprint: fingerprint(params),
    });

    const off = policyRefusal(ctx, 'set_mode');
    if (off) return refusal([off]);

    const junction = await junctionFor(ctx, params.code);
    if (!junction) {
      return refusal([
        {
          level: 'bad',
          text: text(KEYS.check.noJunction, `No junction "${params.code}" is available to you.`, {
            code: params.code,
          }),
        },
      ]);
    }
    const outside = scopeRefusal(ctx, [junction.id]);
    if (outside) return refusal([outside]);

    // Holding a junction by hand is its own permission: an account that may
    // switch modes but not hold phases could not operate it once it was held.
    if (
      params.mode === 'manual' &&
      ctx.actor.role !== 'ADMIN' &&
      !ctx.actor.permissions.includes('manual')
    ) {
      return refusal([
        {
          level: 'bad',
          text: text(
            KEYS.check.needsManual,
            'Switching to manual needs the manual control permission.'
          ),
        },
      ]);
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
  // A maintainer who may take control of a junction may also ask for a work
  // order on what happened there; the card checks the zones.
  allowed: (actor) => actor.role === 'ADMIN' || actor.permissions.includes('control'),

  async preview(ctx, params): Promise<ActionPreview> {
    const off = policyRefusal(ctx, 'create_work_order');
    if (off) {
      return {
        title: text(KEYS.title.workOrder, 'Draft a work order'),
        verb: text(KEYS.verb.createWorkOrder, 'Create work order'),
        rows: [],
        checks: [off],
        undoable: false,
        fingerprint: fingerprint(params),
      };
    }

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
    const outside = scopeRefusal(ctx, incident.junction_ids);
    if (outside) {
      return {
        title: text(KEYS.title.workOrder, 'Draft a work order'),
        verb: text(KEYS.verb.createWorkOrder, 'Create work order'),
        rows: [],
        checks: [outside],
        undoable: false,
        fingerprint: fingerprint(params),
      };
    }

    // The same rule the inbox's own button follows.
    const refusal = await incidentActionRefusal(ctx.actor, incident);
    if (refusal) {
      const key =
        refusal === 'needs-control'
          ? KEYS.check.needsControl
          : refusal === 'network-wide'
            ? KEYS.check.networkWide
            : KEYS.check.incidentOutsideZones;
      return {
        title: text(KEYS.title.workOrder, 'Draft a work order'),
        verb: text(KEYS.verb.createWorkOrder, 'Create work order'),
        rows: [],
        checks: [{ level: 'bad', text: text(key, incidentRefusalText(refusal)) }],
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
  acknowledgeAction,
  workOrderAction,
  emergencyStopAction,
];
