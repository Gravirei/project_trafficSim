import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { deviceSimulator } from '../engine/deviceSimulator';
import { authenticate, requireUsableAccount } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';

const router = Router();

router.use(authenticate, requireUsableAccount);

router.get(
  '/',
  asyncHandler(async (_req: Request, res: Response) => {
    res.json({ data: await deviceSimulator.fleet() });
  })
);

router.get(
  '/:id',
  validate({ params: z.object({ id: z.string().min(1).max(32) }) }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as { id: string };
    const device = await deviceSimulator.forJunction(id);
    if (!device) {
      res.status(404).json({ error: `no device for junction ${id}` });
      return;
    }
    res.json({ data: device });
  })
);

export default router;
