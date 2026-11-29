import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { MetricsModel } from '../models/metrics.model';
import { JunctionModel } from '../models/junction.model';
import { AppError, asyncHandler } from '../lib/errors';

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

const MAX_RANGE_MS = 7 * 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;

// GET /api/history?junction_id=cross&limit=100&page=1&from=...&to=...
// Read-only raw measurements for drill-down. No user/account columns exist
// in this table, and every value used by the query is bound or validated.
router.get(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const q = historyQuerySchema.parse(req.query);

    if (q.junction_id) {
      const junction = await JunctionModel.getById(q.junction_id);
      if (!junction) throw new AppError(404, 'Junction not found', 'NOT_FOUND');
    }

    const now = Date.now();
    const fromMs = q.from ? Date.parse(q.from) : now - 60 * 60 * 1000;
    const toMs = q.to ? Date.parse(q.to) : now;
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

    const rows = await MetricsModel.list({
      junctionId: q.junction_id ?? null,
      from: new Date(fromMs),
      to: new Date(toMs),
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
        from: new Date(fromMs).toISOString(),
        to: new Date(toMs).toISOString(),
      },
    });
  })
);

export default router;
