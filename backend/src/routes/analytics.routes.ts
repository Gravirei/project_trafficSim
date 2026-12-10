import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { MetricsModel } from '../models/metrics.model';
import { AnalyticsModel } from '../models/analytics.model';
import { EventLogModel } from '../models/eventLog.model';
import { JunctionModel } from '../models/junction.model';
import { CONTROL_RELEASES } from '../lib/controlReleases';
import { AppError, asyncHandler } from '../lib/errors';
import { validate } from '../middleware/validate';

const router = Router();

/** Fixed, bounded choices. No free-form time expression ever reaches SQL. */
const WINDOWS = ['15m', '1h', '6h', '24h', '7d'] as const;
type Window = (typeof WINDOWS)[number];
const WINDOW_MINUTES: Record<Window, number> = {
  '15m': 15,
  '1h': 60,
  '6h': 360,
  '24h': 1440,
  '7d': 10080,
};
/** A bucket the trend chart can still read: 1 h → 1 min, 6 h → 5 min, else hourly. */
const BUCKET_MINUTES: Record<Window, number> = {
  '15m': 1,
  '1h': 1,
  '6h': 5,
  '24h': 60,
  '7d': 60,
};

const MODES = ['fixed', 'actuated', 'ai', 'manual'] as const;
const junctionIdSchema = z.string().regex(/^[a-z0-9_-]{1,32}$/);

const modesSchema = z
  .string()
  .optional()
  .transform((value) => (value ? value.split(',').filter(Boolean) : null))
  .refine(
    (list) => list === null || list.every((mode) => (MODES as readonly string[]).includes(mode)),
    { message: 'unknown control mode' }
  );

export const analyticsSummaryQuerySchema = z
  .object({
    window: z.enum(WINDOWS).default('1h'),
    junction_id: junctionIdSchema.optional(),
  })
  .strict();

export const analyticsSeriesQuerySchema = analyticsSummaryQuerySchema
  .extend({
    bucket: z.enum(['1', '5', '15', '60']).default('15'),
  })
  .strict();

export const analyticsModeQuerySchema = analyticsSummaryQuerySchema;

/** Every page-level query takes the same three filters. */
export const analyticsFilterQuerySchema = z
  .object({
    window: z.enum(WINDOWS).default('24h'),
    junction_id: junctionIdSchema.optional(),
    modes: modesSchema,
  })
  .strict();

/**
 * Alerts carry no control mode — a rule fires on telemetry, not on who is
 * driving the controller — so this endpoint takes the window and the junction
 * only. Accepting a mode filter here and ignoring it would be a silent lie.
 */
export const analyticsAlertsQuerySchema = z
  .object({
    window: z.enum(WINDOWS).default('24h'),
    junction_id: junctionIdSchema.optional(),
  })
  .strict();

/** Unknown junctions get a generic 404 — no echo of the supplied value. */
async function requireKnownJunction(id: string | undefined): Promise<void> {
  if (!id) return;
  const junction = await JunctionModel.getById(id);
  if (!junction) throw new AppError(404, 'Junction not found', 'NOT_FOUND');
}

function toFilter(q: { window: Window; junction_id?: string; modes?: string[] | null }): {
  from: Date;
  to: Date;
  junctionId: string | null;
  modes: string[] | null;
  minutes: number;
} {
  const minutes = WINDOW_MINUTES[q.window];
  const to = new Date();
  return {
    from: new Date(to.getTime() - minutes * 60_000),
    to,
    junctionId: q.junction_id ?? null,
    modes: q.modes ?? null,
    minutes,
  };
}

// Aggregated KPIs for the dashboard. Both roles may read; no account data is
// selected anywhere in this route.
router.get(
  '/summary',
  asyncHandler(async (req: Request, res: Response) => {
    const q = analyticsSummaryQuerySchema.parse(req.query);
    await requireKnownJunction(q.junction_id);

    const minutes = WINDOW_MINUTES[q.window];
    const summary = await MetricsModel.summary({ minutes, junctionId: q.junction_id ?? null });
    const byJunction = q.junction_id ? [] : await MetricsModel.byJunction(minutes);

    res.json({
      data: {
        window: q.window,
        junctionId: q.junction_id ?? null,
        avgWait: summary.avgWait,
        p95Queue: summary.p95Queue,
        peakQueue: summary.peakQueue,
        avgQueue: summary.avgQueue,
        samples: summary.samples,
        served: summary.served,
        pedCalls: summary.pedCalls,
        preempts: summary.preempts,
        byJunction,
      },
      meta: { windowMinutes: minutes, generatedAt: new Date().toISOString() },
    });
  })
);

