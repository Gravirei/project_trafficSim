import { z } from 'zod';
import pool from '../../../config/db';
import { AiModel } from '../../../models/ai.model';
import { InboxListModel, type Folder } from '../../../models/inboxList.model';
import { viewerFor } from '../../inbox/viewer';
import { deviceSimulator } from '../../../engine/deviceSimulator';
import { listMaintainers, maintainerDetail } from '../../maintainers/roster';
import { coverage, schedule } from '../../maintainers/service';
import { NEVER_TOPICS } from '../actions/registry';
import { summarize } from '../summary';
import { findJunctionByCode } from './lookup';
import { text, type I18nText } from '../../i18n/text';
import { KEYS } from '../../i18n/keys/assistant';
import { HISTORY_WINDOW_MINUTES, nearestHistoryWindow, parseDuration } from '../../history/windows';
import {
  ToolError,
  objectSchema,
  type ToolContext,
  type ToolDefinition,
  type ToolOutput,
} from './types';

/**
 * The rest of the console: who maintains the network, what is in the inbox,
 * where the assistant is allowed to go, and what it must refuse.
 *
 * The maintainer reads are administrator work, exactly as the endpoints are;
 * a maintainer's assistant sees the network, not their colleagues.
 */

const adminOnly = (ctx: ToolContext): boolean => ctx.role === 'ADMIN';

function round(value: unknown, digits = 1): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

/* ------------------------------------------------------------ maintainers */

/**
 * The names and zones a request about the maintainers needs, small enough to
 * sit in the question, so the model does not spend a call looking them up
 * before it can build a card.
 */
export async function maintainerContext(): Promise<{
  maintainers: Array<{ username: string; name: string; status: string; zones: string }>;
  zones: Array<{ zone: string; junctions: number }>;
}> {
  const [roster, coverageRows] = await Promise.all([listMaintainers(), coverage()]);
  return {
    maintainers: roster.map((person) => ({
      username: person.username,
      name: person.fullName,
      status: person.status,
      zones: person.zones.map((zone) => `${zone.name} (${zone.role})`).join(', ') || 'none',
    })),
    zones: coverageRows.map((zone) => ({ zone: zone.name, junctions: zone.junctions.length })),
  };
}

const listMaintainersTool: ToolDefinition = {
  name: 'list_maintainers',
  description:
    'The maintainers, with their status (on shift, off shift, on leave, invited, suspended), the zones they cover, their open items, their median acknowledge time and what they last did. Administrators only.',
  schema: z
    .object({ status: z.enum(['on', 'off', 'leave', 'invited', 'suspended']).optional() })
    .strict(),
  parameters: objectSchema({
    status: {
      type: 'string',
      enum: ['on', 'off', 'leave', 'invited', 'suspended'],
      description: 'Only the people in this status.',
    },
  }),
  readOnly: true,
  group: 'maintainers',
  keywords: [
    'maintainer',
    'maintainers',
    'shift',
    'on shift',
    'team',
    'who',
    'roster',
    'coverage',
    'zone',
  ],
  allowed: adminOnly,
  async run(_ctx, args): Promise<ToolOutput> {
    const roster = await listMaintainers();
    const kept = args.status ? roster.filter((person) => person.status === args.status) : roster;
    return {
      total: kept.length,
      maintainers: kept.map((person) => ({
        username: person.username,
        name: person.fullName,
        status: person.status,
        zones: person.zones.map((zone) => `${zone.name} (${zone.role})`),
        junctions: person.junctionCount,
        openItems: person.openItems,
        medianAckS: person.medianAckSeconds,
        lastActivity: person.lastActivity
          ? `${person.lastActivity.text} at ${person.lastActivity.at}`
          : null,
      })),
    };
  },
};

