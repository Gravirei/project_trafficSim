import pool from '../../config/db';
import { CONTROL_RELEASES } from '../controlReleases';
import { dhakaParts } from '../maintainers/time';
import { schedule } from '../maintainers/service';

/**
 * Period summaries: what the network did over a day, a week or a month.
 *
 * The numbers come from the database and nowhere else. A finished day is kept
 * in `daily_summary`, so a month is a handful of rows; today is computed with
 * the same query, so a summary never reads a stale row.
 */

const DHAKA = 'Asia/Dhaka';
const DAY_MS = 86_400_000;

export interface DailyRow {
  junctionId: string;
  day: string;
  /** Null when the day's snapshots carry no per-sample deltas. */
  served: number | null;
  /** How many snapshots carried a delta. */
  deltaSamples: number;
  waitWeighted: number | null;
  p95Queue: number | null;
  peakQueue: number | null;
  alerts: Record<string, number>;
  mutedAlerts: number;
  incidents: number;
  restarts: number;
  modeMinutes: Record<string, number>;
  aiDecisions: number;
  aiActions: number;
  samples: number;
  firstAt: string | null;
  lastAt: string | null;
}

/** A DATE column arrives as a Date at local midnight; read it with local getters. */
function dayString(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10);
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${value.getFullYear()}-${month}-${day}`;
}

function round(value: unknown, digits = 1): number | null {
  // A SUM over no rows is NULL, and that is not zero.
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

/** The Dhaka day an instant falls in. */
export function dhakaDay(at: Date): string {
  return dhakaParts(at).day;
}

export function addDays(day: string, delta: number): string {
  return new Date(new Date(`${day}T00:00:00Z`).getTime() + delta * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** The first moment the network has any data at all. */
export async function firstDataAt(): Promise<string | null> {
  const result = await pool.query<{ at: Date | null }>(
    'SELECT MIN(recorded_at) AS at FROM metrics_snapshots'
  );
  return result.rows[0]?.at ? result.rows[0].at.toISOString() : null;
}

/**
 * One junction on one Dhaka day, computed from the raw tables. This is what
 * the nightly job stores and what "today" is answered from.
 */
export async function computeDay(junctionId: string, day: string): Promise<DailyRow> {
  const [metrics, modes, alerts, incidents, restarts, decisions, actions] = await Promise.all([
    pool.query<{
      served: string;
      delta_samples: string;
      wait_weighted: string | null;
      p95_queue: string | null;
      peak_queue: string | null;
      samples: string;
      first_at: Date | null;
      last_at: Date | null;
    }>(
      `SELECT COALESCE(SUM(served_delta), 0)::text AS served,
              COUNT(served_delta)::text AS delta_samples,
              (SUM(wait_interval * served_delta) / NULLIF(SUM(served_delta), 0))::text AS wait_weighted,
              percentile_cont(0.95) WITHIN GROUP (ORDER BY queue_max)::text AS p95_queue,
              MAX(queue_max)::text AS peak_queue,
              COUNT(*)::text AS samples,
              MIN(recorded_at) AS first_at,
              MAX(recorded_at) AS last_at
         FROM metrics_snapshots
        WHERE junction_id = $1
          AND (recorded_at AT TIME ZONE '${DHAKA}')::date = $2::date`,
      [junctionId, day]
    ),
    pool.query<{ mode: string; minutes: string }>(
      `WITH ordered AS (
         SELECT mode, recorded_at, LEAD(recorded_at) OVER (ORDER BY recorded_at) AS next_at
           FROM metrics_snapshots
          WHERE junction_id = $1
            AND (recorded_at AT TIME ZONE '${DHAKA}')::date = $2::date
       )
       SELECT mode,
              SUM(LEAST(EXTRACT(EPOCH FROM (COALESCE(next_at, recorded_at) - recorded_at)), 1800) / 60)::text AS minutes
         FROM ordered GROUP BY mode`,
      [junctionId, day]
    ),
    pool.query<{ rule: string; muted: boolean; n: string }>(
      `SELECT rule, muted, COUNT(*)::text AS n
         FROM alerts
        WHERE junction_id = $1
          AND (opened_at AT TIME ZONE '${DHAKA}')::date = $2::date
        GROUP BY rule, muted`,
      [junctionId, day]
    ),
    pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM incident
        WHERE $1 = ANY(junction_ids)
          AND (opened_at AT TIME ZONE '${DHAKA}')::date = $2::date`,
      [junctionId, day]
    ),
    pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM event_log
        WHERE junction_id = $1 AND tag = 'sys' AND msg LIKE 'Simulator started%'
          AND (recorded_at AT TIME ZONE '${DHAKA}')::date = $2::date`,
      [junctionId, day]
    ),
    pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM ai_decision
        WHERE junction_id = $1
          AND (decided_at AT TIME ZONE '${DHAKA}')::date = $2::date`,
      [junctionId, day]
    ),
    pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM audit_log
        WHERE junction_id = $1 AND after->>'via' = 'ai'
          AND (created_at AT TIME ZONE '${DHAKA}')::date = $2::date`,
      [junctionId, day]
    ),
  ]);

  const row = metrics.rows[0];
  const deltaSamples = Number(row?.delta_samples ?? 0);
  const alertCounts: Record<string, number> = {};
  let muted = 0;
  for (const alert of alerts.rows) {
    if (alert.muted) muted += Number(alert.n);
    else alertCounts[alert.rule] = (alertCounts[alert.rule] ?? 0) + Number(alert.n);
  }
  const modeMinutes: Record<string, number> = {};
  for (const mode of modes.rows) modeMinutes[mode.mode] = round(mode.minutes, 1) ?? 0;

  return {
    junctionId,
    day,
    served: deltaSamples > 0 ? Number(row?.served ?? 0) : null,
    deltaSamples,
    waitWeighted: round(row?.wait_weighted, 2),
    p95Queue: round(row?.p95_queue, 1),
    peakQueue: round(row?.peak_queue, 1),
    alerts: alertCounts,
    mutedAlerts: muted,
    incidents: Number(incidents.rows[0]?.n ?? 0),
    restarts: Number(restarts.rows[0]?.n ?? 0),
    modeMinutes,
    aiDecisions: Number(decisions.rows[0]?.n ?? 0),
    aiActions: Number(actions.rows[0]?.n ?? 0),
    samples: Number(row?.samples ?? 0),
    firstAt: row?.first_at ? row.first_at.toISOString() : null,
    lastAt: row?.last_at ? row.last_at.toISOString() : null,
  };
}

/** Stores one finished day. */
export async function writeDay(row: DailyRow): Promise<void> {
  await pool.query(
    `INSERT INTO daily_summary (
       junction_id, day, served, delta_samples, wait_weighted, p95_queue, peak_queue, alerts, muted_alerts,
       incidents, restarts, mode_minutes, ai_decisions, ai_actions, samples, first_at, last_at, computed_at
     ) VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12::jsonb, $13, $14, $15, $16, $17, NOW())
     ON CONFLICT (junction_id, day) DO UPDATE SET
       served = EXCLUDED.served, delta_samples = EXCLUDED.delta_samples,
       wait_weighted = EXCLUDED.wait_weighted,
       p95_queue = EXCLUDED.p95_queue, peak_queue = EXCLUDED.peak_queue,
       alerts = EXCLUDED.alerts, muted_alerts = EXCLUDED.muted_alerts,
       incidents = EXCLUDED.incidents, restarts = EXCLUDED.restarts,
       mode_minutes = EXCLUDED.mode_minutes, ai_decisions = EXCLUDED.ai_decisions,
       ai_actions = EXCLUDED.ai_actions, samples = EXCLUDED.samples,
       first_at = EXCLUDED.first_at, last_at = EXCLUDED.last_at, computed_at = NOW()`,
    [
      row.junctionId,
      row.day,
      row.served,
      row.deltaSamples,
      row.waitWeighted,
      row.p95Queue,
      row.peakQueue,
      JSON.stringify(row.alerts),
      row.mutedAlerts,
      row.incidents,
      row.restarts,
      JSON.stringify(row.modeMinutes),
      row.aiDecisions,
      row.aiActions,
      row.samples,
      row.firstAt,
      row.lastAt,
    ]
  );
}

/** Fills one day for every junction. */
export async function fillDay(day: string): Promise<number> {
  const junctions = await pool.query<{ id: string }>('SELECT id FROM junction_def ORDER BY id');
  for (const junction of junctions.rows) {
    await writeDay(await computeDay(junction.id, day));
  }
  return junctions.rows.length;
}

/** Fills every finished day the data covers. */
export async function backfill(
  from?: string,
  to?: string
): Promise<{ days: number; junctions: number }> {
  const first = from ?? (await firstDataAt())?.slice(0, 10);
  if (!first) return { days: 0, junctions: 0 };
  const last = to ?? addDays(dhakaDay(new Date()), -1);

  let days = 0;
  let junctions = 0;
  for (let day = first; day <= last; day = addDays(day, 1)) {
    junctions = await fillDay(day);
    days++;
  }
  return { days, junctions };
}

export type SummaryPreset = 'today' | '7d' | 'month' | 'day' | 'range';

export interface SummaryQuery {
  preset: SummaryPreset;
  date?: string;
  from?: string;
  to?: string;
  junctionIds: string[] | null;
}

export interface SummaryKpi {
  value: string;
  label: string;
  delta: string | null;
  tone: 'good' | 'bad' | '';
}

export interface SummaryPayload {
  preset: SummaryPreset;
  range: { from: string; to: string; label: string };
  coverage: { firstDataAt: string | null; note: string | null };
  kpis: SummaryKpi[];
  series: Array<{ at: string; label: string; wait: number | null }>;
  seriesKind: 'hourly' | 'daily';
  facts: {
    worstJunction: { code: string; name: string; avgWaitS: number } | null;
    bestJunction: { code: string; name: string; avgWaitS: number } | null;
    openAlerts: number;
    mutedAlerts: number;
    incidents: number;
    restarts: number;
    release: { at: string; label: string } | null;
    modeChangesStillActive: Array<{ code: string; mode: string }>;
    scheduleGaps: Array<{ day: string; shift: string }>;
    aiDecisions: number;
    aiActions: number;
    alertsByRule: Record<string, number>;
  };
}

/** How many times the backend came back, counted once however many junctions restarted. */
async function distinctRestarts(
  from: string,
  to: string,
  junctionIds: string[] | null
): Promise<number> {
  const result = await pool.query<{ n: string }>(
    `SELECT COUNT(DISTINCT date_trunc('minute', recorded_at))::text AS n
       FROM event_log
      WHERE tag = 'sys' AND msg LIKE 'Simulator started%'
        AND (recorded_at AT TIME ZONE '${DHAKA}')::date >= $1::date
        AND (recorded_at AT TIME ZONE '${DHAKA}')::date <= $2::date
        AND ($3::text[] IS NULL OR junction_id = ANY($3::text[]))`,
    [from, to, junctionIds]
  );
  return Number(result.rows[0]?.n ?? 0);
}

function dayLabel(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

function compact(value: number): string {
  if (value >= 1_000_000) return `${round(value / 1_000_000, 1)}M`;
  if (value >= 10_000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${round(value / 1000, 1)}k`;
  return String(Math.round(value));
}

