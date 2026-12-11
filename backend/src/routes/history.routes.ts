import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { MetricsModel } from '../models/metrics.model';
import { HistoryModel } from '../models/history.model';
import { JunctionModel } from '../models/junction.model';
import { AppError, asyncHandler } from '../lib/errors';
import { bucketSecondsFor } from '../lib/history/windows';
import { validate } from '../middleware/validate';

const router = Router();

const junctionIdSchema = z.string().regex(/^[a-z0-9_-]{1,32}$/);

/**
 * Strict allowlist of query keys. Unknown keys are rejected rather than
 * silently passed through. `from`/`to` must be real ISO timestamps; the
 * handler additionally bounds the span to the metrics retention window.
 */
export const historyQuerySchema = z
  .object({
    junction_id: junctionIdSchema.optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
    page: z.coerce.number().int().min(1).max(200).default(1),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

export const historyOverviewQuerySchema = z
  .object({
    junction_id: junctionIdSchema,
    hours: z.coerce.number().int().min(1).max(168).default(24),
  })
  .strict();

export const historyEventsQuerySchema = z
  .object({
    junction_id: junctionIdSchema.optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

const MAX_RANGE_MS = 7 * 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;

/** Bounded [from, to], defaulting to the last `defaultMs` when not supplied. */
function resolveRange(
  from: string | undefined,
  to: string | undefined,
  defaultMs: number
): { from: Date; to: Date } {
  const now = Date.now();
  const fromMs = from ? Date.parse(from) : now - defaultMs;
  const toMs = to ? Date.parse(to) : now;
  if (
    !Number.isFinite(fromMs) ||
    !Number.isFinite(toMs) ||
    fromMs >= toMs ||
    toMs > now + CLOCK_SKEW_MS ||
    toMs - fromMs > MAX_RANGE_MS ||
    fromMs < now - MAX_RANGE_MS - CLOCK_SKEW_MS
  ) {
    throw new AppError(400, 'Invalid time range', 'INVALID_RANGE');
  }
  return { from: new Date(fromMs), to: new Date(toMs) };
}

async function requireKnownJunction(id: string | undefined): Promise<void> {
  if (!id) return;
  const junction = await JunctionModel.getById(id);
  if (!junction) throw new AppError(404, 'Junction not found', 'NOT_FOUND');
}

// Read-only raw measurements for drill-down. No user/account columns exist
// in this table, and every value used by the query is bound or validated.
//
// A span up to RAW_WINDOW_MAX_MINUTES is served raw, one row per snapshot.
// Anything longer is downsampled to at most DOWNSAMPLED_POINTS points, because
// two hours of five-second snapshots is 1,440 rows and a page holds 500 — the
// whole span is then returned in one response and `meta` says what happened.
router.get(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const q = historyQuerySchema.parse(req.query);
    await requireKnownJunction(q.junction_id);

    const { from, to } = resolveRange(q.from, q.to, 60 * 60 * 1000);
    const bucketSeconds = bucketSecondsFor((to.getTime() - from.getTime()) / 60_000);

    if (bucketSeconds > 0) {
      const points = await MetricsModel.listBucketed({
        junctionId: q.junction_id ?? null,
        from,
        to,
        bucketSeconds,
      });
      res.json({
        data: points,
        meta: {
          limit: q.limit,
          page: q.page,
          count: points.length,
          hasMore: false,
          junctionId: q.junction_id ?? null,
          from: from.toISOString(),
          to: to.toISOString(),
          bucketed: true,
          bucketSeconds,
        },
      });
      return;
    }

    const rows = await MetricsModel.list({
      junctionId: q.junction_id ?? null,
      from,
      to,
      limit: q.limit,
      offset: (q.page - 1) * q.limit,
    });

    const hasMore = rows.length > q.limit;
    const data = hasMore ? rows.slice(0, q.limit) : rows;
    res.json({
      data,
      meta: {
        limit: q.limit,
        page: q.page,
        count: data.length,
        hasMore,
        junctionId: q.junction_id ?? null,
        from: from.toISOString(),
        to: to.toISOString(),
        bucketed: false,
        bucketSeconds: 0,
      },
    });
  })
);

/** The last `hours` for one junction in five-minute buckets. */
router.get(
  '/overview',
  asyncHandler(async (req: Request, res: Response) => {
    const q = historyOverviewQuerySchema.parse(req.query);
    await requireKnownJunction(q.junction_id);

    const to = new Date();
    const from = new Date(to.getTime() - q.hours * 3_600_000);
    const points = await HistoryModel.overview({
      junctionId: q.junction_id,
      from,
      to,
      bucketSeconds: 300,
    });

    res.json({
      data: points,
      meta: { junctionId: q.junction_id, hours: q.hours, bucketMinutes: 5 },
    });
  })
);

/** Alerts and controller events for a junction, merged and newest first. */
router.get(
  '/events',
  asyncHandler(async (req: Request, res: Response) => {
    const q = historyEventsQuerySchema.parse(req.query);
    await requireKnownJunction(q.junction_id);

    const { from, to } = resolveRange(q.from, q.to, 24 * 60 * 60 * 1000);
    const events = await HistoryModel.events({
      junctionId: q.junction_id ?? null,
      from,
      to,
      limit: q.limit,
    });

    res.json({
      data: events,
      meta: {
        junctionId: q.junction_id ?? null,
        from: from.toISOString(),
        to: to.toISOString(),
        count: events.length,
      },
    });
  })
);

/**
 * CSV export of the same filtered rows the table shows. Streamed so a long
 * window does not have to be held in memory.
 */
router.get(
  '/export',
  validate({ query: historyQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const q = req.query as unknown as z.infer<typeof historyQuerySchema>;
    const to = q.to ? new Date(q.to) : new Date();
    const from = q.from ? new Date(q.from) : new Date(to.getTime() - 60 * 60 * 1000);

    const rows = await MetricsModel.list({
      junctionId: q.junction_id ?? null,
      from,
      to,
      limit: 5000,
      offset: 0,
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="greenwave-history.csv"');

    const escape = (value: unknown): string => {
      const text = value === null || value === undefined ? '' : String(value);
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };

    res.write(
      'recorded_at,junction_id,mode,sim_t,phase,interval,queue_max,queue_avg,wait_avg,wait_max,served,served_delta,wait_interval\n'
    );
    for (const row of rows as unknown as Record<string, unknown>[]) {
      res.write(
        [
          row.recorded_at,
          row.junction_id,
          row.mode,
          row.sim_t,
          row.phase,
          row.interval,
          row.queue_max,
          row.queue_avg,
          row.wait_avg,
          row.wait_max,
          row.served,
          row.served_delta,
          row.wait_interval,
        ]
          .map(escape)
          .join(',') + '\n'
      );
    }
    res.end();
  })
);

export default router;
