import pool from '../../../config/db';
import { AiModel } from '../../../models/ai.model';
import { InboxModel } from '../../../models/inbox.model';
import { ExperimentRunner, seedFrom } from '../../../engine/experimentRunner';
import { simServer } from '../../../engine/simServer';
import { inAiScope, mayPropose, type AgentConfigLike } from '../agentConfig';
import { safetyCheck } from '../safety';
import { logger } from '../../../config/logger';
import { text } from '../../i18n/text';
import { KEYS } from '../../i18n/keys/inbox';
import { findFlappingRules } from './flapping';
import { findJunctionIncidents } from './junctionIncident';
import { findModeMismatches } from './modeMismatch';
import { findMaxOuts } from './maxOut';
import { buildBriefing } from './briefing';
import { findCorridors, planWave, waveAction, type JunctionPhase } from './waves';
import type { AlertSample, CommandSample, JunctionSample } from './types';

/**
 * Runs every analyser on a schedule and writes what they find into the inbox.
 *
 * Nothing here calls a model. A model, when one is configured, may only
 * rewrite the prose a finding carries; the numbers and the action come from the
 * analyser, so the inbox fills with or without one.
 *
 * Every line of prose written here is a template, so it is written twice: the
 * English the row keeps, and the message key with its parameters that the
 * console renders in the reader's language.
 */

/**
 * The flapping detector looks at a whole day: it is looking for a pattern, and
 * a pattern needs more than one hour of evidence. The per-junction and
 * per-mode analysers look at the last quarter of an hour, because they are
 * looking for something happening now.
 */
const FLAPPING_WINDOW_MINUTES = 24 * 60;
const JUNCTION_WINDOW_MINUTES = 15;
const MODE_WINDOW_MINUTES = 15;
/** A pending suggestion goes stale after this long without the trigger holding. */
const SUGGESTION_TTL_HOURS = 6;

export interface AnalyserRunResult {
  incidents: number;
  suggestions: number;
  briefed: boolean;
}

async function fetchAlerts(from: Date, includeMuted: boolean): Promise<AlertSample[]> {
  const result = await pool.query<Record<string, unknown>>(
    `SELECT id, junction_id, rule, severity, opened_at, resolved_at
       FROM alerts
      WHERE opened_at >= $1 ${includeMuted ? '' : 'AND muted = FALSE'}`,
    [from]
  );
  return result.rows.map((row) => ({
    id: String(row.id),
    junctionId: String(row.junction_id),
    rule: String(row.rule),
    severity: String(row.severity),
    openedAt: row.opened_at as Date,
    resolvedAt: (row.resolved_at as Date | null) ?? null,
  }));
}

/**
 * Alerts that say something about one junction: not muted, and not already
 * part of an incident. A hardware alert the flapping pass has folded into a
 * network-wide pattern is noise at any single junction, so it is not evidence
 * of a fault there.
 */
async function fetchUnlinkedAlerts(from: Date): Promise<AlertSample[]> {
  const result = await pool.query<Record<string, unknown>>(
    `SELECT id, junction_id, rule, severity, opened_at, resolved_at
       FROM alerts
      WHERE opened_at >= $1 AND muted = FALSE AND incident_id IS NULL`,
    [from]
  );
  return result.rows.map((row) => ({
    id: String(row.id),
    junctionId: String(row.junction_id),
    rule: String(row.rule),
    severity: String(row.severity),
    openedAt: row.opened_at as Date,
    resolvedAt: (row.resolved_at as Date | null) ?? null,
  }));
}

async function fetchCommands(from: Date): Promise<CommandSample[]> {
  const result = await pool.query<Record<string, unknown>>(
    `SELECT junction_id, action, created_at, actor_id
       FROM audit_log
      WHERE created_at >= $1 AND junction_id IS NOT NULL AND action LIKE 'command.%'`,
    [from]
  );
  return result.rows.map((row) => ({
    junctionId: String(row.junction_id),
    action: String(row.action).replace('command.', ''),
    at: row.created_at as Date,
    actor: row.actor_id === null ? null : String(row.actor_id),
  }));
}

/**
 * One row per junction: its current mode, its windowed wait over the analysis
 * window, and its own adaptive baseline. The baseline is what the junction
 * managed while it was last in adaptive mode; a junction that has never been
 * adaptive falls back to the network median for adaptive junctions.
 */