function seconds(value: number | null): string {
  return value === null ? '—' : `${round(value, 1)} s`;
}

function deltaText(now: number | null, before: number | null, unit = ''): SummaryKpi['delta'] {
  if (now === null || before === null || before === 0) return null;
  const pct = ((now - before) / before) * 100;
  if (Math.abs(pct) < 1) return 'no change';
  return `${pct > 0 ? '+' : '−'}${Math.abs(Math.round(pct))}%${unit ? ` ${unit}` : ''}`;
}

/** The rows for a range: stored days, with today computed live. */
async function rowsFor(
  from: string,
  to: string,
  junctionIds: string[] | null
): Promise<DailyRow[]> {
  const today = dhakaDay(new Date());
  const stored = await pool.query<{
    junction_id: string;
    day: Date | string;
    served: number | null;
    delta_samples: number;
    wait_weighted: string | null;
    p95_queue: string | null;
    peak_queue: string | null;
    alerts: Record<string, number>;
    muted_alerts: number;
    incidents: number;
    restarts: number;
    mode_minutes: Record<string, number>;
    ai_decisions: number;
    ai_actions: number;
    samples: number;
    first_at: Date | null;
    last_at: Date | null;
  }>(
    `SELECT junction_id, day, served, wait_weighted, p95_queue, peak_queue, alerts, muted_alerts,
            incidents, restarts, mode_minutes, ai_decisions, ai_actions, samples, first_at, last_at
       FROM daily_summary
      WHERE day >= $1::date AND day <= $2::date
        AND ($3::text[] IS NULL OR junction_id = ANY($3::text[]))`,
    [from, to, junctionIds]
  );

  const rows: DailyRow[] = stored.rows.map((row) => ({
    junctionId: row.junction_id,
    day: dayString(row.day),
    served: row.served === null ? null : Number(row.served),
    deltaSamples: Number(row.delta_samples),
    waitWeighted: round(row.wait_weighted, 2),
    p95Queue: round(row.p95_queue, 1),
    peakQueue: round(row.peak_queue, 1),
    alerts: row.alerts ?? {},
    mutedAlerts: Number(row.muted_alerts),
    incidents: Number(row.incidents),
    restarts: Number(row.restarts),
    modeMinutes: row.mode_minutes ?? {},
    aiDecisions: Number(row.ai_decisions),
    aiActions: Number(row.ai_actions),
    samples: Number(row.samples),
    firstAt: row.first_at ? row.first_at.toISOString() : null,
    lastAt: row.last_at ? row.last_at.toISOString() : null,
  }));

  if (to >= today) {
    const junctions = await pool.query<{ id: string }>(
      'SELECT id FROM junction_def WHERE ($1::text[] IS NULL OR id = ANY($1::text[]))',
      [junctionIds]
    );
    for (const junction of junctions.rows) {
      rows.push(await computeDay(junction.id, today));
    }
  }
  return rows;
}

