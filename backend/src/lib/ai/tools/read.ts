import { z } from 'zod';
import pool from '../../../config/db';
import { AnalyticsModel } from '../../../models/analytics.model';
import { HistoryModel } from '../../../models/history.model';
import { InboxModel } from '../../../models/inbox.model';
import { JunctionModel, type JunctionDef } from '../../../models/junction.model';
import { readJunctionPlanById } from '../../../engine/sim/plan';
import { alertEngine } from '../../../engine/alertEngine';
import { simServer } from '../../../engine/simServer';
import { CAPACITY_WAIT, estimate, type Estimate, type PlanValues } from '../../timing/estimate';
import { timingHistory, timingView } from '../../timing/service';
import { phaseLabel } from '../../i18n/phase';
import { suggestFor, type Suggestion } from '../../timing/suggest';
import { requireJunction } from './lookup';
import {
  ToolError,
  objectSchema,
  type ToolContext,
  type ToolDefinition,
  type ToolOutput,
} from './types';

/**
 * The tools that only read.
 *
 * Every one of them is scoped to the caller's junctions, and every one returns
 * compact JSON — the model pays for the tokens, so a tool result is a summary
 * with the numbers in it rather than a dump of rows.
 */

const WINDOW_MINUTES: Record<string, number> = { '1h': 60, '6h': 360, '24h': 1440, '7d': 10080 };

function round(value: unknown, digits = 1): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

function filterFor(ctx: ToolContext, minutes: number, junctionId: string | null = null) {
  const to = new Date();
  return {
    from: new Date(to.getTime() - minutes * 60_000),
    to,
    junctionId,
    modes: null,
    junctionIds: junctionId ? null : ctx.junctionIds,
  };
}

const networkSummary: ToolDefinition = {
  name: 'get_network_summary',
  description:
    'The state of the whole network the caller can see: how many junctions are in each control mode, the average wait over the last 15 minutes, what is queued now, open alerts, open incidents and suggestions waiting for a decision.',
  schema: z.object({}).strict(),
  parameters: objectSchema({}),
  readOnly: true,
  group: 'core',
  keywords: ['status', 'network', 'summary', 'overview', 'how is', 'what needs'],
  async run(ctx): Promise<ToolOutput> {
    const live = simServer.networkStatus();
    const visible = live.filter((s) => ctx.junctionIds === null || ctx.junctionIds.includes(s.id));
    const [kpis, alerts, incidents, suggestions] = await Promise.all([
      AnalyticsModel.kpis(filterFor(ctx, 15)),
      alertEngine.list({ junctionIds: ctx.junctionIds, state: 'open' }),
      InboxModel.listIncidents(ctx.junctionIds, 50),
      InboxModel.listSuggestions(ctx.junctionIds, 50, ['pending']),
    ]);

    const byMode: Record<string, number> = {};
    for (const junction of visible) byMode[junction.mode] = (byMode[junction.mode] ?? 0) + 1;

    return {
      junctions: visible.length,
      byMode,
      avgWaitS: round(kpis.avgWait),
      queuedNow: visible.reduce((sum, j) => sum + j.queues.reduce((a, b) => a + b, 0), 0),
      served15m: round(kpis.served, 0),
      openAlerts: alerts.length,
      mutedAlerts: alerts.filter((a) => a.muted).length,
      openIncidents: incidents.filter((i) => i.status === 'open').length,
      pendingSuggestions: suggestions.length,
    };
  },
};