async function fetchJunctions(from: Date): Promise<JunctionSample[]> {
  const result = await pool.query<Record<string, unknown>>(
    `WITH recent AS (
       SELECT junction_id,
              (ARRAY_AGG(mode ORDER BY recorded_at DESC))[1] AS mode,
              SUM(wait_interval * served_delta) / NULLIF(SUM(served_delta), 0) AS avg_wait,
              COALESCE(SUM(served_delta), 0)::float / GREATEST(COUNT(*), 1) AS demand
         FROM metrics_snapshots
        WHERE recorded_at >= $1 AND served_delta IS NOT NULL
        GROUP BY junction_id
     ),
     baseline AS (
       SELECT junction_id,
              SUM(wait_interval * served_delta) / NULLIF(SUM(served_delta), 0) AS adaptive_wait
         FROM metrics_snapshots
        WHERE recorded_at >= $2 AND served_delta IS NOT NULL AND mode = 'actuated'
        GROUP BY junction_id
     ),
     network AS (
       SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY adaptive_wait) AS median_wait
         FROM baseline
     )
     SELECT j.id AS junction_id, j.code, j.name, r.mode, r.avg_wait, r.demand,
            COALESCE(b.adaptive_wait, n.median_wait, 0) AS baseline_wait
       FROM junction_def j
       LEFT JOIN recent r ON r.junction_id = j.id
       LEFT JOIN baseline b ON b.junction_id = j.id
       CROSS JOIN network n
      ORDER BY j.code`,
    [from, new Date(from.getTime() - 24 * 3_600_000)]
  );

  return result.rows.map((row) => {
    const junctionId = String(row.junction_id);
    const stats = simServer.controllerStats(junctionId);
    const plan = simServer.plan(junctionId);
    const def = simServer.def(junctionId);
    return {
      junctionId,
      code: String(row.code),
      name: String(row.name),
      mode: row.mode === null || row.mode === undefined ? 'actuated' : String(row.mode),
      avgWait: Number(row.avg_wait ?? 0),
      baselineWait: Number(row.baseline_wait ?? 0),
      demand: Number(row.demand ?? 0),
      cycles: stats?.cycles ?? 0,
      maxOuts: stats?.maxOuts ?? 0,
      watchdogTrips: stats?.watchdogTrips ?? 0,
      legNames: def?.legNames ?? [],
      phases: (plan?.maxGreens ?? []).map((maxGreen, idx) => ({
        name: simServer.phaseName(junctionId, idx) ?? `Phase ${idx + 1}`,
        moves: def?.phases[idx]?.moves ?? [],
        greens: stats?.greensByPhase[idx] ?? 0,
        maxOuts: stats?.maxOutsByPhase[idx] ?? 0,
        maxGreen,
      })),
    };
  });
}

/** Vehicles per minute per approach, estimated from the recent arrival rate. */
function demandProfile(junction: JunctionSample, legs: number): number[] {
  const perSecond = junction.demand / Math.max(1, legs);
  return Array.from({ length: legs }, () =>
    Math.max(1, Math.min(120, Math.round(perSecond * 150)))
  );
}