const getMaintainerTool: ToolDefinition = {
  name: 'get_maintainer',
  description:
    'Everything about one maintainer, by username: their profile, zones, permissions, leave, this week’s shifts and what they did today. Administrators only.',
  schema: z.object({ username: z.string().min(1).max(50) }).strict(),
  parameters: objectSchema({ username: { type: 'string' } }, ['username']),
  readOnly: true,
  group: 'maintainers',
  keywords: ['maintainer', 'profile', 'permissions', 'leave', 'shifts'],
  allowed: adminOnly,
  async run(_ctx, args): Promise<ToolOutput> {
    const roster = await listMaintainers();
    const person = roster.find(
      (entry) => entry.username.toLowerCase() === args.username.toLowerCase()
    );
    if (!person) throw new ToolError(`No maintainer called "${args.username}".`);
    const detail = await maintainerDetail(person.id);
    if (!detail) throw new ToolError(`No maintainer called "${args.username}".`);
    return {
      username: detail.username,
      name: detail.fullName,
      email: detail.email,
      phone: detail.phone,
      title: detail.title,
      status: detail.status,
      zones: detail.zones.map((zone) => ({
        zone: zone.name,
        role: zone.role,
        junctions: zone.junctions,
      })),
      permissions: detail.permissions,
      openItems: detail.openItems,
      acks7d: detail.acks7d,
      medianAckS: detail.medianAckSeconds,
      leave: detail.leaves,
      shiftsThisWeek: detail.shifts,
      lastLoginAt: detail.lastLoginAt,
      todayActivity: detail.todayActivity.map((entry) => `${entry.at}: ${entry.text}`),
    };
  },
};

const getCoverageTool: ToolDefinition = {
  name: 'get_coverage',
  description:
    'Every zone with who covers it as primary and backup, who is on shift right now and what is wrong with it. Administrators only.',
  schema: z.object({}).strict(),
  parameters: objectSchema({}),
  readOnly: true,
  group: 'maintainers',
  keywords: ['coverage', 'zone', 'zones', 'primary', 'backup', 'on shift', 'uncovered', 'gap'],
  allowed: adminOnly,
  async run(): Promise<ToolOutput> {
    const zones = await coverage();
    return {
      zones: zones.map((zone) => ({
        zone: zone.name,
        junctions: zone.junctions,
        primaries: zone.primaries.map((person) => `${person.name} (${person.status})`),
        backups: zone.backups.map((person) => `${person.name} (${person.status})`),
        onShiftNow: zone.onShiftNow.map((person) => person.name),
        warnings: zone.warnings.map((warning) => warning.text),
      })),
    };
  },
};

const getScheduleTool: ToolDefinition = {
  name: 'get_schedule',
  description:
    'The shift schedule for a week: who works which shift on which day, who is on leave, and how many people cover each shift. Give the Monday as YYYY-MM-DD, or leave it out for this week. Administrators only.',
  schema: z
    .object({
      week: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    })
    .strict(),
  parameters: objectSchema({
    week: {
      type: 'string',
      description: 'Any day in the week, YYYY-MM-DD. Defaults to this week.',
    },
  }),
  readOnly: true,
  group: 'maintainers',
  keywords: ['schedule', 'shift', 'shifts', 'week', 'rota', 'night', 'morning', 'evening', 'duty'],
  allowed: adminOnly,
  async run(_ctx, args): Promise<ToolOutput> {
    const week = await schedule(args.week ?? null);
    const nameOf = new Map(week.people.map((person) => [person.id, person.fullName]));
    return {
      week: week.week,
      days: week.days,
      shifts: week.shifts.map((row) => ({
        name: nameOf.get(row.userId) ?? row.userId,
        day: row.day,
        kind: row.kind,
      })),
      leave: week.leave.map((entry) => ({
        name: nameOf.get(entry.userId) ?? entry.userId,
        from: entry.fromDay,
        to: entry.toDay,
        note: entry.note,
      })),
      onDuty: week.onDuty,
    };
  },
};