const junctionState: ToolDefinition = {
  name: 'get_junction_state',
  description:
    'Everything about one junction right now: its control mode, the phase it is in, the queue on each approach, its timings, its average wait over the last 15 minutes and over the last day, its open alerts, any suggestion waiting for a decision, and the last thing an operator changed there.',
  schema: z.object({ code: z.string().min(1).max(16) }).strict(),
  parameters: objectSchema(
    { code: { type: 'string', description: 'Junction code, for example T14.' } },
    ['code']
  ),
  readOnly: true,
  group: 'junctions',
  keywords: ['junction', 't1', 'queue', 'phase', 'mode', 'slow', 'why'],
  async run(ctx, args): Promise<ToolOutput> {
    const junction = await requireJunction(ctx, args.code);
    const snapshot = simServer.snapshot(junction.id);
    if (!snapshot) throw new ToolError(`${junction.code} is not running.`);

    const def = await JunctionModel.getById(junction.id);
    const [stored, live, recent, day, alerts, suggestions, lastChange, flows] = await Promise.all([
      readJunctionPlanById(junction.id),
      simServer.plan(junction.id),
      AnalyticsModel.kpis(filterFor(ctx, 15, junction.id)),
      AnalyticsModel.kpis(filterFor(ctx, 1440, junction.id)),
      alertEngine.list({ junctionIds: [junction.id], state: 'open' }),
      InboxModel.listSuggestions([junction.id], 10, ['pending']),
      pool.query<{ action: string; at: Date; actor: string | null }>(
        `SELECT a.action, a.created_at AS at, u.username AS actor
           FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
          WHERE a.junction_id = $1 AND a.action LIKE 'command.%'
          ORDER BY a.created_at DESC LIMIT 1`,
        [junction.id]
      ),
      def ? suggestFor(def) : Promise.resolve(null),
    ]);

    const change = lastChange.rows[0];
    const plan = live ?? stored;
    const summary = flows ? estimateOf(plan, flows) : null;

    return {
      code: junction.code,
      name: junction.name,
      mode: snapshot.mode,
      phase: snapshot.phase,
      interval: snapshot.interval,
      queuesByApproach: snapshot.queues,
      totalQueue: snapshot.queues.reduce((a, b) => a + b, 0),
      timing: {
        yellow: stored.yellow,
        allred: stored.allred,
        cycleS: summary?.cycle ?? null,
        busiestPhase: summary
          ? { phase: `P${summary.worst.idx + 1}`, loadPct: Math.round(summary.worst.load * 100) }
          : null,
        // The plan in force, which is what the controller is running; a plan
        // saved since the last cycle is on its way in.
        phases: plan.greens.map((green, idx) => ({
          phase: idx + 1,
          green,
          limits: [plan.minGreens[idx], plan.maxGreens[idx]],
          aiRange: [plan.aiMin[idx], plan.aiMax[idx]],
        })),
      },
      wait15m: round(recent.avgWait),
      wait24h: round(day.avgWait),
      p95Queue24h: round(day.p95Queue, 0),
      openAlerts: alerts.slice(0, 5).map((a) => ({
        rule: a.rule,
        severity: a.severity,
        title: a.title,
        openedAt: a.opened_at,
      })),
      pendingSuggestions: suggestions.map((s) => ({ id: s.id, kind: s.kind, title: s.title })),
      lastOperatorChange: change
        ? {
            action: change.action.replace('command.', ''),
            at: change.at.toISOString(),
            by: change.actor,
          }
        : null,
    };
  },
};

const history: ToolDefinition = {
  name: 'get_history',
  description:
    'What happened at one junction over a period: the alerts and controller events in it, and the average wait and queue across it. Use it to explain a change or an incident.',
  schema: z
    .object({
      code: z.string().min(1).max(16),
      minutes: z.number().int().min(5).max(10080).default(60),
    })
    .strict(),
  parameters: objectSchema(
    {
      code: { type: 'string', description: 'Junction code, for example T14.' },
      minutes: {
        type: 'integer',
        minimum: 5,
        maximum: 10080,
        default: 60,
        description: 'How far back to look, in minutes.',
      },
    },
    ['code']
  ),
  readOnly: true,
  group: 'analytics',
  keywords: ['history', 'happened', 'explain', 'incident', 'earlier'],
  async run(ctx, args): Promise<ToolOutput> {
    const junction = await requireJunction(ctx, args.code);
    const to = new Date();
    const from = new Date(to.getTime() - args.minutes * 60_000);

    const [events, kpis] = await Promise.all([
      HistoryModel.events({ junctionId: junction.id, from, to, limit: 25 }),
      AnalyticsModel.kpis(filterFor(ctx, args.minutes, junction.id)),
    ]);

    return {
      code: junction.code,
      from: from.toISOString(),
      to: to.toISOString(),
      avgWaitS: round(kpis.avgWait),
      avgQueue: round(kpis.avgQueue),
      p95Queue: round(kpis.p95Queue, 0),
      events: events.map((event) => ({
        at: event.at,
        kind: event.kind,
        severity: event.severity,
        title: event.title,
        detail: event.detail,
      })),
    };
  },
};