/** The weighted mean wait over a set of rows. */
function weightedWait(rows: DailyRow[]): number | null {
  let weight = 0;
  let total = 0;
  for (const row of rows) {
    if (row.waitWeighted === null || row.served === null || row.served <= 0) continue;
    weight += row.served;
    total += row.waitWeighted * row.served;
  }
  return weight > 0 ? round(total / weight, 2) : null;
}

function rangeOf(query: SummaryQuery): { from: string; to: string; label: string } {
  const today = dhakaDay(new Date());
  switch (query.preset) {
    case 'today':
      return { from: today, to: today, label: `Today · ${dayLabel(today)}` };
    case 'day': {
      const day = query.date ?? today;
      return { from: day, to: day, label: dayLabel(day) };
    }
    case '7d': {
      const from = addDays(today, -6);
      return { from, to: today, label: `${dayLabel(from)} – ${dayLabel(today)}` };
    }
    case 'month': {
      const from = `${today.slice(0, 7)}-01`;
      return { from, to: today, label: `${dayLabel(from)} – ${dayLabel(today)}` };
    }
    case 'range':
    default: {
      const to = query.to ?? today;
      const from = query.from ?? addDays(to, -6);
      return { from, to, label: `${dayLabel(from)} – ${dayLabel(to)}` };
    }
  }
}