export async function runAnalysers(now: Date = new Date()): Promise<AnalyserRunResult> {
  const config = await AiModel.getPublicConfig();
  if (!config || !config.capabilities.incidents) {
    return { incidents: 0, suggestions: 0, briefed: false };
  }

  const flapFrom = new Date(now.getTime() - FLAPPING_WINDOW_MINUTES * 60_000);
  const junctionFrom = new Date(now.getTime() - JUNCTION_WINDOW_MINUTES * 60_000);
  const [alerts, commands, junctions] = await Promise.all([
    fetchAlerts(flapFrom, true),
    fetchCommands(junctionFrom),
    fetchJunctions(junctionFrom),
  ]);

  let incidents = 0;
  let suggestions = 0;
  const expiresAt = new Date(now.getTime() + SUGGESTION_TTL_HOURS * 3_600_000);
  // An action switched to Off in AI control, or autonomy as a whole, means the
  // analysers write no suggestion of that kind. The incidents they group are
  // not AI changes and are written whatever the policy says.
  const may = {
    rule: mayPropose(config, 'rule'),
    mode: mayPropose(config, 'mode'),
    timing: mayPropose(config, 'timing'),
    wave: mayPropose(config, 'wave'),
  };
  // A finding that touches a junction outside the AI's scope is not the AI's to
  // raise. A finding that touches none — an alert-rule change — always is.
  const scoped = (junctionIds: string[]) => inAiScope(config, junctionIds);

  // ---- flapping hardware rules ----
  for (const finding of findFlappingRules({
    now,
    windowMinutes: FLAPPING_WINDOW_MINUTES,
    junctionCount: junctions.length,
    alerts,
  })) {
    const incident = await InboxModel.upsertIncident({
      key: finding.key,
      kind: 'flapping',
      title: finding.title,
      titleI18n: finding.titleI18n,
      severity: finding.severity,
      rules: [finding.rule],
      junctionIds: finding.junctionIds,
      analysis: finding.analysis,
      analysisI18n: finding.analysisI18n ?? null,
      confidence: finding.confidence,
      steps: [
        `Debounce ${finding.rule} by ${finding.debounceSeconds} s`,
        'Re-check the alert rate after one hour',
      ],
    });
    await InboxModel.linkAlerts(incident.id, finding.alertIds, true);
    incidents++;
    if (!may.rule) continue;

    const action = { rule: finding.rule, debounceS: finding.debounceSeconds };
    const ruleName = finding.rule.replace(/_/g, ' ');
    const title = `Debounce ${ruleName} to ${finding.debounceSeconds} s`;
    const why = [
      `${finding.openCount} alerts in ${FLAPPING_WINDOW_MINUTES / 60} hours across ${finding.junctionIds.length} junctions`,
      `median open time ${finding.medianOpenSeconds} s, p95 ${finding.p95OpenSeconds} s`,
      `${finding.selfCleared} of them cleared themselves in under two minutes`,
    ];
    await InboxModel.upsertSuggestion({
      key: `rule:${finding.rule}`,
      kind: 'rule',
      junctionIds: [],
      title,
      titleI18n: text(KEYS.debounce.title, title, {
        rule: ruleName,
        seconds: finding.debounceSeconds,
      }),
      why,
      whyI18n: [
        text(KEYS.debounce.whyCounts, why[0], {
          count: finding.openCount,
          hours: FLAPPING_WINDOW_MINUTES / 60,
          junctions: finding.junctionIds.length,
        }),
        text(KEYS.debounce.whyOpen, why[1], {
          median: finding.medianOpenSeconds,
          p95: finding.p95OpenSeconds,
        }),
        text(KEYS.debounce.whySelfCleared, why[2], { count: finding.selfCleared }),
      ],
      action,
      test: null,
      testReason: 'an alert-rule change has nothing to simulate',
      safety: safetyCheck(action, config.limits),
      confidence: finding.confidence,
      risk: 'low',
      source: 'analyser',
      expiresAt,
    });
    suggestions++;
  }

  // ---- several alerts at one junction ----
  // Read after the flapping pass, and only alerts that belong to no incident:
  // a muted alert, or one already folded into a network-wide pattern, says
  // nothing about this junction.
  const liveAlerts = await fetchUnlinkedAlerts(junctionFrom);
  for (const finding of findJunctionIncidents({
    now,
    windowMinutes: JUNCTION_WINDOW_MINUTES,
    alerts: liveAlerts,
    junctions: junctions.map((j) => ({ junctionId: j.junctionId, code: j.code, name: j.name })),
    commands,
  })) {
    const incident = await InboxModel.upsertIncident({
      key: finding.key,
      kind: 'junction',
      title: finding.title,
      titleI18n: finding.titleI18n,
      severity: finding.severity,
      rules: finding.rules,
      junctionIds: [finding.junctionId],
      analysis: finding.analysis,
      analysisI18n: finding.analysisI18n ?? null,
      confidence: finding.confidence,
      steps: ['Check the junction desk', 'Look at the history for the same window'],
    });
    await InboxModel.linkAlerts(incident.id, finding.alertIds, false);
    incidents++;
  }

  // ---- a junction left in fixed or manual timing ----
  for (const finding of may.mode
    ? findModeMismatches({
        now,
        windowMinutes: MODE_WINDOW_MINUTES,
        junctions,
      })
    : []) {
    const junction = junctions.find((j) => j.junctionId === finding.junctionId);
    if (!junction || !scoped([junction.junctionId])) continue;

    const legs = await pool.query<{ legs: number }>('SELECT legs FROM junction_def WHERE id = $1', [
      junction.junctionId,
    ]);
    const legCount = legs.rows[0]?.legs ?? 4;
    const demand = demandProfile(junction, legCount);
    const seed = seedFrom(`${junction.junctionId}:mode`);

    const action = { mode: 'actuated' };
    let test: unknown = null;
    let testReason: string | null = null;
    try {
      const variant = await ExperimentRunner.runVariant({
        junctionId: junction.junctionId,
        name: `Mode check: ${junction.code}`,
        seed,
        durationS: 900,
        demand,
        current: { mode: finding.mode as 'fixed' },
        proposed: { mode: 'actuated' },
        createdBy: 1,
      });
      test = {
        experimentId: variant.experimentId,
        now: {
          avgWait: variant.current.avgWait,
          p95Queue: variant.current.p95Queue,
          served: variant.current.served,
        },
        proposed: {
          avgWait: variant.proposed.avgWait,
          p95Queue: variant.proposed.p95Queue,
          served: variant.proposed.served,
        },
        changePct:
          variant.current.avgWait > 0
            ? ((variant.proposed.avgWait - variant.current.avgWait) / variant.current.avgWait) * 100
            : 0,
      };
    } catch (err) {
      testReason =
        err instanceof Error ? err.message : 'the simulator could not run this comparison';
      logger.warn({ err, junction: junction.junctionId }, 'mode variant run failed');
    }

    const why = [
      `Average wait ${finding.avgWait} s since the switch, vs ${finding.baselineWait} s under adaptive`,
      `${finding.ratio}× its own adaptive baseline`,
    ];
    await InboxModel.upsertSuggestion({
      key: finding.key,
      kind: 'mode',
      junctionIds: [junction.junctionId],
      title: finding.title,
      titleI18n: finding.titleI18n,
      why,
      whyI18n: [
        text(KEYS.mode.whyWait, why[0], {
          avgWait: finding.avgWait,
          baseline: finding.baselineWait,
        }),
        text(KEYS.mode.whyRatio, why[1], { ratio: finding.ratio }),
      ],
      action,
      test,
      testReason,
      safety: safetyCheck(action, config.limits),
      confidence: finding.confidence,
      risk: 'low',
      source: 'analyser',
      expiresAt,
    });
    suggestions++;
  }

  // ---- a phase that keeps reaching its maximum green ----
  for (const finding of may.timing
    ? findMaxOuts({
        now,
        windowMinutes: JUNCTION_WINDOW_MINUTES,
        junctions,
        maxCeil: config.limits.maxCeil,
      })
    : []) {
    const action = { phases: [{ idx: finding.phaseIndex, maxGreen: finding.proposedMaxGreen }] };
    const why = [
      `P${finding.phaseIndex + 1} ${finding.phaseI18n.text} reached its longest green in ${Math.round(finding.maxOutShare * 100)}% of recent greens`,
      `The new limit stays inside the configured ceiling of ${config.limits.maxCeil} s`,
    ];
    await InboxModel.upsertSuggestion({
      key: finding.key,
      kind: 'timing',
      junctionIds: [finding.junctionId],
      title: finding.title,
      titleI18n: finding.titleI18n,
      why,
      whyI18n: [
        text(KEYS.maxOut.whyShare, why[0], {
          phase: finding.phaseIndex + 1,
          percent: Math.round(finding.maxOutShare * 100),
          ...(finding.phaseI18n.params ?? {}),
        }),
        text(KEYS.maxOut.whyCeiling, why[1], { seconds: config.limits.maxCeil }),
      ],
      action,
      test: null,
      testReason: 'a controller cap cannot be compared in the single-junction simulator',
      safety: safetyCheck(action, config.limits),
      confidence: finding.confidence,
      risk: 'medium',
      source: 'analyser',
      expiresAt,
    });
    suggestions++;
  }

  // ---- corridors that would carry a green wave ----
  if (config.capabilities.wave && may.wave) {
    suggestions += await findWaveSuggestions(config, expiresAt);
  }

  // ---- the briefing, three times a day ----
  let briefed = false;
  if (config.capabilities.brief) {
    briefed = await maybeBrief(now);
  }

  return { incidents, suggestions, briefed };
}