const analytics: ToolDefinition = {
  name: 'get_analytics',
  description:
    'Figures over a window: "network" for the headline numbers, "junctions" for the ranking by average wait, "modes" for the wait percentiles of each control mode.',
  schema: z
    .object({
      window: z.enum(['1h', '6h', '24h', '7d']).default('24h'),
      by: z.enum(['network', 'junctions', 'modes']).default('network'),
    })
    .strict(),
  parameters: objectSchema({
    window: {
      type: 'string',
      enum: ['1h', '6h', '24h', '7d'],
      default: '24h',
      description: 'How far back to look.',
    },
    by: {
      type: 'string',
      enum: ['network', 'junctions', 'modes'],
      default: 'network',
      description:
        'network = headline figures, junctions = ranking by wait, modes = wait per control mode.',
    },
  }),
  readOnly: true,
  group: 'analytics',
  keywords: ['analytics', 'trend', 'average', 'wait', 'ranking', 'worst', 'best', 'compare'],
  async run(ctx, args): Promise<ToolOutput> {
    const filter = filterFor(ctx, WINDOW_MINUTES[args.window]);

    if (args.by === 'junctions') {
      const rows = await AnalyticsModel.junctions(filter);
      const visible = rows
        .filter((row) => ctx.junctionIds === null || ctx.junctionIds.includes(row.junctionId))
        .sort((a, b) => b.avgWait - a.avgWait)
        .slice(0, 10);
      return {
        window: args.window,
        junctions: visible.map((row) => ({
          code: row.code,
          name: row.name,
          avgWaitS: round(row.avgWait),
          p95Queue: round(row.p95Queue, 0),
        })),
      };
    }

    if (args.by === 'modes') {
      const { modeWait } = await AnalyticsModel.distributions(filter);
      return {
        window: args.window,
        modes: modeWait.map((row) => ({
          mode: row.mode,
          samples: row.samples,
          p50: round(row.p50),
          p90: round(row.p90),
        })),
      };
    }

    const kpis = await AnalyticsModel.kpis(filter);
    return {
      window: args.window,
      avgWaitS: round(kpis.avgWait),
      avgQueue: round(kpis.avgQueue),
      p95Queue: round(kpis.p95Queue, 0),
      peakQueue: round(kpis.peakQueue, 0),
      served: round(kpis.served, 0),
      samples: kpis.samples,
    };
  },
};

const alerts: ToolDefinition = {
  name: 'list_alerts',
  description:
    'Alerts, newest first, optionally for one junction or one state. Muted alerts are those the agent has folded into an incident and are left out unless asked for. Every alert carries a noise flag: true means the agent has already grouped it into an incident, so it is not evidence of a fault at that junction.',
  schema: z
    .object({
      junctionCode: z.string().min(1).max(16).optional(),
      state: z.enum(['open', 'acknowledged', 'resolved']).optional(),
      includeMuted: z.boolean().default(false),
      limit: z.number().int().min(1).max(50).default(20),
    })
    .strict(),
  parameters: objectSchema({
    junctionCode: { type: 'string', description: 'Only alerts at this junction.' },
    state: { type: 'string', enum: ['open', 'acknowledged', 'resolved'] },
    includeMuted: {
      type: 'boolean',
      default: false,
      description: 'Include alerts the agent has folded into an incident.',
    },
    limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
  }),
  readOnly: true,
  group: 'core',
  keywords: ['alert', 'alerts', 'attention', 'open'],
  async run(ctx, args): Promise<ToolOutput> {
    const junctionIds = args.junctionCode
      ? [(await requireJunction(ctx, args.junctionCode)).id]
      : ctx.junctionIds;

    const rows = await alertEngine.list({ junctionIds, state: args.state });
    const kept = args.includeMuted ? rows : rows.filter((row) => !row.muted);

    return {
      total: kept.length,
      /** How many alerts the agent has muted as part of a wider pattern. */
      mutedCount: rows.filter((row) => row.muted).length,
      alerts: kept.slice(0, args.limit).map((row) => ({
        id: row.id,
        junctionId: row.junction_id,
        rule: row.rule,
        severity: row.severity,
        title: row.title,
        state: row.state,
        muted: row.muted,
        /**
         * True when the agent has already grouped this alert into an incident.
         * A noisy alert is not evidence of a fault at its junction, and the
         * answer should say so rather than treating it as a cause.
         */
        noise: row.muted || row.incident_id !== null,
        incidentId: row.incident_id,
        openedAt: row.opened_at,
      })),
    };
  },
};