/**
 * The summary the card shows and the model is given.
 *
 * Every number here is read from the database. The model writes sentences from
 * the `facts`; it never supplies a figure of its own.
 */
export async function summarize(query: SummaryQuery): Promise<SummaryPayload> {
  const range = rangeOf(query);
  const oneDay = range.from === range.to;
  const [rows, first] = await Promise.all([
    rowsFor(range.from, range.to, query.junctionIds),
    firstDataAt(),
  ]);

  const inRange = rows.filter((row) => row.day >= range.from && row.day <= range.to);
  const servedRows = inRange.filter((row) => row.served !== null);
  const served = servedRows.reduce((sum, row) => sum + (row.served ?? 0), 0);
  const wait = weightedWait(inRange);
  const incidents = inRange.reduce((sum, row) => sum + row.incidents, 0);
  const restarts = await distinctRestarts(range.from, range.to, query.junctionIds);

  // The same length of time immediately before, for the deltas.
  const span =
    Math.round(
      (new Date(`${range.to}T00:00:00Z`).getTime() -
        new Date(`${range.from}T00:00:00Z`).getTime()) /
        DAY_MS
    ) + 1;
  const beforeFrom = addDays(range.from, -span);
  const beforeTo = addDays(range.from, -1);
  const before =
    beforeTo >= (first?.slice(0, 10) ?? '9999')
      ? (await rowsFor(beforeFrom, beforeTo, query.junctionIds)).filter(
          (row) => row.day >= beforeFrom && row.day <= beforeTo
        )
      : [];
  const beforeWait = weightedWait(before);
  const beforeServed = before.reduce((sum, row) => sum + (row.served ?? 0), 0);
  const beforeIncidents = before.reduce((sum, row) => sum + row.incidents, 0);
  const beforeRestarts =
    before.length > 0 ? await distinctRestarts(beforeFrom, beforeTo, query.junctionIds) : 0;

  // The series: hourly for one day, daily otherwise.
  let series: SummaryPayload['series'] = [];
  if (oneDay) {
    const hourly = await pool.query<{ hour: string; wait: string | null }>(
      `SELECT to_char(date_trunc('hour', recorded_at AT TIME ZONE '${DHAKA}'), 'HH24:00') AS hour,
              (SUM(wait_interval * served_delta) / NULLIF(SUM(served_delta), 0))::text AS wait
         FROM metrics_snapshots
        WHERE (recorded_at AT TIME ZONE '${DHAKA}')::date = $1::date
          AND ($2::text[] IS NULL OR junction_id = ANY($2::text[]))
        GROUP BY 1 ORDER BY 1`,
      [range.from, query.junctionIds]
    );
    series = hourly.rows.map((row) => ({
      at: row.hour,
      label: row.hour,
      wait: round(row.wait, 1),
    }));
  } else {
    const byDay = new Map<string, DailyRow[]>();
    for (const row of inRange) byDay.set(row.day, [...(byDay.get(row.day) ?? []), row]);
    for (let day = range.from; day <= range.to; day = addDays(day, 1)) {
      series.push({ at: day, label: dayLabel(day), wait: weightedWait(byDay.get(day) ?? []) });
    }
  }

  // The junctions at the two ends of the range's wait.
  const perJunction = new Map<string, DailyRow[]>();
  for (const row of inRange) {
    perJunction.set(row.junctionId, [...(perJunction.get(row.junctionId) ?? []), row]);
  }
  const ranked = [...perJunction.entries()]
    .map(([id, list]) => ({ id, wait: weightedWait(list) }))
    .filter((entry): entry is { id: string; wait: number } => entry.wait !== null)
    .sort((a, b) => b.wait - a.wait);
  const codes = await pool.query<{ id: string; code: string; name: string }>(
    'SELECT id, code, name FROM junction_def'
  );
  const codeOf = new Map(codes.rows.map((row) => [row.id, row]));
  const describe = (entry: { id: string; wait: number } | undefined) =>
    entry && codeOf.get(entry.id)
      ? { code: codeOf.get(entry.id)!.code, name: codeOf.get(entry.id)!.name, avgWaitS: entry.wait }
      : null;

  const alertsByRule: Record<string, number> = {};
  let mutedAlerts = 0;
  for (const row of inRange) {
    mutedAlerts += row.mutedAlerts;
    for (const [rule, count] of Object.entries(row.alerts)) {
      alertsByRule[rule] = (alertsByRule[rule] ?? 0) + count;
    }
  }

  const [openAlerts, modeRows, week] = await Promise.all([
    pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM alerts
        WHERE state = 'open' AND NOT muted
          AND ($1::text[] IS NULL OR junction_id = ANY($1::text[]))`,
      [query.junctionIds]
    ),
    pool.query<{ code: string; mode: string }>(
      `SELECT DISTINCT ON (m.junction_id) j.code, m.mode
         FROM metrics_snapshots m JOIN junction_def j ON j.id = m.junction_id
        WHERE ($1::text[] IS NULL OR m.junction_id = ANY($1::text[]))
        ORDER BY m.junction_id, m.recorded_at DESC`,
      [query.junctionIds]
    ),
    schedule(null),
  ]);

  const release =
    CONTROL_RELEASES.find(
      (entry) =>
        entry.at >= `${range.from}T00:00:00+06:00` && entry.at <= `${range.to}T23:59:59+06:00`
    ) ?? null;

  const gaps: Array<{ day: string; shift: string }> = [];
  for (const day of week.onDuty) {
    for (const kind of ['M', 'E', 'N'] as const) {
      if (day[kind] === 0) gaps.push({ day: day.day, shift: kind });
    }
  }

  const firstDay = first ? first.slice(0, 10) : null;
  const coverageNote =
    firstDay && firstDay > range.from
      ? `Data only starts on ${dayLabel(firstDay)} at ${new Date(first!).toLocaleTimeString(
          'en-GB',
          {
            hour: '2-digit',
            minute: '2-digit',
            timeZone: DHAKA,
          }
        )}, so this covers less than the period asked for.`
      : null;

  return {
    preset: query.preset,
    range,
    coverage: { firstDataAt: first, note: coverageNote },
    kpis: [
      {
        value: seconds(wait),
        label: 'avg wait',
        delta: deltaText(wait, beforeWait, 'vs the period before'),
        tone: wait === null ? '' : wait > 60 ? 'bad' : wait < 30 ? 'good' : '',
      },
      {
        value: servedRows.length > 0 ? compact(served) : '—',
        label: 'vehicles served',
        delta: deltaText(served, beforeServed > 0 ? beforeServed : null),
        tone: '',
      },
      {
        value: String(incidents),
        label: 'incidents',
        delta: before.length > 0 ? `${beforeIncidents} before` : null,
        tone: incidents > 0 ? 'bad' : '',
      },
      {
        value: String(restarts),
        label: 'backend restarts',
        delta: before.length > 0 ? `${beforeRestarts} before` : null,
        tone: restarts > 0 ? 'bad' : '',
      },
    ],
    series,
    seriesKind: oneDay ? 'hourly' : 'daily',
    facts: {
      worstJunction: describe(ranked[0]),
      bestJunction: describe(ranked[ranked.length - 1]),
      openAlerts: Number(openAlerts.rows[0]?.n ?? 0),
      mutedAlerts,
      incidents,
      restarts,
      release,
      modeChangesStillActive: modeRows.rows
        .filter((row) => row.mode !== 'actuated')
        .map((row) => ({ code: row.code, mode: row.mode })),
      scheduleGaps: gaps.slice(0, 12),
      aiDecisions: inRange.reduce((sum, row) => sum + row.aiDecisions, 0),
      aiActions: inRange.reduce((sum, row) => sum + row.aiActions, 0),
      alertsByRule,
    },
  };
}