/**
 * Corridors of three or more junctions on one road, with the offsets that
 * would carry a vehicle through every light at the progression speed. The
 * plan is a suggestion and nothing else: applying it needs coordinated
 * control in the controller, which this build does not have.
 */
async function findWaveSuggestions(config: AgentConfigLike, expiresAt: Date): Promise<number> {
  const limits = config.limits;
  const links = await pool.query<{
    a_id: string;
    b_id: string | null;
    a_leg: number;
    b_leg: number | null;
    road: string | null;
    length_m: number | null;
  }>('SELECT a_id, b_id, a_leg, b_leg, road, length_m FROM junction_link');

  const corridors = findCorridors(
    links.rows.map((row) => ({
      aId: row.a_id,
      bId: row.b_id ?? '',
      aLeg: row.a_leg,
      bLeg: row.b_leg ?? 0,
      road: row.road ?? '',
      lengthM: row.length_m ?? 0,
    }))
  );
  if (corridors.length === 0) return 0;

  let written = 0;
  for (const corridor of corridors) {
    // A corridor is in scope only when every junction on it is.
    if (!inAiScope(config, corridor.junctionIds)) continue;

    const junctions = await pool.query<{
      id: string;
      code: string;
      phases: JunctionPhase[];
      leg_names: string[];
      phase_idx: number;
      green: string;
    }>(
      `SELECT j.id, j.code, j.phases, j.leg_names, t.phase_idx, t.green
         FROM junction_def j
         LEFT JOIN phase_timing t ON t.junction_id = j.id
        WHERE j.id = ANY($1::text[])
        ORDER BY j.id, t.phase_idx`,
      [corridor.junctionIds]
    );

    const byJunction = new Map<
      string,
      { code: string; phases: JunctionPhase[]; legNames: string[]; greens: number[] }
    >();
    for (const row of junctions.rows) {
      const entry = byJunction.get(row.id) ?? {
        code: row.code,
        phases: row.phases ?? [],
        legNames: row.leg_names ?? [],
        greens: [],
      };
      entry.greens[row.phase_idx] = Number(row.green ?? 14);
      byJunction.set(row.id, entry);
    }

    const plan = planWave(
      corridor,
      [...byJunction.entries()].map(([junctionId, entry]) => ({
        junctionId,
        code: entry.code,
        phases: entry.phases,
        legNames: entry.legNames,
        greens: entry.greens,
      }))
    );
    if (!plan) continue;

    const action = waveAction(plan, corridor);
    const title = `Green wave on ${corridor.road}`;
    const why = [
      `${corridor.junctionIds.length} junctions on one road, ${corridor.lengths.join(' m and ')} m apart`,
      `Offsets ${plan.junctions
        .slice(1)
        .map((junction) => `${junction.code} +${junction.offsetS} s`)
        .join(', ')} for ${plan.speedKmh} km/h progression`,
      `Cycle held at ${plan.cycleS} s`,
    ];
    await InboxModel.upsertSuggestion({
      key: `wave:${corridor.road}`,
      kind: 'wave',
      junctionIds: corridor.junctionIds,
      title,
      titleI18n: text(KEYS.wave.title, title, { road: corridor.road }),
      why,
      whyI18n: [
        text(KEYS.wave.whyJunctions, why[0], {
          count: corridor.junctionIds.length,
          distances: corridor.lengths.map((length) => `${length} m`).join(' · '),
        }),
        text(KEYS.wave.whyOffsets, why[1], {
          offsets: plan.junctions
            .slice(1)
            .map((junction) => `${junction.code} +${junction.offsetS} s`)
            .join(', '),
          speed: plan.speedKmh,
        }),
        text(KEYS.wave.whyCycle, why[2], { seconds: plan.cycleS }),
      ],
      action,
      test: null,
      testReason: 'needs a corridor simulation',
      safety: safetyCheck(action, limits),
      confidence: 0.6,
      risk: 'medium',
      source: 'analyser',
      expiresAt,
    });
    written++;
  }
  return written;
}