const incidents: ToolDefinition = {
  name: 'list_incidents',
  description:
    'Incidents the agent has grouped: what it thinks is happening, which junctions and rules are involved, and how confident it is. A noise incident is the network-wide flapping pattern, whose alerts say nothing about any one junction.',
  schema: z
    .object({
      status: z.enum(['open', 'resolved', 'closed']).optional(),
      limit: z.number().int().min(1).max(50).default(20),
    })
    .strict(),
  parameters: objectSchema({
    status: { type: 'string', enum: ['open', 'resolved', 'closed'] },
    limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
  }),
  readOnly: true,
  group: 'core',
  keywords: ['incident', 'incidents', 'flapping', 'noise'],
  async run(ctx, args): Promise<ToolOutput> {
    const rows = await InboxModel.listIncidents(ctx.junctionIds, 50);
    const kept = args.status ? rows.filter((row) => row.status === args.status) : rows;
    return {
      total: kept.length,
      incidents: kept.slice(0, args.limit).map((row) => ({
        id: row.id,
        kind: row.kind,
        title: row.title,
        severity: row.severity,
        rules: row.rules,
        junctions: row.junction_ids.length,
        analysis: row.analysis,
        confidence: round(row.confidence, 2),
        status: row.status,
        /**
         * True for the network-wide flapping pattern: the alerts behind it are
         * hardware noise, not a fault at any one junction.
         */
        noise: row.kind === 'flapping',
        openedAt: row.opened_at,
      })),
    };
  },
};

const experiments: ToolDefinition = {
  name: 'list_experiments',
  description:
    'Recent simulator experiments, including the ones the agent ran to test a suggestion.',
  schema: z.object({ limit: z.number().int().min(1).max(30).default(10) }).strict(),
  parameters: objectSchema({ limit: { type: 'integer', minimum: 1, maximum: 30, default: 10 } }),
  readOnly: true,
  group: 'analytics',
  keywords: ['experiment', 'experiments', 'test', 'sandbox'],
  async run(ctx, args): Promise<ToolOutput> {
    const result = await pool.query<{
      id: string;
      name: string;
      code: string;
      status: string;
      created_at: Date;
      source: string;
    }>(
      `SELECT e.id, e.name, j.code, e.status, e.created_at, e.source
         FROM experiments e JOIN junction_def j ON j.id = e.junction_id
        WHERE ($1::text[] IS NULL OR e.junction_id = ANY($1::text[]))
        ORDER BY e.created_at DESC
        LIMIT $2`,
      [ctx.junctionIds, args.limit]
    );
    return {
      experiments: result.rows.map((row) => ({
        id: String(row.id),
        name: row.name,
        junction: row.code,
        status: row.status,
        source: row.source,
        createdAt: row.created_at.toISOString(),
      })),
    };
  },
};

const audit: ToolDefinition = {
  name: 'get_audit',
  description:
    'The audit log between two times: who changed what, and when. Both times are ISO-8601; "to" defaults to now.',
  schema: z
    .object({
      from: z.string().datetime(),
      to: z.string().datetime().optional(),
      limit: z.number().int().min(1).max(50).default(20),
    })
    .strict(),
  parameters: objectSchema(
    {
      from: {
        type: 'string',
        description: 'Start of the range, ISO-8601, e.g. 2026-12-10T15:00:00Z.',
      },
      to: { type: 'string', description: 'End of the range, ISO-8601. Defaults to now.' },
      limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
    },
    ['from']
  ),
  readOnly: true,
  group: 'analytics',
  keywords: ['audit', 'who changed', 'changed', 'log'],
  async run(ctx, args): Promise<ToolOutput> {
    const from = new Date(args.from);
    const to = args.to ? new Date(args.to) : new Date();
    if (to.getTime() < from.getTime()) throw new ToolError('"to" is before "from".');

    // A maintainer reads the history of the junctions they cover: rows that
    // name no junction are never theirs, and the raw payload is an
    // administrator's — they get a line saying what it was.
    const admin = ctx.role === 'ADMIN';
    const result = await pool.query<{
      action: string;
      at: Date;
      actor: string | null;
      role: string | null;
      code: string | null;
      after: { via?: string; reason?: string } | null;
    }>(
      `SELECT a.action, a.created_at AS at, u.username AS actor, a.actor_role AS role,
              j.code AS code, a.after
         FROM audit_log a
         LEFT JOIN users u ON u.id = a.actor_id
         LEFT JOIN junction_def j ON j.id = a.junction_id
        WHERE a.created_at >= $1 AND a.created_at <= $2
          AND ($3::text[] IS NULL OR a.junction_id = ANY($3::text[]))
          AND ($5 OR a.junction_id IS NOT NULL)
        ORDER BY a.created_at DESC
        LIMIT $4`,
      [from, to, ctx.junctionIds, args.limit, admin]
    );

    return {
      from: from.toISOString(),
      to: to.toISOString(),
      entries: result.rows.map((row) => {
        const entry = {
          at: row.at.toISOString(),
          action: row.action,
          junction: row.code,
          by: row.actor,
          role: row.role,
        };
        if (admin) return { ...entry, after: row.after };
        const via = row.after?.via;
        const reason = row.after?.reason;
        return {
          ...entry,
          summary: [row.action, via ? `via ${via}` : null, reason ? `“${reason}”` : null]
            .filter(Boolean)
            .join(' · '),
        };
      }),
    };
  },
};