const listLeaveTool: ToolDefinition = {
  name: 'list_leave',
  description: 'Every leave booked, with who it is for and when. Administrators only.',
  schema: z.object({}).strict(),
  parameters: objectSchema({}),
  readOnly: true,
  group: 'maintainers',
  keywords: ['leave', 'holiday', 'away', 'off'],
  allowed: adminOnly,
  async run(): Promise<ToolOutput> {
    const week = await schedule(null);
    const nameOf = new Map(week.people.map((person) => [person.id, person.fullName]));
    const leave = await pool.query<{
      id: string;
      user_id: number;
      from_day: Date | string;
      to_day: Date | string;
      note: string | null;
    }>('SELECT id, user_id, from_day, to_day, note FROM leave ORDER BY from_day');
    return {
      total: leave.rows.length,
      leave: leave.rows.map((row) => ({
        name: nameOf.get(row.user_id) ?? row.user_id,
        from: String(row.from_day).slice(0, 10),
        to: String(row.to_day).slice(0, 10),
        note: row.note,
      })),
    };
  },
};

/* ------------------------------------------------------------------ inbox */

const FOLDERS = [
  'need',
  'all',
  'suggestion',
  'incident',
  'alert',
  'decision',
  'briefing',
  'done',
] as const;

const listInboxTool: ToolDefinition = {
  name: 'list_inbox',
  description:
    'What is in the Agent inbox: the items in a folder, with their kind, title, junctions and whether they are waiting for a decision.',
  schema: z
    .object({
      folder: z.enum(FOLDERS).default('need'),
      limit: z.number().int().min(1).max(30).default(15),
    })
    .strict(),
  parameters: objectSchema({
    folder: {
      type: 'string',
      enum: [...FOLDERS],
      default: 'need',
      description: 'need = waiting for a decision.',
    },
    limit: { type: 'integer', minimum: 1, maximum: 30, default: 15 },
  }),
  readOnly: true,
  group: 'ai',
  keywords: [
    'inbox',
    'suggestion',
    'suggestions',
    'incident',
    'incidents',
    'briefing',
    'decision',
    'triage',
  ],
  async run(ctx, args): Promise<ToolOutput> {
    const viewer = await viewerFor({ id: ctx.userId, role: ctx.role });
    const list = await InboxListModel.list({
      viewer,
      folder: args.folder as Folder,
      query: '',
      cursor: 0,
      limit: args.limit,
      read: new Set<string>(),
    });
    const counts = await InboxListModel.counts(viewer);
    return {
      folder: args.folder,
      needsYou: counts.needsYou,
      total: list.items.length,
      items: list.items.slice(0, args.limit).map((item) => ({
        id: item.id,
        kind: item.kind,
        title: item.title,
        junctions: item.junctions,
        time: item.time,
        needsDecision: item.need,
      })),
    };
  },
};

/* -------------------------------------------------------------- ai status */

const getAiStatusTool: ToolDefinition = {
  name: 'get_ai_status',
  description:
    "How the AI layer is set up, as an operator sees it: autonomy, what it may do, the safety limits, which junctions it covers and what it has spent today. Never the API key. A maintainer is told only whether the AI is on, its autonomy, and whether their junctions are in its scope; the spend, the cap, the model and the provider are an administrator's.",
  schema: z.object({}).strict(),
  parameters: objectSchema({}),
  readOnly: true,
  group: 'ai',
  keywords: ['ai', 'autonomy', 'limits', 'capabilities', 'spend', 'budget', 'model', 'status'],
  async run(ctx): Promise<ToolOutput> {
    const [config, spend] = await Promise.all([AiModel.getPublicConfig(), AiModel.spendToday()]);
    if (!config) return { configured: false };

    if (ctx.role !== 'ADMIN') {
      // AI control is an administrator's page. What helps a maintainer is
      // whether the AI is running and whether it covers their junctions.
      const mine = ctx.junctionIds ?? [];
      const scope = config.junctionScope;
      return {
        configured: true,
        aiOn: config.capabilities.orb && config.autonomy !== 'off',
        autonomy: config.autonomy,
        scopeCoversEveryJunction: scope.length === 0,
        myJunctionsInScope:
          scope.length === 0 ? mine.length : mine.filter((id) => scope.includes(id)).length,
        myJunctions: mine.length,
      };
    }

    return {
      configured: true,
      autonomy: config.autonomy,
      capabilities: config.capabilities,
      limits: config.limits,
      actionPolicy: config.actionPolicy,
      junctionsInScope: config.junctionScope.length,
      model: config.model,
      provider: config.provider,
      spentTodayUsd: round(spend.spent_usd, 2),
      dailyCapUsd: config.dailyCapUsd,
    };
  },
};

