import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { AiModel } from '../models/ai.model';
import { simServer } from '../engine/simServer';
import { authenticate, authorize, requireUsableAccount } from '../middleware/auth';
import { canControlJunction } from '../lib/access';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';

const router = Router();

router.use(authenticate, requireUsableAccount);

const configSchema = z
  .object({
    enabled: z.boolean().optional(),
    baseUrl: z.string().url().max(200).optional(),
    model: z.string().min(1).max(80).optional(),
    apiKey: z.string().min(8).max(400).nullable().optional(),
    reviewIntervalS: z.number().int().min(60).max(86_400).optional(),
    dailyCapUsd: z.number().positive().max(1000).optional(),
  })
  .strict();

const limitSchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });

export { configSchema };

/** The key is never returned, only whether one is set. */
async function publicConfig() {
  const config = await AiModel.getPublicConfig();
  const spend = await AiModel.spendToday();
  const hasKey = Boolean((await AiModel.getConfig())?.api_key);
  return { config, hasKey, spend };
}

router.get(
  '/config',
  authorize('ADMIN'),
  asyncHandler(async (_req: Request, res: Response) => {
    res.json({ data: await publicConfig() });
  })
);

router.put(
  '/config',
  authorize('ADMIN'),
  validate({ body: configSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const patch = req.body as z.infer<typeof configSchema>;
    await AiModel.updateConfig(patch);
    res.json({ data: await publicConfig() });
  })
);

router.get(
  '/decisions',
  authorize('ADMIN'),
  validate({ query: limitSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { limit } = req.query as unknown as z.infer<typeof limitSchema>;
    res.json({ data: await AiModel.recentDecisions(limit) });
  })
);

/**
 * Decisions for one junction. An administrator sees any junction; a maintainer
 * sees the junctions they control, because the reasoning is operational detail.
 */
router.get(
  '/decisions/:id',
  validate({ params: z.object({ id: z.string().min(1).max(32) }), query: limitSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as { id: string };
    const { limit } = req.query as unknown as z.infer<typeof limitSchema>;
    const user = req.user!;

    if (!(await canControlJunction(user.id, user.role, id))) {
      res.status(403).json({ error: 'You are not assigned to this junction' });
      return;
    }

    res.json({ data: await AiModel.decisionsFor(id, limit) });
  })
);

/** On-demand review, for the operator's "Explain" action. */
router.post(
  '/explain/:id',
  validate({ params: z.object({ id: z.string().min(1).max(32) }) }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as { id: string };
    const user = req.user!;

    if (!(await canControlJunction(user.id, user.role, id))) {
      res.status(403).json({ error: 'You are not assigned to this junction' });
      return;
    }
    if (!simServer.has(id)) {
      res.status(404).json({ error: `junction not found: ${id}` });
      return;
    }

    const outcome = await simServer.explain(id);
    res.json({ data: outcome });
  })
);

export default router;