/* ------------------------------------------------------------------ timing */

/** What a plan means in the mode the junction is in. */
const MODE_MEANING: Record<string, string> = {
  fixed: 'Fixed mode runs exactly these greens, every cycle.',
  actuated:
    'Adaptive mode sizes each phase from its queue, inside that phase’s range; the fixed greens are what fixed mode would run.',
  ai: 'AI mode tunes each phase’s range inside the limits people set, and the controller sizes every green inside the AI’s range; the fixed greens only matter in fixed mode.',
  manual:
    'Manual mode holds the phases by hand; only yellow and all-red from this plan apply when a phase is advanced.',
};

function approachNames(def: JunctionDef, legs: number[]): string[] {
  return legs.map((leg) => {
    const full = def.leg_full[leg] ?? def.leg_names[leg] ?? String(leg + 1);
    return full.charAt(0) + full.slice(1).toLowerCase();
  });
}

function planValues(view: {
  yellow: number;
  allred: number;
  phases: Array<{ green: number; minGreen: number; maxGreen: number }>;
}): PlanValues {
  return {
    yellow: view.yellow,
    allred: view.allred,
    greens: view.phases.map((phase) => phase.green),
    minGreens: view.phases.map((phase) => phase.minGreen),
    maxGreens: view.phases.map((phase) => phase.maxGreen),
  };
}

function estimateOf(plan: PlanValues, flows: Suggestion): Estimate {
  return estimate(
    plan,
    flows.phases.map((phase) => phase.moves)
  );
}

/** Webster's delay explodes near capacity; past three minutes say so instead. */
function waitOf(wait: number): number | string {
  if (wait === Infinity) return 'over capacity';
  return wait > CAPACITY_WAIT ? 'near capacity' : round(wait, 1);
}

const TIMING_KEYWORDS = [
  'timing',
  'green',
  'phase',
  'cycle',
  'yellow',
  'all-red',
  'allred',
  'limit',
  'signal timing',
  'タイミング',
  '青時間',
  '信号周期',
  '配时',
  '绿灯时间',
  '周期',
  '타이밍',
  '녹색 시간',
  '주기',
];