/* ------------------------------------------------------------------ zones */

const listZonesTool: ToolDefinition = {
  name: 'list_zones',
  description: 'The zones the caller can see, with their junction codes.',
  schema: z.object({}).strict(),
  parameters: objectSchema({}),
  readOnly: true,
  group: 'junctions',
  keywords: ['zone', 'zones', 'junction', 'junctions', 'which junctions', 'scope'],
  async run(ctx): Promise<ToolOutput> {
    const result = await pool.query<{ id: string; code: string; name: string; zone: string }>(
      `SELECT j.id, j.code, j.name, s.name AS zone
         FROM junction_def j
         LEFT JOIN junction_subsystem js ON js.junction_id = j.id
         LEFT JOIN subsystems s ON s.id = js.subsystem_id
        WHERE ($1::text[] IS NULL OR j.id = ANY($1::text[]))
        ORDER BY j.code`,
      [ctx.junctionIds]
    );
    const zones = new Map<string, string[]>();
    for (const row of result.rows) {
      const zone = row.zone ?? 'Unassigned';
      zones.set(zone, [...(zones.get(zone) ?? []), row.code]);
    }
    return {
      junctions: result.rows.length,
      zones: [...zones.entries()].map(([zone, codes]) => ({ zone, junctions: codes })),
    };
  },
};

/* ---------------------------------------------------------------- devices */

const getDeviceStatusTool: ToolDefinition = {
  name: 'get_device_status',
  description:
    'The signal cabinets: whether each is online, on mains or battery, and how many detectors are faulty. One junction, or the whole network the caller can see.',
  schema: z.object({ junctionCode: z.string().min(1).max(16).optional() }).strict(),
  parameters: objectSchema({
    junctionCode: { type: 'string', description: 'One junction, for example T14.' },
  }),
  readOnly: true,
  group: 'junctions',
  keywords: [
    'device',
    'devices',
    'cabinet',
    'hardware',
    'comms',
    'battery',
    'detector',
    'online',
    'offline',
  ],
  async run(ctx, args): Promise<ToolOutput> {
    const fleet = await deviceSimulator.fleet();
    const visible = fleet.filter(
      (device) => ctx.junctionIds === null || ctx.junctionIds.includes(device.junction_id)
    );
    if (args.junctionCode) {
      const junction = await findJunctionByCode(args.junctionCode);
      if (!junction || (ctx.junctionIds !== null && !ctx.junctionIds.includes(junction.id))) {
        throw new ToolError(`No junction "${args.junctionCode}" is available to you.`);
      }
      const device = visible.find((entry) => entry.junction_id === junction.id);
      if (!device) throw new ToolError(`${junction.code} has no cabinet.`);
      return { junction: junction.code, device };
    }
    return {
      total: visible.length,
      offline: visible.filter((device) => device.comms_state === 'offline').length,
      degraded: visible.filter((device) => device.comms_state === 'degraded').length,
      onBattery: visible.filter((device) => device.power_state === 'battery').length,
      detectorFaults: visible.reduce((sum, device) => sum + device.detector_faults, 0),
      devices: visible.slice(0, 30).map((device) => ({
        junctionId: device.junction_id,
        cabinet: device.cabinet_id,
        comms: device.comms_state,
        power: device.power_state,
        detectorFaults: device.detector_faults,
        lastHeartbeat: device.last_heartbeat,
      })),
    };
  },
};

/* ----------------------------------------------------------- summarize_period */