const BRIEFING_HOURS = [6, 14, 22];

/** Writes the briefing when the clock has passed one of the three hours. */
async function maybeBrief(now: Date): Promise<boolean> {
  const dhakaHour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      hour: '2-digit',
      hour12: false,
    }).format(now)
  );
  if (!BRIEFING_HOURS.includes(dhakaHour)) return false;

  const latest = await InboxModel.listBriefings(1);
  if (latest.length > 0 && Date.parse(latest[0].created_at) > now.getTime() - 3_600_000) {
    return false;
  }

  return writeBriefing(now);
}

/** The figures of a window, for the junctions named or for the whole network. */
async function windowFigures(windowFrom: Date, junctionIds: string[] | null) {
  const scope = junctionIds === null ? '' : 'AND junction_id = ANY($2::text[])';
  const params = junctionIds === null ? [windowFrom] : [windowFrom, junctionIds];

  const [stats, busiest, alertCounts] = await Promise.all([
    pool.query<Record<string, unknown>>(
      `SELECT SUM(wait_interval * served_delta) / NULLIF(SUM(served_delta), 0) AS avg_wait,
              COALESCE(SUM(served_delta), 0) AS served
         FROM metrics_snapshots
        WHERE recorded_at >= $1 AND served_delta IS NOT NULL ${scope}`,
      params
    ),
    pool.query<Record<string, unknown>>(
      `SELECT j.code, j.name,
              percentile_cont(0.95) WITHIN GROUP (ORDER BY m.queue_max) AS p95
         FROM metrics_snapshots m JOIN junction_def j ON j.id = m.junction_id
        WHERE m.recorded_at >= $1 ${scope ? 'AND m.junction_id = ANY($2::text[])' : ''}
        GROUP BY j.code, j.name
        ORDER BY p95 DESC LIMIT 1`,
      params
    ),
    pool.query<Record<string, unknown>>(
      `SELECT COUNT(*)::int AS opened, COUNT(*) FILTER (WHERE muted)::int AS muted
         FROM alerts WHERE opened_at >= $1 ${scope}`,
      params
    ),
  ]);

  const row = stats.rows[0] ?? {};
  const alertRow = alertCounts.rows[0] ?? {};
  const top = busiest.rows[0];
  return {
    avgWait: Number(row.avg_wait ?? 0),
    served: Number(row.served ?? 0),
    busiest: top
      ? { code: String(top.code), name: String(top.name), p95Queue: Math.round(Number(top.p95)) }
      : null,
    alertsOpened: Number(alertRow.opened ?? 0),
    mutedAlerts: Number(alertRow.muted ?? 0),
  };
}