const getTiming: ToolDefinition = {
  name: 'get_timing',
  description:
    'One junction’s timing plan and what it means in the mode it is in: yellow and all-red, every phase with its fixed green, its adaptive range (the limits the AI tunes inside on an AI junction), the AI’s own range, the load on each phase, the fixed cycle, the estimated wait in fixed mode, the last change, any open request from the AI to widen a limit, and whether this caller may change it. Read it before proposing a timing change.',
  schema: z.object({ code: z.string().min(1).max(16) }).strict(),
  parameters: objectSchema(
    { code: { type: 'string', description: 'Junction code, for example T14.' } },
    ['code']
  ),
  readOnly: true,
  group: 'junctions',
  keywords: TIMING_KEYWORDS,
  async run(ctx, args): Promise<ToolOutput> {
    const junction = await requireJunction(ctx, args.code);
    const def = await JunctionModel.getById(junction.id);
    if (!def) throw new ToolError(`No junction "${args.code}" is available to you.`);

    const [view, flows, history] = await Promise.all([
      timingView(junction.id, def, { id: ctx.userId, role: ctx.role }),
      suggestFor(def),
      timingHistory(junction.id, 1),
    ]);
    const mode = simServer.snapshot(junction.id)?.mode ?? 'actuated';
    const summary = estimateOf(planValues(view), flows);
    const last = history[0] ?? null;
    const request = view.widenRequest;

    return {
      code: junction.code,
      name: junction.name,
      mode,
      modeMeaning: MODE_MEANING[mode] ?? MODE_MEANING.actuated,
      yellowS: view.yellow,
      allredS: view.allred,
      cycleS: summary.cycle,
      estimatedWaitFixedS: waitOf(summary.wait),
      busiestPhase: {
        phase: `P${summary.worst.idx + 1}`,
        loadPct: Math.round(summary.worst.load * 100),
      },
      phases: view.phases.map((phase, idx) => ({
        phase: `P${phase.idx + 1}`,
        // The reader's own words for the phase, so the answer names it as they do.
        name: phaseLabel(def.phases[phase.idx], def.leg_names, ctx.locale),
        kind: phase.kind === 'left' ? 'right turn' : 'through',
        approaches: approachNames(def, phase.legs),
        greenS: phase.green,
        [mode === 'ai' ? 'limitsS' : 'rangeS']: [phase.minGreen, phase.maxGreen],
        aiRangeS:
          phase.aiMinGreen !== null && phase.aiMaxGreen !== null
            ? [phase.aiMinGreen, phase.aiMaxGreen]
            : null,
        aiSetAt: phase.aiSetAt,
        loadPct: Math.round((summary.phases[idx]?.load ?? 0) * 100),
      })),
      lastChange: last
        ? { at: last.at, by: last.actor, kind: last.kind, reason: last.reason }
        : null,
      widenRequest: request
        ? {
            id: request.id,
            phase: `P${request.idx + 1}`,
            fromS: view.phases[request.idx]?.maxGreen ?? null,
            toS: request.to,
            why: request.why,
          }
        : null,
      canEdit: view.canEdit,
      whyNot: view.canEdit
        ? null
        : 'Changing a timing plan needs an administrator, or "Edit timing plans" for this junction’s zone.',
    };
  },
};

const suggestTiming: ToolDefinition = {
  name: 'suggest_timing',
  description:
    'What the measured traffic would suggest for one junction’s greens, by Webster’s method: every phase’s green before and after, the cycle it would give, and the effect on the estimated wait and the busiest phase. Read-only: it changes nothing. To apply the suggestion, call set_timing with useSuggestion, which builds the card the person approves.',
  schema: z.object({ code: z.string().min(1).max(16) }).strict(),
  parameters: objectSchema(
    { code: { type: 'string', description: 'Junction code, for example T14.' } },
    ['code']
  ),
  readOnly: true,
  group: 'junctions',
  keywords: [...TIMING_KEYWORDS, 'suggest', 'recommend', '提案', '建议', '제안'],
  async run(ctx, args): Promise<ToolOutput> {
    const junction = await requireJunction(ctx, args.code);
    const def = await JunctionModel.getById(junction.id);
    if (!def) throw new ToolError(`No junction "${args.code}" is available to you.`);

    const [view, flows] = await Promise.all([
      timingView(junction.id, def, { id: ctx.userId, role: ctx.role }),
      suggestFor(def),
    ]);
    const before = planValues(view);
    const after: PlanValues = { ...before, greens: [...flows.greens] };
    const now = estimateOf(before, flows);
    const next = estimateOf(after, flows);

    return {
      code: junction.code,
      flowSource:
        flows.source === 'controller'
          ? 'the controller’s live arrival rates'
          : `the last ${flows.days} days of served vehicles, split across the approaches`,
      cycleS: flows.cycle,
      phases: view.phases.map((phase, idx) => ({
        phase: `P${phase.idx + 1}`,
        name: phaseLabel(def.phases[phase.idx], def.leg_names, ctx.locale),
        fromS: phase.green,
        toS: flows.greens[idx],
      })),
      effect: {
        cycleBeforeS: now.cycle,
        cycleAfterS: next.cycle,
        waitBeforeS: waitOf(now.wait),
        waitAfterS: waitOf(next.wait),
        busiestLoadBeforePct: Math.round(now.worst.load * 100),
        busiestLoadAfterPct: Math.round(next.worst.load * 100),
      },
    };
  },
};

export const READ_TOOLS: ToolDefinition[] = [
  networkSummary,
  junctionState,
  getTiming,
  suggestTiming,
  history,
  analytics,
  alerts,
  incidents,
  experiments,
  audit,
];