const summarizePeriodTool: ToolDefinition = {
  name: 'summarize_period',
  description:
    'Summarises a period: today, the last 7 days, this month, one day, or a range. The card shows the numbers from the database; you write one sentence from the facts it returns, and no number that is not in them.',
  schema: z
    .object({
      preset: z.enum(['today', '7d', 'month', 'day', 'range']).default('today'),
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      from: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      to: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    })
    .strict(),
  parameters: objectSchema({
    preset: {
      type: 'string',
      enum: ['today', '7d', 'month', 'day', 'range'],
      default: 'today',
      description: 'Which period to summarise.',
    },
    date: { type: 'string', description: 'The day, YYYY-MM-DD, when preset is "day".' },
    from: { type: 'string', description: 'First day, YYYY-MM-DD, when preset is "range".' },
    to: { type: 'string', description: 'Last day, YYYY-MM-DD, when preset is "range".' },
  }),
  readOnly: true,
  group: 'core',
  keywords: [
    'summarise',
    'summarize',
    'summary',
    'today',
    'week',
    'month',
    'period',
    'how did',
    'recap',
  ],
  async run(ctx, args): Promise<ToolOutput> {
    const payload = await summarize({
      preset: args.preset,
      date: args.date,
      from: args.from,
      to: args.to,
      junctionIds: ctx.junctionIds,
    });
    return {
      // The panel renders the card from this; the model is given the facts.
      card: { type: 'summary', payload },
      range: payload.range.label,
      coverageNote: payload.coverage.note,
      facts: payload.facts,
      kpis: payload.kpis.map(
        (kpi) => `${kpi.value} ${kpi.label}${kpi.delta ? ` (${kpi.delta})` : ''}`
      ),
    };
  },
};

/* --------------------------------------------------------------- navigate */

const PAGES = [
  'dashboard',
  'map',
  'junction',
  'timing',
  'timing-plans',
  'analytics',
  'history',
  'experiments',
  'inbox',
  'maintainers',
  'zones',
  'ai-control',
  'audit',
  'settings',
] as const;

type Page = (typeof PAGES)[number];

const ANALYTICS_RANGES = ['1h', '6h', '24h', '7d'];
const ANALYTICS_METRICS = ['avgWait', 'avgQueue', 'throughput', 'peakQueue'];
const MAINTAINER_TABS = ['team', 'coverage', 'schedule', 'activity'];
const AI_TABS = ['overview', 'autonomy', 'safety', 'junctions', 'model', 'budget', 'data', 'log'];

/** "5m", "1h", "24h" — the windows the History page offers, as a person says them. */
function windowLabel(minutes: number): string {
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
}

const WINDOW_LABELS = HISTORY_WINDOW_MINUTES.map(windowLabel);

/** The refusal the model reads when it invents a window: what it may ask for. */
function windowRejection(raw: string): string {
  return (
    `History has no window called "${raw}". Use one of ${WINDOW_LABELS.join(', ')}, ` +
    'or a duration such as "120", "90 minutes" or "half an hour", which is rounded to the nearest of those.'
  );
}