/** Open incidents and waiting suggestions that touch these junctions. */
async function openWork(junctionIds: string[] | null) {
  const incidents = await InboxModel.listIncidents(junctionIds, 50);
  const pending = await InboxModel.listSuggestions(junctionIds, 100, ['pending']);
  return {
    openIncidents: incidents
      .filter((incident) => incident.status === 'open')
      .map((incident) => ({ title: incident.title, severity: incident.severity })),
    pendingSuggestions: pending.length,
  };
}

/**
 * Writes the summary of the last eight hours. Called three times a day by the
 * schedule, and on demand from the inbox's "Regenerate".
 *
 * Administrators get the network briefing. Every maintainer gets one of their
 * own, for the zones they are assigned to and the shift they are on: same
 * figures, filtered, and with no line about what the AI spent.
 */
export async function writeBriefing(now: Date): Promise<boolean> {
  const config = await AiModel.getPublicConfig();
  if (!config?.capabilities.brief) return false;

  const windowFrom = new Date(now.getTime() - 8 * 3_600_000);
  const [network, networkWork, spend] = await Promise.all([
    windowFigures(windowFrom, null),
    openWork(null),
    AiModel.spendToday(),
  ]);

  await InboxModel.createBriefing(
    windowFrom,
    now,
    buildBriefing({
      windowFrom,
      windowTo: now,
      scope: 'network',
      ...network,
      ...networkWork,
      spendUsd: Number(spend.spent_usd),
    })
  );

  // One per maintainer who is assigned to at least one junction.
  const maintainers = await pool.query<{ id: number; junction_ids: string[] | null }>(
    `SELECT u.id,
            ARRAY(
              SELECT DISTINCT js.junction_id
                FROM maintainer_subsystem ms
                JOIN junction_subsystem js ON js.subsystem_id = ms.subsystem_id
               WHERE ms.user_id = u.id
            ) AS junction_ids
       FROM users u
      WHERE u.role = 'MAINTAINER' AND u.status = 'active'`
  );
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(now);

  for (const maintainer of maintainers.rows) {
    const junctionIds = maintainer.junction_ids ?? [];
    if (junctionIds.length === 0) continue;
    const [figures, work, shift] = await Promise.all([
      windowFigures(windowFrom, junctionIds),
      openWork(junctionIds),
      pool.query<{ kind: 'M' | 'E' | 'N' }>(
        'SELECT kind FROM shift WHERE user_id = $1 AND day = $2',
        [maintainer.id, today]
      ),
    ]);
    await InboxModel.createBriefing(
      windowFrom,
      now,
      buildBriefing({
        windowFrom,
        windowTo: now,
        scope: 'zones',
        ...figures,
        ...work,
        shift: shift.rows[0]?.kind ?? null,
        networkAvgWait: network.avgWait,
      }),
      maintainer.id
    );
  }
  return true;
}