// Time-bucketed trend points for charts. Bucket is an enum, never SQL text.
router.get(
  '/series',
  asyncHandler(async (req: Request, res: Response) => {
    const q = analyticsSeriesQuerySchema.parse(req.query);
    await requireKnownJunction(q.junction_id);

    const points = await MetricsModel.series({
      minutes: WINDOW_MINUTES[q.window],
      bucketSeconds: Number(q.bucket) * 60,
      junctionId: q.junction_id ?? null,
    });

    res.json({
      data: points,
      meta: {
        window: q.window,
        bucketMinutes: Number(q.bucket),
        junctionId: q.junction_id ?? null,
        count: points.length,
      },
    });
  })
);

// ---------------------------------------------------------------- page data
// One endpoint per group of panels, so a slow or failing query blanks its own
// panels rather than the whole page.

/** Headline figures for the KPI strip. */
router.get(
  '/kpis',
  asyncHandler(async (req: Request, res: Response) => {
    const q = analyticsFilterQuerySchema.parse(req.query);
    await requireKnownJunction(q.junction_id);
    const f = toFilter(q);
    const kpis = await AnalyticsModel.kpis(f);

    res.json({
      data: {
        ...kpis,
        /** Vehicles per hour across the whole window. */
        throughput: f.minutes > 0 ? (kpis.served * 60) / f.minutes : 0,
        windowed: kpis.windowedSamples > 0,
      },
      meta: { window: q.window, windowMinutes: f.minutes, from: f.from, to: f.to },
    });
  })
);

/** The bucketed series for all four metrics, plus the chart annotations. */
router.get(
  '/trend',
  asyncHandler(async (req: Request, res: Response) => {
    const q = analyticsFilterQuerySchema.parse(req.query);
    await requireKnownJunction(q.junction_id);
    const f = toFilter(q);
    const bucketMinutes = BUCKET_MINUTES[q.window];

    const [points, restarts] = await Promise.all([
      AnalyticsModel.trend(f, bucketMinutes),
      EventLogModel.restarts({ from: f.from, to: f.to, junctionId: f.junctionId }),
    ]);

    const releases = CONTROL_RELEASES.filter((release) => {
      const at = Date.parse(release.at);
      return at >= f.from.getTime() && at <= f.to.getTime();
    });

    res.json({
      data: { points, annotations: { releases, restarts } },
      meta: { window: q.window, bucketMinutes, junctionId: f.junctionId },
    });
  })
);

/** Average queue per junction per hour. */
router.get(
  '/heatmap',
  asyncHandler(async (req: Request, res: Response) => {
    const q = analyticsFilterQuerySchema.parse(req.query);
    await requireKnownJunction(q.junction_id);
    res.json({ data: await AnalyticsModel.heatmap(toFilter(q)) });
  })
);

/** Wait percentiles per mode and the peak-queue histogram. */
router.get(
  '/distributions',
  asyncHandler(async (req: Request, res: Response) => {
    const q = analyticsFilterQuerySchema.parse(req.query);
    await requireKnownJunction(q.junction_id);
    res.json({ data: await AnalyticsModel.distributions(toFilter(q)) });
  })
);

/** Per-junction figures for the ranking, the bubble chart and the insights. */
router.get(
  '/junctions',
  asyncHandler(async (req: Request, res: Response) => {
    const q = analyticsFilterQuerySchema.parse(req.query);
    await requireKnownJunction(q.junction_id);
    res.json({ data: await AnalyticsModel.junctions(toFilter(q)) });
  })
);

/** Alerts opened per hour, split by rule. */
router.get(
  '/alerts',
  asyncHandler(async (req: Request, res: Response) => {
    const q = analyticsAlertsQuerySchema.parse(req.query);
    await requireKnownJunction(q.junction_id);
    res.json({ data: await AnalyticsModel.alertsByHour(toFilter(q)) });
  })
);

/** Performance grouped by the control mode that produced it. */
router.get(
  '/modes',
  validate({ query: analyticsModeQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const q = req.query as z.infer<typeof analyticsModeQuerySchema>;
    const minutes = WINDOW_MINUTES[q.window];
    res.json({
      data: await MetricsModel.byMode({ minutes, junctionId: q.junction_id ?? null }),
    });
  })
);

/** Vehicles offered against vehicles served, per junction. */
router.get(
  '/demand',
  validate({ query: analyticsModeQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const q = req.query as z.infer<typeof analyticsModeQuerySchema>;
    res.json({ data: await MetricsModel.demandVsThroughput(WINDOW_MINUTES[q.window]) });
  })
);

export default router;