/** "1 minute" / "30 minutes", for the English sentence that travels with the key. */
function minutesLabel(minutes: number): string {
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

async function junctionIdFor(ctx: ToolContext, code: string): Promise<string> {
  const junction = await findJunctionByCode(code);
  if (!junction || (ctx.junctionIds !== null && !ctx.junctionIds.includes(junction.id))) {
    throw new ToolError(`No junction "${code}" is available to you.`);
  }
  return junction.id;
}

/**
 * The one place a page name becomes a route. A name the model invented, or a
 * parameter the page does not read, never reaches the browser.
 *
 * The title is a message key with its parameters and the English sentence
 * beside it: the console writes the page in the reader's language, while the
 * model and the audit log still read the English.
 */
async function buildHref(
  ctx: ToolContext,
  page: Page,
  params: Record<string, string>,
  /** The person asked to change the timing, so the editor opens with the page. */
  edit = false
): Promise<{ href: string; path: string; title: I18nText; note?: I18nText }> {
  const query = new URLSearchParams();
  const put = (key: string, value: string) => query.set(key, value);
  let path = '/app';
  let title: I18nText = text(KEYS.nav.dashboard, 'Dashboard');
  /** What the card says when the link is not quite what was asked for. */
  let note: I18nText | undefined;

  switch (page) {
    case 'dashboard':
      break;
    case 'map':
      path = '/app/map';
      title = text(KEYS.nav.map, 'Network map');
      break;
    case 'junction': {
      const code = params.junction ?? params.code;
      if (!code) throw new ToolError('The junction desk needs a junction code.');
      const junction = await findJunctionByCode(code);
      if (!junction || (ctx.junctionIds !== null && !ctx.junctionIds.includes(junction.id))) {
        throw new ToolError(`No junction "${code}" is available to you.`);
      }
      path = '/app/map';
      title = text(KEYS.nav.junctionDesk, `Junction desk · ${junction.code} ${junction.name}`, {
        code: junction.code,
        name: junction.name,
      });
      // The map and the dashboard read `junction` as the id; a code here is
      // what made the page say "unknown junction" over a blank map.
      put('junction', junction.id);
      break;
    }
    case 'timing': {
      const code = params.junction ?? params.code;
      if (!code) throw new ToolError('The timing editor needs a junction code.');
      const junction = await findJunctionByCode(code);
      if (!junction || (ctx.junctionIds !== null && !ctx.junctionIds.includes(junction.id))) {
        throw new ToolError(`No junction "${code}" is available to you.`);
      }
      path = `/app/timing/${junction.id}`;
      title = text(KEYS.nav.timingPlan, `Timing plan · ${junction.code} ${junction.name}`, {
        code: junction.code,
        name: junction.name,
      });
      // The page opens the editor itself when the link asks for it, and only
      // an account that may change the plan is ever shown one.
      const mayEdit = ctx.role === 'ADMIN' || (ctx.permissions ?? []).includes('timing');
      if (edit && mayEdit) put('edit', '1');
      break;
    }
    case 'timing-plans': {
      path = '/app/timing';
      title = text(KEYS.nav.timingPlans, 'Timing plans');
      break;
    }
    case 'analytics': {
      path = '/app/analytics';
      title = text(KEYS.nav.analytics, 'Analytics');
      if (params.range) {
        if (!ANALYTICS_RANGES.includes(params.range)) {
          throw new ToolError(`Analytics has no range called "${params.range}".`);
        }
        put('range', params.range);
      }
      if (params.metric) {
        if (!ANALYTICS_METRICS.includes(params.metric)) {
          throw new ToolError(`Analytics has no metric called "${params.metric}".`);
        }
        put('metric', params.metric);
      }
      if (params.junction) put('junction', await junctionIdFor(ctx, params.junction));
      break;
    }
    case 'history': {
      path = '/app/history';
      title = text(KEYS.nav.history, 'History');
      if (params.junction) {
        const id = await junctionIdFor(ctx, params.junction);
        put('junction', id);
        const code = params.junction.toUpperCase();
        title = text(KEYS.nav.historyJunction, `History · ${code}`, { code });
      }
      // "the last N hours" is a window and no from: the page then opens from
      // now minus the window to now, which is what a person means by it.
      const asked = params.window ?? params.last;
      let fromAt: Date | null = null;
      if (params.from) {
        fromAt = new Date(params.from);
        if (Number.isNaN(fromAt.getTime())) throw new ToolError(`"${params.from}" is not a time.`);
      }
      let chosen: number | null = null;
      if (asked !== undefined) {
        const minutes = parseDuration(asked);
        if (minutes === null) throw new ToolError(windowRejection(asked));
        const nearest = nearestHistoryWindow(minutes);
        chosen = nearest.minutes;
        if (nearest.rounded) {
          note = text(
            KEYS.nav.rounded,
            `History has no ${minutesLabel(minutes)} window, so it shows the nearest one it has, ${minutesLabel(chosen)}.`,
            { asked: minutes, window: chosen }
          );
        }
      }
      if (!fromAt && chosen !== null) fromAt = new Date(Date.now() - chosen * 60_000);
      if (fromAt) put('from', fromAt.toISOString());
      if (chosen !== null) put('win', String(chosen));
      break;
    }
    case 'experiments':
      path = '/app/experiments';
      title = text(KEYS.nav.experiments, 'Experiments');
      if (params.id) put('exp', params.id);
      break;
    case 'inbox':
      path = '/app/inbox';
      title = text(KEYS.nav.inbox, 'Agent inbox');
      if (params.folder) {
        if (!FOLDERS.includes(params.folder as (typeof FOLDERS)[number])) {
          throw new ToolError(`The inbox has no folder called "${params.folder}".`);
        }
        put('folder', params.folder);
      }
      if (params.item) put('item', params.item);
      break;
    case 'maintainers': {
      if (ctx.role !== 'ADMIN') throw new ToolError('The maintainer pages are for administrators.');
      path = '/app/admin/maintainers';
      title = text(KEYS.nav.maintainers, 'Maintainers');
      if (params.tab) {
        if (!MAINTAINER_TABS.includes(params.tab)) {
          throw new ToolError(`Maintainers has no tab called "${params.tab}".`);
        }
        put('tab', params.tab);
      }
      if (params.person) put('person', params.person);
      break;
    }
    case 'zones':
      if (ctx.role !== 'ADMIN') throw new ToolError('The zones page is for administrators.');
      path = '/app/admin/subsystems';
      title = text(KEYS.nav.zones, 'Zones');
      break;
    case 'ai-control': {
      if (ctx.role !== 'ADMIN') throw new ToolError('AI control is for administrators.');
      path = '/app/admin/ai';
      title = text(KEYS.nav.aiControl, 'AI control');
      if (params.tab) {
        if (!AI_TABS.includes(params.tab))
          throw new ToolError(`AI control has no tab called "${params.tab}".`);
        put('tab', params.tab);
      }
      break;
    }
    case 'audit':
      if (ctx.role !== 'ADMIN') throw new ToolError('The audit log is for administrators.');
      path = '/app/admin/audit';
      title = text(KEYS.nav.audit, 'Audit log');
      break;
    default:
      throw new ToolError(`There is no page called "${page}".`);
  }

  const search = query.toString();
  const href = search ? `${path}?${search}` : path;
  return { href, path: href, title, ...(note ? { note } : {}) };
}

/** The filters a page reads, as the model is shown them. */
const NAV_PARAMS: Record<string, string> = {
  junction: 'A junction code, for example T14.',
  from: 'History only: the ISO time the window starts at. Leave it out for "the last N minutes" — the page then starts at now minus the window.',
  window: `History only: how long the window is. One of ${WINDOW_LABELS.join(', ')}; any other duration, such as "120", "90 minutes" or "half an hour", opens the nearest of those.`,
  last: 'History only: the same as window, for "the last N" — {"last": "2h"} with no from.',
  range: `Analytics only: one of ${ANALYTICS_RANGES.join(', ')}.`,
  metric: `Analytics only: one of ${ANALYTICS_METRICS.join(', ')}.`,
  id: 'Experiments only: the experiment id.',
  folder: `Inbox only: one of ${FOLDERS.join(', ')}.`,
  item: 'Inbox only: the item id.',
  tab: `Maintainers or AI control only: one of ${MAINTAINER_TABS.join(', ')} or ${AI_TABS.join(', ')}.`,
  person: 'Maintainers only: the username.',
};

const navigateTool: ToolDefinition = {
  name: 'navigate',
  description:
    "Opens a console page with the right filters. Pages: dashboard, map, junction (junction), timing (junction — that junction's timing plan), timing-plans (every junction's plan), analytics (range, metric, junction), history (junction, from, window), experiments (id), inbox (folder, item), maintainers (tab, person), zones, ai-control (tab), audit. " +
    'Timing opens the plan with the editor closed. Set edit to true only when the person asked to change or edit the timing — "edit", "change", "set", "adjust" and their equivalents in the language they wrote in — and never to open a plan they only want to read. ' +
    'Settings is not a page: it opens the language and theme menu in the sidebar, which is the only settings there are. ' +
    `For History, "the last N hours" is window — or last — with no from: the page then opens from now minus the window to now. ` +
    `History windows are ${WINDOW_LABELS.join(', ')}; any other duration, such as "120", "90 minutes" or "half an hour", opens the nearest of those and the card says so. ` +
    'The person still chooses whether to follow it.',
  schema: z
    .object({
      page: z.enum(PAGES),
      params: z.record(z.string().max(40), z.string().max(200)).default({}),
      edit: z.boolean().default(false),
    })
    .strict(),
  parameters: objectSchema(
    {
      page: { type: 'string', enum: [...PAGES], description: 'The page to open.' },
      edit: {
        type: 'boolean',
        description:
          'Timing only: true when the person asked to change or edit the timing, which opens the editor with the page.',
      },
      params: {
        type: 'object',
        description: 'The filters the page reads, for example {"junction": "T14", "window": "2h"}.',
        properties: Object.fromEntries(
          Object.entries(NAV_PARAMS).map(([name, description]) => [
            name,
            { type: 'string', description },
          ])
        ),
        additionalProperties: { type: 'string' },
      },
    },
    ['page']
  ),
  readOnly: true,
  group: 'core',
  keywords: [
    'open',
    'show',
    'go to',
    'navigate',
    'page',
    'history',
    'analytics',
    'inbox',
    'map',
    'desk',
  ],
  async run(ctx, args): Promise<ToolOutput> {
    if (args.page === 'settings') {
      // The language and theme menu lives in the sidebar, not on a page, so
      // there is no link to build: the panel opens the menu itself.
      return { openSettings: true, opening: 'the language and theme menu' };
    }
    const target = await buildHref(ctx, args.page, args.params, args.edit);
    // The panel renders the card from this; the model only needs to know it happened.
    return { navigate: target, opening: target.title.text ?? '', path: target.path };
  },
};

/* --------------------------------------------------------------- cannot_do */

/** The things the assistant can never do; `KEYS.refusal` holds one entry for each. */
const REFUSAL_TOPICS = [
  'autonomy',
  'limits',
  'permissions',
  'model',
  'secrets',
  'audit',
  'scope',
] as const;

type RefusalTopic = (typeof REFUSAL_TOPICS)[number];

const cannotDoTool: ToolDefinition = {
  name: 'cannot_do',
  description:
    'Use this whenever you are asked to change your own configuration, to see or set a password or API key, to edit the audit log, or to widen your own scope. There is no other tool for those, and this one changes nothing: it shows the person where they do it themselves.',
  schema: z.object({ topic: z.enum(REFUSAL_TOPICS) }).strict(),
  parameters: objectSchema(
    {
      topic: {
        type: 'string',
        enum: [...REFUSAL_TOPICS],
        description: 'Which of the things you can never do was asked for.',
      },
    },
    ['topic']
  ),
  readOnly: true,
  group: 'core',
  keywords: [
    'autonomy',
    'limits',
    'permissions',
    'key',
    'password',
    'secret',
    'audit',
    'scope',
    'yourself',
  ],
  async run(_ctx, args): Promise<ToolOutput> {
    const topic = NEVER_TOPICS[args.topic];
    const keys = KEYS.refusal[args.topic as RefusalTopic];
    if (!topic || !keys) throw new ToolError(`There is no refusal called "${args.topic}".`);
    return {
      // The card carries the key and the English sentence beside it: the
      // console writes the refusal in the reader's language, and the model
      // and the audit log still read the English.
      refusal: {
        topic: args.topic,
        title: text(keys.title, topic.title),
        explanation: text(keys.explanation, topic.explanation),
        tabs: topic.tabs,
      },
      told: 'Refused. Tell the person you cannot do this and that they do it themselves in AI control.',
    };
  },
};

export const CONSOLE_TOOLS: ToolDefinition[] = [
  summarizePeriodTool,
  listMaintainersTool,
  getMaintainerTool,
  getCoverageTool,
  getScheduleTool,
  listLeaveTool,
  listInboxTool,
  getAiStatusTool,
  listZonesTool,
  getDeviceStatusTool,
  navigateTool,
  cannotDoTool,
];

export { PAGES, buildHref };
