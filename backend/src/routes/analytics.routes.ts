import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { MetricsModel } from '../models/metrics.model';
import { JunctionModel } from '../models/junction.model';
import { AppError, asyncHandler } from '../lib/errors';
import { validate } from '../middleware/validate';

const router = Router();

/** Fixed, bounded choices. No free-form time expression ever reaches SQL. */
const WINDOWS = ['15m', '1h', '24h', '7d'] as const;
const WINDOW_MINUTES: Record<(typeof WINDOWS)[number], number> = {
  '15m': 15,
  '1h': 60,
  '24h': 1440,
  '7d': 10080,
};
const junctionIdSchema = z.string().regex(/^[a-z0-9_-]{1,32}$/);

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

/** Unknown junctions get a generic 404 — no echo of the supplied value. */
async function requireKnownJunction(id: string | undefined): Promise<void> {
  if (!id) return;
  const junction = await JunctionModel.getById(id);
  if (!junction) throw new AppError(404, 'Junction not found', 'NOT_FOUND');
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

export default router;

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
