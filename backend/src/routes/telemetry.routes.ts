import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { simServer } from '../engine/simServer';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';

const router = Router();

const idParamSchema = z.object({ id: z.string().min(1).max(32) });

export { idParamSchema };

/** Live phase and interval for every junction, for the network map. */
router.get(
  '/junctions',
  asyncHandler(async (_req: Request, res: Response) => {
    const data = simServer.ids().map((id) => {
      const snapshot = simServer.snapshot(id);
      return {
        id,
        phase: snapshot?.phase ?? 0,
        interval: snapshot?.interval ?? 'R',
        simT: snapshot?.simT ?? 0,
        queues: snapshot?.queues ?? [],
        served: snapshot?.served ?? 0,
        waitAvg: snapshot?.waitAvg ?? 0,
      };
    });
    res.json({ data });
  })
);

/** The full current state of one junction. */
router.get(
  '/junction/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const snapshot = simServer.snapshot(id);
    if (!snapshot) {
      res.status(404).json({ error: `junction not found: ${id}` });
      return;
    }
    res.json({ data: snapshot });
  })
);

/** Recent controller events for one junction. */
router.get(
  '/junction/:id/events',
  validate({ params: idParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    if (!simServer.has(id)) {
      res.status(404).json({ error: `junction not found: ${id}` });
      return;
    }
    res.json({ data: simServer.logs(id) });
  })
);

export default router;
